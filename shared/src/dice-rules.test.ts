import { describe, expect, it } from 'vitest';
import type { DiceRollPart } from './dice.js';
import {
  DICE_RULE_PRESETS,
  diceRulePresetOf,
  rollOutcome,
  systemDiceRulesSchema,
  type SystemDiceRules,
} from './dice-rules.js';

const d = (sides: number, ...values: number[]): DiceRollPart => ({
  kind: 'dice',
  sign: 1,
  sides,
  values,
});
const n = (value: number): DiceRollPart => ({ kind: 'number', sign: 1, value });

describe('rollOutcome', () => {
  it('unknown rules: 20 / 1 on a single d20, modifiers and other dice allowed', () => {
    expect(rollOutcome([d(20, 20), n(5)], null)).toBe('crit');
    expect(rollOutcome([d(20, 1), d(4, 3)], null)).toBe('fail');
    expect(rollOutcome([d(20, 13)], null)).toBeNull();
    // Перевага (2d20) — не один кубик: правило не підходить.
    expect(rollOutcome([d(20, 20, 3)], null)).toBeNull();
    expect(rollOutcome([d(6, 6)], null)).toBeNull();
    // Кубик зі знаком «−» не рахується.
    expect(
      rollOutcome([n(10), { kind: 'dice', sign: -1, sides: 20, values: [20] }], null),
    ).toBeNull();
  });

  it('single d100 with ranges (WFRP)', () => {
    const r: SystemDiceRules = { mode: 'single', sides: 100, crit: [1, 5], fail: [96, 100] };
    expect(rollOutcome([d(100, 4)], r)).toBe('crit');
    expect(rollOutcome([d(100, 97)], r)).toBe('fail');
    expect(rollOutcome([d(100, 50)], r)).toBeNull();
  });

  it('sum of 3d6 (GURPS): exactly three d6, nothing else', () => {
    const r: SystemDiceRules = { mode: 'sum', sides: 6, count: 3, crit: [3, 4], fail: [17, 18] };
    expect(rollOutcome([d(6, 1, 1, 2)], r)).toBe('crit');
    expect(rollOutcome([d(6, 6, 6, 5)], r)).toBe('fail');
    expect(rollOutcome([d(6, 1, 1), d(6, 1)], r)).toBe('crit');
    expect(rollOutcome([d(6, 1, 1, 1, 1)], r)).toBeNull();
    expect(rollOutcome([d(6, 1, 1, 1), d(4, 1)], r)).toBeNull();
  });

  it('pools: two maximums (Blades), more than half ones (Shadowrun)', () => {
    const blades: SystemDiceRules = { mode: 'pool', sides: 6, critMax: 2, failHalfOnes: false };
    expect(rollOutcome([d(6, 6, 2, 6)], blades)).toBe('crit');
    expect(rollOutcome([d(6, 6, 2, 1)], blades)).toBeNull();
    const sr: SystemDiceRules = { mode: 'pool', sides: 6, critMax: null, failHalfOnes: true };
    expect(rollOutcome([d(6, 1, 1, 1, 5, 6)], sr)).toBe('fail');
    expect(rollOutcome([d(6, 1, 1, 5, 6)], sr)).toBeNull();
    expect(rollOutcome([d(6, 1, 1, 1), d(10, 2)], sr)).toBeNull();
  });

  it('match: both Duality d12 equal (Daggerheart), extra dice and modifiers allowed', () => {
    const r: SystemDiceRules = { mode: 'match', sides: 12, count: 2 };
    expect(rollOutcome([d(12, 7, 7), n(3)], r)).toBe('crit');
    expect(rollOutcome([d(12, 4), d(12, 4), d(6, 5)], r)).toBe('crit');
    expect(rollOutcome([d(12, 4, 9)], r)).toBeNull();
    expect(rollOutcome([d(12, 4)], r)).toBeNull();
    expect(rollOutcome([d(12, 4, 4, 4)], r)).toBeNull();
    expect(rollOutcome([d(20, 20)], r)).toBeNull();
  });
});

describe('DICE_RULE_PRESETS', () => {
  it('every preset is valid, ids and rules are unique', () => {
    for (const p of DICE_RULE_PRESETS)
      expect(systemDiceRulesSchema.safeParse(p.rules).success).toBe(true);
    expect(new Set(DICE_RULE_PRESETS.map((p) => p.id)).size).toBe(DICE_RULE_PRESETS.length);
    for (const p of DICE_RULE_PRESETS) expect(diceRulePresetOf(p.rules)).toBe(p.id);
  });

  it('finds a preset whatever the key order (JSON from MySQL), otherwise null', () => {
    const fromDb = JSON.parse(
      '{"crit": [1, 5], "fail": [96, 100], "mode": "single", "sides": 100}',
    );
    expect(diceRulePresetOf(fromDb as SystemDiceRules)).toBe('d100-5');
    expect(diceRulePresetOf({ mode: 'single', sides: 12, crit: [12, 12], fail: null })).toBeNull();
  });
});

describe('systemDiceRulesSchema', () => {
  it('accepts the seeded shapes and rejects empty or impossible rules', () => {
    expect(
      systemDiceRulesSchema.safeParse({ mode: 'single', sides: 20, crit: [20, 20], fail: [1, 1] })
        .success,
    ).toBe(true);
    expect(
      systemDiceRulesSchema.safeParse({ mode: 'single', sides: 20, crit: null, fail: null })
        .success,
    ).toBe(false);
    expect(
      systemDiceRulesSchema.safeParse({ mode: 'single', sides: 20, crit: [21, 21], fail: null })
        .success,
    ).toBe(false);
    expect(
      systemDiceRulesSchema.safeParse({ mode: 'single', sides: 20, crit: [5, 2], fail: null })
        .success,
    ).toBe(false);
    expect(
      systemDiceRulesSchema.safeParse({
        mode: 'sum',
        sides: 6,
        count: 3,
        crit: [3, 4],
        fail: [17, 18],
      }).success,
    ).toBe(true);
    expect(
      systemDiceRulesSchema.safeParse({
        mode: 'pool',
        sides: 10,
        critMax: null,
        failHalfOnes: false,
      }).success,
    ).toBe(false);
    expect(systemDiceRulesSchema.safeParse({ mode: 'match', sides: 12, count: 2 }).success).toBe(
      true,
    );
    expect(systemDiceRulesSchema.safeParse({ mode: 'match', sides: 12, count: 1 }).success).toBe(
      false,
    );
  });
});
