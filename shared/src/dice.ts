import { z } from 'zod';

/**
 * Кубики гри (План 54): вираз на кшталт `1d6+1d20+5`, точні шанси й кидок. Кидає сервер
 * (`crypto.randomInt`), тут — лише розбір, перевірка меж, розподіл і підсумок.
 */

/** Найдовший вираз, символів. */
export const DICE_EXPR_MAX = 60;
/** Скільки кубиків разом в одному кидку. */
export const DICE_COUNT_MAX = 100;
/** Найбільше граней (d2…d1000). */
export const DICE_SIDES_MAX = 1000;
/** Скільки доданків (кубиків і чисел). */
export const DICE_TERMS_MAX = 10;
/** Найбільше число-модифікатор. */
export const DICE_MODIFIER_MAX = 10_000;
/** Скільки кидків гри в одній сторінці стрічки (старіші — довантаженням, `?before=`). */
export const GAME_ROLLS_SHOWN = 50;
/** Кидків на користувача за хвилину. */
export const DICE_ROLLS_PER_MINUTE = 30;

export type DiceTerm =
  | { kind: 'dice'; sign: 1 | -1; count: number; sides: number }
  | { kind: 'number'; sign: 1 | -1; value: number };

export type DiceParseError =
  'empty' | 'syntax' | 'tooLong' | 'terms' | 'count' | 'sides' | 'number';

export type DiceParse =
  | { ok: true; terms: DiceTerm[]; /** Вираз у звичному записі: `1d6 + 1d20 + 5`. */ text: string }
  | { ok: false; error: DiceParseError };

// `d` латиницею чи `к`/`д` кирилицею (так часто пишуть українською); `d%` — d100.
const TERM = /^(\d*)\s*[dдк]\s*(\d+|%)$|^(\d+)$/iu;

/** Розбір виразу: доданки через `+` чи `-`, пробіли довільні. */
export function parseDice(input: string): DiceParse {
  const raw = input.trim();
  if (!raw) return { ok: false, error: 'empty' };
  if (raw.length > DICE_EXPR_MAX) return { ok: false, error: 'tooLong' };
  const parts = raw.replace(/\s+/g, '').split(/(?=[+-])/);
  if (parts.length > DICE_TERMS_MAX) return { ok: false, error: 'terms' };
  const terms: DiceTerm[] = [];
  let dice = 0;
  for (const [i, part] of parts.entries()) {
    let body = part;
    let sign: 1 | -1 = 1;
    if (body[0] === '+' || body[0] === '-') {
      sign = body[0] === '-' ? -1 : 1;
      body = body.slice(1);
    } else if (i > 0) return { ok: false, error: 'syntax' };
    const m = TERM.exec(body);
    if (!m) return { ok: false, error: 'syntax' };
    if (m[3] !== undefined) {
      const value = Number(m[3]);
      if (value > DICE_MODIFIER_MAX) return { ok: false, error: 'number' };
      terms.push({ kind: 'number', sign, value });
      continue;
    }
    const count = m[1] ? Number(m[1]) : 1;
    const sides = m[2] === '%' ? 100 : Number(m[2]);
    if (count < 1) return { ok: false, error: 'count' };
    if (sides < 2 || sides > DICE_SIDES_MAX) return { ok: false, error: 'sides' };
    dice += count;
    if (dice > DICE_COUNT_MAX) return { ok: false, error: 'count' };
    terms.push({ kind: 'dice', sign, count, sides });
  }
  if (!dice) return { ok: false, error: 'syntax' };
  return { ok: true, terms, text: diceText(terms) };
}

/** `1d6 + 1d20 - 2`. */
export function diceText(terms: readonly DiceTerm[]): string {
  return terms
    .map((t, i) => {
      const body = t.kind === 'dice' ? `${t.count}d${t.sides}` : String(t.value);
      if (i === 0) return t.sign < 0 ? `-${body}` : body;
      return `${t.sign < 0 ? '-' : '+'} ${body}`;
    })
    .join(' ');
}

export interface DiceStats {
  min: number;
  max: number;
  /** Середнє (математичне сподівання). */
  mean: number;
  /** `dist[i]` — імовірність суми `min + i`; сума всіх — 1. */
  dist: number[];
}

/**
 * Точний розподіл суми: згортка рівномірних розподілів кубиків (ковзне вікно — O(діапазон)
 * на кубик). Для меж виразу — до ~10⁷ кроків.
 */
