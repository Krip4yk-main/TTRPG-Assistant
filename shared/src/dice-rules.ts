import { z } from 'zod';
import { DICE_SIDES_MAX, type DiceRollPart } from './dice.js';

/**
 * Крити й провали системи (План 55): як читати кидок. `null` у системі — «невідомо» (або
 * занадто складно): тоді діє `DEFAULT_DICE_RULES` — 20 / 1 на d20.
 *
 * - `single` — один кубик `dN` у виразі (інші кубики й числа дозволені): діапазони значень на ньому;
 * - `sum` — рівно `count` кубиків `dN` і жодних інших кубиків: діапазони суми цих кубиків;
 * - `pool` — лише кубики `dN`: крит — щонайменше `critMax` максимумів, провал — більше половини
 *   одиниць (`failHalfOnes`);
 * - `match` — рівно `count` кубиків `dN` (інші кубики й числа дозволені): крит, коли на всіх
 *   однакове значення (Daggerheart: дві d12 Надії й Страху збіглися).
 */
export type DiceRange = [number, number];

export type SystemDiceRules =
  | { mode: 'single'; sides: number; crit: DiceRange | null; fail: DiceRange | null }
  | { mode: 'sum'; sides: number; count: number; crit: DiceRange | null; fail: DiceRange | null }
  | { mode: 'pool'; sides: number; critMax: number | null; failHalfOnes: boolean }
  | { mode: 'match'; sides: number; count: number };

export type DiceRulesMode = SystemDiceRules['mode'];
export const DICE_RULES_MODES: readonly DiceRulesMode[] = ['single', 'sum', 'pool', 'match'];

/** «Повний мішечок»: класичний набір кубиків. */
export const DICE_BAG = [4, 6, 8, 10, 12, 20, 100] as const;

export const DEFAULT_DICE_RULES: SystemDiceRules = {
  mode: 'single',
  sides: 20,
  crit: [20, 20],
  fail: [1, 1],
};

/**
 * Чому кидки в грі схожі на накрутку (План 55; лише адміністрації): `roll_spam` — дуже багато
 * кидків однієї людини за добу, `off_session` — багато кидків і жодного поруч із сесією.
 */
export const DICE_SUSPICION_REASONS = ['roll_spam', 'off_session'] as const;
export type DiceSuspicionReason = (typeof DICE_SUSPICION_REASONS)[number];

/** Що показав кидок за правилами системи. */
export type RollOutcome = 'crit' | 'fail';

const sides = z.number().int().min(2).max(DICE_SIDES_MAX);
const range = z
  .tuple([z.number().int().min(1), z.number().int().min(1)])
  .refine(([a, b]) => a <= b, 'from must be ≤ to')
  .nullable();

export const systemDiceRulesSchema = z
  .discriminatedUnion('mode', [
    z.object({ mode: z.literal('single'), sides, crit: range, fail: range }).strict(),
    z
      .object({
        mode: z.literal('sum'),
        sides,
        count: z.number().int().min(1).max(20),
        crit: range,
        fail: range,
      })
      .strict(),
    z
      .object({
        mode: z.literal('pool'),
        sides,
        critMax: z.number().int().min(1).max(20).nullable(),
        failHalfOnes: z.boolean(),
      })
      .strict(),
    z.object({ mode: z.literal('match'), sides, count: z.number().int().min(2).max(20) }).strict(),
  ])
  .superRefine((r, ctx) => {
    if (r.mode === 'match') return;
    const max = r.mode === 'sum' ? r.sides * r.count : r.sides;
    if (r.mode === 'pool') {
      if (r.critMax === null && !r.failHalfOnes)
        ctx.addIssue({ code: 'custom', message: 'empty rules' });
      return;
    }
    if (!r.crit && !r.fail) ctx.addIssue({ code: 'custom', message: 'empty rules' });
    for (const x of [r.crit, r.fail]) {
      if (x && x[1] > max) ctx.addIssue({ code: 'custom', message: 'range beyond the dice' });
    }
  });

const within = (x: number, r: DiceRange | null) => r !== null && x >= r[0] && x <= r[1];

