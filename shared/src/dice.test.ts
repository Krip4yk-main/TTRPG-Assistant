import { describe, expect, it } from 'vitest';
import {
  chanceAtLeast,
  chanceAtMost,
  chanceExactly,
  chanceOf,
  diceStats,
  parseDice,
  partsToTerms,
  rollDice,
  type DiceTerm,
} from './dice.js';

const terms = (expr: string): DiceTerm[] => {
  const r = parseDice(expr);
  if (!r.ok) throw new Error(r.error);
  return r.terms;
};

describe('parseDice', () => {
  it('reads dice, numbers, signs, spaces, d% and the Cyrillic к/д', () => {
    expect(parseDice(' 1d6 +d20+5 ')).toEqual({
      ok: true,
      text: '1d6 + 1d20 + 5',
      terms: [
        { kind: 'dice', sign: 1, count: 1, sides: 6 },
        { kind: 'dice', sign: 1, count: 1, sides: 20 },
        { kind: 'number', sign: 1, value: 5 },
      ],
    });
    expect(parseDice('2к8 - 1Д4 - 2')).toMatchObject({ ok: true, text: '2d8 - 1d4 - 2' });
    expect(parseDice('D%')).toMatchObject({ ok: true, text: '1d100' });
    expect(parseDice('-1d6+10')).toMatchObject({ ok: true, text: '-1d6 + 10' });
  });

  it('rejects junk and the limits', () => {
    expect(parseDice('  ')).toEqual({ ok: false, error: 'empty' });
    expect(parseDice('5')).toEqual({ ok: false, error: 'syntax' });
    expect(parseDice('1d6++2')).toEqual({ ok: false, error: 'syntax' });
    expect(parseDice('1d6*2')).toEqual({ ok: false, error: 'syntax' });
    expect(parseDice('d1')).toEqual({ ok: false, error: 'sides' });
    expect(parseDice('d1001')).toEqual({ ok: false, error: 'sides' });
    expect(parseDice('0d6')).toEqual({ ok: false, error: 'count' });
    expect(parseDice('60d6+41d6')).toEqual({ ok: false, error: 'count' });
    expect(parseDice('d6+10001')).toEqual({ ok: false, error: 'number' });
    expect(parseDice('d6+'.repeat(10) + 'd6')).toEqual({ ok: false, error: 'terms' });
    expect(parseDice('d6+'.repeat(20) + '1')).toEqual({ ok: false, error: 'tooLong' });
  });
});

describe('diceStats', () => {
  it('2d6: exact triangle, average 7', () => {
    const s = diceStats(terms('2d6'));
    expect([s.min, s.max, s.mean]).toEqual([2, 12, 7]);
    expect(s.dist.map((p) => Math.round(p * 36))).toEqual([1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1]);
    expect(chanceAtLeast(s, 7)).toBeCloseTo(21 / 36, 12);
    expect(chanceAtLeast(s, 2)).toBe(1);
    expect(chanceAtLeast(s, 13)).toBe(0);
  });

  it('2d6: at most and exactly; the three modes fit together', () => {
    const s = diceStats(terms('2d6'));
    expect(chanceAtMost(s, 7)).toBeCloseTo(21 / 36, 12);
    expect(chanceAtMost(s, 1)).toBe(0);
    expect(chanceAtMost(s, 12)).toBe(1);
    expect(chanceExactly(s, 7)).toBeCloseTo(6 / 36, 12);
    expect(chanceExactly(s, 13)).toBe(0);
    for (let x = 2; x <= 12; x++) {
      const sum = chanceOf(s, x, 'atLeast') + chanceOf(s, x, 'atMost') - chanceOf(s, x, 'exactly');
      expect(sum).toBeCloseTo(1, 12);
    }
  });

  it('1d6+1d20+5: 7…31, average 19', () => {
    const s = diceStats(terms('1d6+1d20+5'));
    expect([s.min, s.max, s.mean]).toEqual([7, 31, 19]);
    expect(s.dist.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(s.dist[0]).toBeCloseTo(1 / 120, 12);
  });

  it('negative dice and the largest expression stay exact and fast', () => {
    const s = diceStats(terms('1d20-1d4'));
    expect([s.min, s.max, s.mean]).toEqual([-3, 19, 8]);
    const started = performance.now();
    const big = diceStats(terms('100d1000'));
    expect(performance.now() - started).toBeLessThan(2000);
    expect([big.min, big.max, big.mean]).toEqual([100, 100_000, 50_050]);
    expect(big.dist.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
  });
});

describe('rollDice', () => {
  it('sums dice with signs and keeps every value', () => {
    const seq = [3, 17, 2];
    const r = rollDice(terms('1d6+1d20-1d4+5'), () => seq.shift()!);
    expect(r.total).toBe(3 + 17 - 2 + 5);
    expect(r.parts).toEqual([
      { kind: 'dice', sign: 1, sides: 6, values: [3] },
      { kind: 'dice', sign: 1, sides: 20, values: [17] },
      { kind: 'dice', sign: -1, sides: 4, values: [2] },
      { kind: 'number', sign: 1, value: 5 },
    ]);
    expect(partsToTerms(r.parts)).toEqual(terms('1d6+1d20-1d4+5'));
  });
});
