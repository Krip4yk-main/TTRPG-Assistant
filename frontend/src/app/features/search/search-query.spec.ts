import { convertToParamMap } from '@angular/router';
import {
  EMPTY_FILTERS,
  MAX_RANGE_DAYS,
  dateRangeError,
  fromSearchRequest,
  hasActiveFilters,
  parseSearchParams,
  resolveCalendarMode,
  toSearchParams,
  toSearchRequest,
} from './search-query';

const parse = (p: Record<string, string | string[]>) => parseSearchParams(convertToParamMap(p));

describe('search-query', () => {
  describe('parseSearchParams', () => {
    it('returns defaults for an empty URL', () => {
      expect(parse({})).toEqual({
        ...EMPTY_FILTERS,
        format: undefined,
        city: undefined,
        kind: undefined,
        dateFrom: undefined,
        dateTo: undefined,
        priceMax: undefined,
        experience: undefined,
        platform: undefined,
        language: undefined,
        calendar: undefined,
      });
    });

    it('drops garbage values silently', () => {
      const f = parse({
        systems: '1,abc,-2,0,3.5,4',
        genres: 'x',
        format: 'telepathy',
        kind: '1',
        price: 'cheap',
        priceMax: '-5',
        age: '18+,99+,none',
        exp: 'god',
        lang: 'klingon',
        free: 'yes',
        noWarn: '2,,2',
        cal: 'custom',
        partial: 'true',
        sort: 'random',
        city: '   ',
      });
      expect(f.systemIds).toEqual([1, 4]);
      expect(f.genreIds).toEqual([]);
      expect(f.format).toBeUndefined();
      expect(f.kind).toBeUndefined();
      expect(f.priceMode).toBe('any');
      expect(f.priceMax).toBeUndefined();
      expect(f.ageRatings).toEqual(['18+', 'none']);
      expect(f.experience).toBeUndefined();
      expect(f.language).toBeUndefined();
      expect(f.hasFreeSlots).toBe(false);
      expect(f.excludeWarningIds).toEqual([2]);
      expect(f.calendar).toBeUndefined();
      expect(f.includePartial).toBe(false);
      expect(f.sort).toBe('soonest');
      expect(f.city).toBeUndefined();
    });

    it('newcomers=1 — «Для новачків» (План 69): read, sent and written back', () => {
      expect(parse({}).newcomers).toBe(false);
      const f = parse({ newcomers: '1' });
      expect(f.newcomers).toBe(true);
      expect(toSearchParams(f)['newcomers']).toBe('1');
      expect(toSearchParams(EMPTY_FILTERS)['newcomers']).toBeNull();
      expect(toSearchRequest(f, { mode: 'off' }, 'UTC').newcomers).toBe(true);
      expect(toSearchRequest(EMPTY_FILTERS, { mode: 'off' }, 'UTC')).not.toHaveProperty(
        'newcomers',
      );
      expect(hasActiveFilters(f)).toBe(true);
    });

    it('safety=1 enables the «GM uses safety tools» filter; it is sent and written back', () => {
      expect(parse({}).hasSafetyTools).toBe(false);
      expect(parse({ safety: 'yes' }).hasSafetyTools).toBe(false);
      const f = parse({ safety: '1' });
      expect(f.hasSafetyTools).toBe(true);
      expect(toSearchParams(f)['safety']).toBe('1');
      expect(toSearchParams(EMPTY_FILTERS)['safety']).toBeNull();
      expect(toSearchRequest(f, { mode: 'off' }, 'UTC').hasSafetyTools).toBe(true);
      expect(toSearchRequest(EMPTY_FILTERS, { mode: 'off' }, 'UTC')).not.toHaveProperty(
        'hasSafetyTools',
      );
      expect(hasActiveFilters(f)).toBe(true);
    });

    it('length and styles (План 68): known values only, canonical order, sent and round-tripped', () => {
      const f = parse({ length: 'long,bogus,short', styles: 'humor,roleplay,humor,x' });
      expect(f.sessionsEstimates).toEqual(['short', 'long']);
      expect(f.playStyles).toEqual(['roleplay', 'humor']);
      expect(toSearchParams(f)['length']).toBe('short,long');
      expect(toSearchParams(f)['styles']).toBe('roleplay,humor');
      const req = toSearchRequest(f, { mode: 'off' }, 'UTC');
      expect(req.sessionsEstimates).toEqual(['short', 'long']);
      expect(req.playStyles).toEqual(['roleplay', 'humor']);
      expect(fromSearchRequest(req, 'UTC').filters).toMatchObject({
        sessionsEstimates: ['short', 'long'],
        playStyles: ['roleplay', 'humor'],
      });
      const empty = toSearchRequest(EMPTY_FILTERS, { mode: 'off' }, 'UTC');
      expect(empty).not.toHaveProperty('sessionsEstimates');
      expect(empty).not.toHaveProperty('playStyles');
      expect(hasActiveFilters(f)).toBe(true);
    });

    it('treats an empty or non-integer priceMax as not set', () => {
      expect(parse({ priceMax: '' }).priceMax).toBeUndefined();
      expect(parse({ priceMax: '12.5' }).priceMax).toBeUndefined();
      expect(parse({ priceMax: '100001' }).priceMax).toBeUndefined();
      expect(parse({ price: 'paid', priceMax: '0' }).priceMax).toBe(0);
      expect(parse({ price: 'paid', priceMax: '250' }).priceMax).toBe(250);
    });

    it('a price limit only goes with «paid only»', () => {
      expect(parse({ priceMax: '250' }).priceMax).toBeUndefined();
      expect(parse({ price: 'free', priceMax: '250' }).priceMax).toBeUndefined();
    });

    it('uses the first value of repeated (array) params without crashing', () => {
      const f = parse({ format: ['online', 'offline'], systems: ['1,2', '3'], sort: ['x', 'new'] });
      expect(f.format).toBe('online');
      expect(f.systemIds).toEqual([1, 2]);
      expect(f.sort).toBe('soonest');
    });

    it('rejects malformed and rolled-over dates', () => {
      expect(parse({ from: '2027-02-30' }).dateFrom).toBeUndefined();
      expect(parse({ from: '2027-02-29' }).dateFrom).toBeUndefined();
      expect(parse({ from: '2028-02-29' }).dateFrom).toBe('2028-02-29');
      expect(parse({ from: '2027-13-01' }).dateFrom).toBeUndefined();
      expect(parse({ to: '2027-4-1' }).dateTo).toBeUndefined();
      expect(parse({ to: 'tomorrow' }).dateTo).toBeUndefined();
      expect(parse({ to: '2027-04-31' }).dateTo).toBeUndefined();
      expect(parse({ to: '2027-04-30' }).dateTo).toBe('2027-04-30');
    });

    it('round-trips through toSearchParams', () => {
      const f = parse({ systems: '2,5', format: 'online', price: 'paid', priceMax: '300' });
      const params = Object.fromEntries(
        Object.entries(toSearchParams(f))
          .filter(([, v]) => v !== null)
          .map(([k, v]) => [k, String(v)]),
      ) as Record<string, string>;
      expect(parse(params)).toEqual(f);
    });
  });

  describe('club filter (Plan 84)', () => {
    it('reads ?club= as a positive id, writes it back and sends clubId', () => {
      const f = parse({ club: '12' });
      expect(f.clubId).toBe(12);
      expect(toSearchParams(f)['club']).toBe(12);
      expect(hasActiveFilters(f)).toBe(true);
      expect(toSearchRequest(f, { mode: 'off' }, 'Europe/Kyiv').clubId).toBe(12);
      for (const bad of ['0', '-1', 'abc', '1.5', ''])
        expect(parse({ club: bad }).clubId).toBeUndefined();
      expect(toSearchParams(parse({}))['club']).toBeNull();
    });
  });

  describe('date window', () => {
    const range = (dateFrom: string, dateTo: string) => ({ ...EMPTY_FILTERS, dateFrom, dateTo });

    it('allows exactly MAX_RANGE_DAYS (365) days inclusive', () => {
      expect(MAX_RANGE_DAYS).toBe(365);
      expect(dateRangeError(range('2027-01-01', '2027-12-31'))).toBeNull();
    });

    it('rejects a longer window and a reversed range', () => {
      expect(dateRangeError(range('2027-01-01', '2028-01-01'))).toBe('window');
      expect(dateRangeError(range('2027-01-02', '2027-01-01'))).toBe('order');
    });

    it('does not send an invalid range; sends an inclusive valid one', () => {
      const bad = toSearchRequest(range('2027-01-01', '2028-01-01'), { mode: 'off' }, 'UTC');
      expect(bad.dateFrom).toBeUndefined();
      expect(bad.dateTo).toBeUndefined();
      const ok = toSearchRequest(range('2027-03-01', '2027-03-02'), { mode: 'off' }, 'UTC');
      expect(ok.dateFrom).toBe('2027-03-01T00:00:00.000Z');
      expect(ok.dateTo).toBe('2027-03-03T00:00:00.000Z');
    });
  });

  describe('fromSearchRequest (saved filter → URL)', () => {
    const full = parse({
      systems: '1,2',
      genres: '3',
      format: 'offline',
      city: 'Київ',
      kind: 'campaign',
      from: '2027-03-20',
      to: '2027-04-05',
      price: 'paid',
      priceMax: '200',
      age: '16+',
      exp: 'novice',
      platform: 'Foundry',
      lang: 'uk',
      free: '1',
      safety: '1',
      noWarn: '4',
      gms: 'abcdefghjk,bbbbbbbbbb',
      cal: 'mine',
      partial: '1',
      sort: 'newest',
    });

    it.each(['Europe/Kyiv', 'America/New_York', 'UTC'])('is the inverse in %s', (tz) => {
      const req = toSearchRequest(full, { mode: 'mine' }, tz);
      expect(req.gmPublicIds).toEqual(['abcdefghjk', 'bbbbbbbbbb']);
      expect(fromSearchRequest(req, tz)).toEqual({ filters: full, customCalendar: null });
    });

    it('a bare filter resets everything; an own calendar is returned separately', () => {
      expect(fromSearchRequest({}, 'UTC').filters).toEqual({ ...parse({}), calendar: 'off' });
      const availability = { timezone: 'UTC', slots: [], busyDates: [] };
      const custom = fromSearchRequest({ calendar: { mode: 'custom', availability } }, 'UTC');
      expect(custom.customCalendar).toEqual(availability);
      expect(custom.filters.calendar).toBeUndefined();
    });
  });

  describe('gms', () => {
    it('keeps unknown ids (never widens silently), drops repeats, at most 10', () => {
      expect(parse({ gms: 'a, b,,a' }).gmPublicIds).toEqual(['a', 'b']);
      expect(parse({ gms: 'x'.repeat(99) }).gmPublicIds).toEqual(['x'.repeat(32)]);
      const many = Array.from({ length: 12 }, (_, i) => `id${i}`).join(',');
      expect(parse({ gms: many }).gmPublicIds).toHaveLength(10);
      expect(hasActiveFilters(parse({ gms: 'a' }))).toBe(true);
      expect(toSearchParams(parse({ gms: 'a,b' }))['gms']).toBe('a,b');
    });
  });

  describe('resolveCalendarMode', () => {
    it('a guest is always off, even with cal=mine', () => {
      const chosen = parse({ cal: 'mine' }).calendar;
      expect(chosen).toBe('mine');
      expect(
        resolveCalendarMode({ signedIn: false, custom: false, chosen, hasCalendar: true }),
      ).toBe('off');
    });

    it('signed in: custom wins, then cal=off, then the saved slots decide', () => {
      expect(
        resolveCalendarMode({ signedIn: true, custom: true, chosen: 'off', hasCalendar: false }),
      ).toBe('custom');
      expect(
        resolveCalendarMode({ signedIn: true, custom: false, chosen: 'off', hasCalendar: true }),
      ).toBe('off');
      expect(
        resolveCalendarMode({
          signedIn: true,
          custom: false,
          chosen: undefined,
          hasCalendar: null,
        }),
      ).toBeNull();
      expect(
        resolveCalendarMode({ signedIn: true, custom: false, chosen: 'mine', hasCalendar: false }),
      ).toBe('off');
      expect(
        resolveCalendarMode({
          signedIn: true,
          custom: false,
          chosen: undefined,
          hasCalendar: true,
        }),
      ).toBe('mine');
    });
  });

  it('exclusions (План 59): URL ↔ state ↔ request; «крім платформи» лише з платформою', () => {
    const f = parse({
      noSystems: '3,4',
      other: 'exclude',
      noGenres: '7',
      noGms: 'gm1,gm2',
      platform: 'Discord',
      noPlatform: '1',
    });
    expect(f).toMatchObject({
      excludeSystemIds: [3, 4],
      otherSystem: 'exclude',
      excludeGenreIds: [7],
      excludeGmPublicIds: ['gm1', 'gm2'],
      platform: 'Discord',
      excludePlatform: true,
    });
    expect(parse({ other: 'nope' }).otherSystem).toBeUndefined();
    const params = toSearchParams(f);
    expect(params).toMatchObject({
      noSystems: '3,4',
      other: 'exclude',
      noGenres: '7',
      noGms: 'gm1,gm2',
      noPlatform: '1',
    });
    expect(hasActiveFilters({ ...EMPTY_FILTERS, excludeGenreIds: [1] })).toBe(true);
    const req = toSearchRequest(f, { mode: 'off' }, 'Europe/Kyiv');
    expect(req).toMatchObject({
      excludeSystemIds: [3, 4],
      otherSystem: 'exclude',
      excludeGenreIds: [7],
      excludeGmPublicIds: ['gm1', 'gm2'],
      excludePlatform: true,
    });
    // Без платформи «крім» нічого не означає — не пишемо.
    expect(toSearchParams({ ...EMPTY_FILTERS, excludePlatform: true })['noPlatform']).toBeNull();
  });
});