/**
 * Крит чи провал за правилами (`null` — типові). Враховуються лише кубики зі знаком «+»; кидок,
 * що не підходить під правило (немає потрібного кубика, зайві кубики), — ні те, ні інше.
 */
export function rollOutcome(
  parts: readonly DiceRollPart[],
  rules: SystemDiceRules | null,
): RollOutcome | null {
  const r = rules ?? DEFAULT_DICE_RULES;
  const dice = parts.filter(
    (p): p is Extract<DiceRollPart, { kind: 'dice' }> => p.kind === 'dice' && p.sign === 1,
  );
  const ours = dice.filter((p) => p.sides === r.sides).flatMap((p) => p.values);
  const others = dice.some((p) => p.sides !== r.sides);
  if (r.mode === 'single') {
    if (ours.length !== 1) return null;
    const v = ours[0]!;
    return within(v, r.crit) ? 'crit' : within(v, r.fail) ? 'fail' : null;
  }
  if (r.mode === 'match') {
    if (ours.length !== r.count) return null;
    return ours.every((v) => v === ours[0]) ? 'crit' : null;
  }
  if (others) return null;
  if (r.mode === 'sum') {
    if (ours.length !== r.count) return null;
    const s = ours.reduce((a, b) => a + b, 0);
    return within(s, r.crit) ? 'crit' : within(s, r.fail) ? 'fail' : null;
  }
  if (ours.length === 0) return null;
  if (r.critMax !== null && ours.filter((v) => v === r.sides).length >= r.critMax) return 'crit';
  if (r.failHalfOnes && ours.filter((v) => v === 1).length * 2 > ours.length) return 'fail';
  return null;
}

/**
 * Готові правила критів для адмінки: основний спосіб задати систему — вибрати зі списку; «свої
 * правила» — лише коли жоден не підходить. Назви — `admin.catalog.dice.presets.<id>` у перекладах.
 */
export const DICE_RULE_PRESETS = [
  { id: 'd20', rules: { mode: 'single', sides: 20, crit: [20, 20], fail: [1, 1] } },
  { id: 'd20-crit-only', rules: { mode: 'single', sides: 20, crit: [20, 20], fail: null } },
  { id: 'd20-19', rules: { mode: 'single', sides: 20, crit: [19, 20], fail: [1, 1] } },
  { id: 'd20-under', rules: { mode: 'single', sides: 20, crit: [1, 1], fail: [20, 20] } },
  { id: 'd100', rules: { mode: 'single', sides: 100, crit: [1, 1], fail: [100, 100] } },
  { id: 'd100-5', rules: { mode: 'single', sides: 100, crit: [1, 5], fail: [96, 100] } },
  { id: 'd10', rules: { mode: 'single', sides: 10, crit: [10, 10], fail: [1, 1] } },
  { id: '3d6', rules: { mode: 'sum', sides: 6, count: 3, crit: [3, 4], fail: [17, 18] } },
  { id: 'pool-d10', rules: { mode: 'pool', sides: 10, critMax: 2, failHalfOnes: false } },
  { id: 'pool-d6', rules: { mode: 'pool', sides: 6, critMax: 2, failHalfOnes: false } },
  { id: 'pool-d6-glitch', rules: { mode: 'pool', sides: 6, critMax: null, failHalfOnes: true } },
  { id: 'match-2d12', rules: { mode: 'match', sides: 12, count: 2 } },
] as const satisfies readonly { id: string; rules: SystemDiceRules }[];

export type DiceRulePresetId = (typeof DICE_RULE_PRESETS)[number]['id'];

/** Ключі в сталому порядку: однакові правила з різним порядком полів (JSON з БД) рівні. */
const canonical = (r: SystemDiceRules): string =>
  JSON.stringify(Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b))));

/** Готове правило, що збігається з цими правилами; `null` — свої правила. */
export function diceRulePresetOf(rules: SystemDiceRules): DiceRulePresetId | null {
  const key = canonical(rules);
  return DICE_RULE_PRESETS.find((p) => canonical(p.rules) === key)?.id ?? null;
}
