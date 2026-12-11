import { describe, expect, it } from 'vitest';
import { isSearchLink } from './home-page';

describe('isSearchLink', () => {
  it('без параметрів — головна для гостей', () => {
    expect(isSearchLink([])).toBe(false);
  });

  it('лише мітки джерела (utm_*) — теж головна для гостей', () => {
    expect(isSearchLink(['utm_source'])).toBe(false);
    expect(isSearchLink(['utm_source', 'utm_campaign'])).toBe(false);
  });

  it('будь-який параметр пошуку — пошук, і з міткою джерела теж', () => {
    expect(isSearchLink(['city'])).toBe(true);
    expect(isSearchLink(['utm_source', 'systems'])).toBe(true);
    // «from» — фільтр «з дати», а не мітка: посилання з ним — пошук.
    expect(isSearchLink(['from'])).toBe(true);
    expect(isSearchLink(['utm'])).toBe(true);
  });
});