export function diceStats(terms: readonly DiceTerm[]): DiceStats {
  let lo = 0;
  let dist = [1];
  let mean = 0;
  for (const t of terms) {
    if (t.kind === 'number') {
      lo += t.sign * t.value;
      mean += t.sign * t.value;
      continue;
    }
    mean += (t.sign * t.count * (t.sides + 1)) / 2;
    for (let k = 0; k < t.count; k++) {
      // Кубик дає суцільний діапазон [a, a + sides - 1]: 1…n чи -n…-1.
      const a = t.sign > 0 ? 1 : -t.sides;
      const n = dist.length + t.sides - 1;
      const next = new Array<number>(n);
      let window = 0;
      for (let i = 0; i < n; i++) {
        if (i < dist.length) window += dist[i]!;
        if (i - t.sides >= 0) window -= dist[i - t.sides]!;
        next[i] = window / t.sides;
      }
      dist = next;
      lo += a;
    }
  }
  return { min: lo, max: lo + dist.length - 1, mean, dist };
}

/** Імовірність отримати не менше `x`. */
export function chanceAtLeast(stats: DiceStats, x: number): number {
  if (x <= stats.min) return 1;
  if (x > stats.max) return 0;
  let p = 0;
  for (let i = x - stats.min; i < stats.dist.length; i++) p += stats.dist[i]!;
  return Math.min(1, p);
}

/** Шанс отримати `x` або менше. */
export function chanceAtMost(stats: DiceStats, x: number): number {
  if (x >= stats.max) return 1;
  if (x < stats.min) return 0;
  let p = 0;
  for (let i = 0; i <= x - stats.min; i++) p += stats.dist[i]!;
  return Math.min(1, p);
}

/** Шанс отримати рівно `x`. */
export function chanceExactly(stats: DiceStats, x: number): number {
  return x < stats.min || x > stats.max ? 0 : stats.dist[x - stats.min]!;
}

/** Який шанс показано біля кидка: «стільки або більше», «стільки або менше», «рівно стільки». */
export const DICE_CHANCE_MODES = ['atLeast', 'atMost', 'exactly'] as const;
export type DiceChanceMode = (typeof DICE_CHANCE_MODES)[number];

export function chanceOf(stats: DiceStats, x: number, mode: DiceChanceMode): number {
  return mode === 'atMost'
    ? chanceAtMost(stats, x)
    : mode === 'exactly'
      ? chanceExactly(stats, x)
      : chanceAtLeast(stats, x);
}

/** Частина кидка: що випало на кубиках доданка чи саме число. */
export type DiceRollPart =
  | { kind: 'dice'; sign: 1 | -1; sides: number; values: number[] }
  | { kind: 'number'; sign: 1 | -1; value: number };

/**
 * Кидок за розібраним виразом. `randomInt(max)` — ціле від 1 до `max` включно, рівномірно
 * (на сервері — `crypto.randomInt`).
 */
export function rollDice(
  terms: readonly DiceTerm[],
  randomInt: (max: number) => number,
): { parts: DiceRollPart[]; total: number } {
  let total = 0;
  const parts = terms.map((t): DiceRollPart => {
    if (t.kind === 'number') {
      total += t.sign * t.value;
      return { ...t };
    }
    const values = Array.from({ length: t.count }, () => randomInt(t.sides));
    total += t.sign * values.reduce((s, v) => s + v, 0);
    return { kind: 'dice', sign: t.sign, sides: t.sides, values };
  });
  return { parts, total };
}

/** Розібраний вираз → доданки (для статистики кидка зі стрічки). */
export function partsToTerms(parts: readonly DiceRollPart[]): DiceTerm[] {
  return parts.map((p) =>
    p.kind === 'number'
      ? { ...p }
      : { kind: 'dice', sign: p.sign, count: p.values.length, sides: p.sides },
  );
}

export const diceRollSchema = z.object({
  expression: z.string().max(DICE_EXPR_MAX * 2),
  /**
   * Прихований кидок (План 55): майстрів бачить лише він, гравця — він і майстер. Інші
   * учасники кидка не бачать зовсім.
   */
  hidden: z.boolean().optional(),
});
export type DiceRollInput = z.infer<typeof diceRollSchema>;

/** Кидок у стрічці гри. `roller` = null — акаунт видалено. */
export interface GameRollDto {
  id: number;
  roller: { publicId: string; nickname: string | null; avatarUrl: string | null } | null;
  /** Чи це кидок самого глядача. */
  mine: boolean;
  expression: string;
  parts: DiceRollPart[];
  total: number;
  /** Прихований кидок (бачать лише майстер і автор). */
  hidden: boolean;
  /** Крит чи провал за правилами системи гри на мить кидка; `null` — ні те, ні інше. */
  outcome: 'crit' | 'fail' | null;
  createdAt: string;
}

export interface GameRollsDto {
  items: GameRollDto[];
  /** Чи є ще старіші кидки: наступна сторінка — `?before=<id останнього>`. */
  hasMore: boolean;
}

/** Запит стрічки: `before` — id, старіші за який повернути (довантаження при прокрутці). */
export const gameRollsQuerySchema = z.object({
  before: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .transform(Number)
    .optional(),
});
