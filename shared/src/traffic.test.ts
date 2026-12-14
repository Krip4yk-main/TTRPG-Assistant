import { describe, expect, it } from 'vitest';
import { visitInputSchema } from './contracts/visits.js';
import { trafficSource } from './traffic.js';

describe('trafficSource', () => {
  it('known tags, aliases, unknown and empty', () => {
    expect(trafficSource('threads')).toBe('threads');
    expect(trafficSource(' TG ')).toBe('tg');
    expect(trafficSource('tg_digest')).toBe('tg');
    expect(trafficSource('week')).toBe('digest');
    expect(trafficSource('constructor')).toBe('other');
    expect(trafficSource('щось')).toBe('other');
    expect(trafficSource('')).toBeNull();
    expect(trafficSource(undefined)).toBeNull();
  });

  it('a visit always has a source', () => {
    expect(visitInputSchema.safeParse({ source: 'ig' }).success).toBe(true);
    expect(visitInputSchema.safeParse({ source: 'none' }).success).toBe(false);
    expect(visitInputSchema.safeParse({ source: 'ig', ip: '1' }).success).toBe(false);
  });
});
