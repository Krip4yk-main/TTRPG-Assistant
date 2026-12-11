import { describe, expect, it } from 'vitest';
import { LANDING_CITIES, landingCity, landingCityByName } from './landing.js';

describe('landing cities', () => {
  it('slugs are unique, lowercase Latin with hyphens', () => {
    const slugs = LANDING_CITIES.map((c) => c.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const s of slugs) expect(s).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it('finds a city by slug and by the name typed in a game', () => {
    expect(landingCity('kyiv')?.where).toBe('у Києві');
    expect(landingCity('atlantis')).toBeUndefined();
    expect(landingCityByName('  київ ')?.slug).toBe('kyiv');
    expect(landingCityByName("Кам'янець-Подільський")?.slug).toBe('kamianets-podilskyi');
    expect(landingCityByName('Бровари')).toBeUndefined();
  });
});
