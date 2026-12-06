import { describe, expect, it } from 'vitest';
import { savedFiltersSchema } from './saved-searches.js';
import {
  GAME_ACTIONS,
  GAME_KINDS,
  GAME_PRIVATE_FIELDS,
  GAME_STATUSES,
  gameInputSchema,
  gameKindChangeSchema,
  gamePatchSchema,
  isOpenByDate,
  isSeriesKind,
  PLAY_STYLES_MAX,
  oneshotEnd,
  oneshotPhase,
  pauseInputSchema,
  resumeInputSchema,
  scheduleRuleInputSchema,
  SEARCH_GMS_MAX,
  searchFiltersSchema,
  searchGmsInputSchema,
  START_WINDOW_MAX,
  START_WINDOW_MIN,
  windowEnd,
} from './games.js';

const TZ = 'Europe/Kyiv';
// 2027-01-04 — понеділок; 17:00Z = 19:00 за Києвом.
const ok = {
  title: 'Прокляття Страда',
  systemId: 1,
  genreId: 1,
  format: 'online',
  kind: 'campaign',
  startsAt: '2027-01-04T17:00:00.000Z',
  durationMinutes: 240,
  recurrence: 'weekly',
  weekdays: [0],
  minPlayers: 2,
  maxPlayers: 5,
};
const parse = (patch: object, tz = TZ) => gameInputSchema(tz).safeParse({ ...ok, ...patch });

describe('gameInputSchema', () => {
  it('accepts a valid game and fills defaults', () => {
    const r = parse({});
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({
      systemOther: null,
      city: null,
      priceUah: null,
      ageRating: 'none',
      experience: 'any',
      language: 'uk',
      channelLinks: [],
      contentWarningIds: [],
      showWhenFull: false,
    });
  });
  it('re-parses its own output (idempotent)', () => {
    const r = parse({ city: '', priceUah: 0 });
    expect(r.success).toBe(true);
    expect(gameInputSchema(TZ).parse(r.data)).toEqual(r.data);
  });
  it('requires exactly one of systemId/systemOther', () => {
    expect(parse({ systemId: null }).success).toBe(false);
    expect(parse({ systemOther: 'Homebrew' }).success).toBe(false);
    expect(parse({ systemId: null, systemOther: 'Homebrew' }).success).toBe(true);
  });
  it('oneshot allows only recurrence none', () => {
    expect(parse({ kind: 'oneshot' }).success).toBe(false);
    expect(parse({ kind: 'oneshot', recurrence: 'none', weekdays: [] }).success).toBe(true);
  });
  it('module is a short campaign: any recurrence, a series kind', () => {
    expect(parse({ kind: 'module' }).success).toBe(true);
    expect(parse({ kind: 'module', recurrence: 'none', weekdays: [] }).success).toBe(true);
    expect(GAME_KINDS).toEqual(['oneshot', 'campaign', 'module']);
    expect(isSeriesKind('module')).toBe(true);
    expect(isSeriesKind('campaign')).toBe(true);
    expect(isSeriesKind('oneshot')).toBe(false);
    expect(isSeriesKind(null)).toBe(false);
  });
  it('offline requires city', () => {
    expect(parse({ format: 'offline' }).success).toBe(false);
    expect(parse({ format: 'offline', city: 'Львів' }).success).toBe(true);
  });
  it('cover and channel links must be https', () => {
    expect(parse({ coverUrl: 'http://x.test/a.png' }).success).toBe(false);
    expect(parse({ coverUrl: 'https://x.test/a.png' }).success).toBe(true);
    expect(
      parse({ channelLinks: [{ label: 'Discord', url: 'http://discord.gg/x' }] }).success,
    ).toBe(false);
    const six = Array.from({ length: 6 }, () => ({ label: 'a', url: 'https://a.test' }));
    expect(parse({ channelLinks: six }).success).toBe(false);
  });
  it('duration 30..720 step 30; players 1 ≤ min ≤ max ≤ 20', () => {
    expect(parse({ durationMinutes: 45 }).success).toBe(false);
    expect(parse({ durationMinutes: 750 }).success).toBe(false);
    expect(parse({ minPlayers: 6, maxPlayers: 5 }).success).toBe(false);
    expect(parse({ maxPlayers: 21 }).success).toBe(false);
  });
  it('weekly/biweekly require weekdays containing the weekday of startsAt (game tz)', () => {
    expect(parse({ weekdays: [] }).success).toBe(false);
    expect(parse({ weekdays: [2] }).success).toBe(false);
    expect(parse({ recurrence: 'biweekly', weekdays: [0, 3] }).success).toBe(true);
    // 2027-01-04T23:30Z — це вже вівторок у Києві.
    expect(parse({ startsAt: '2027-01-04T23:30:00.000Z', weekdays: [0] }).success).toBe(false);
    expect(parse({ startsAt: '2027-01-04T23:30:00.000Z', weekdays: [1] }).success).toBe(true);
    expect(
      parse({ startsAt: '2027-01-04T23:30:00.000Z', weekdays: [0] }, 'Europe/London').success,
    ).toBe(true);
  });
  it('none/monthly require empty weekdays', () => {
    expect(parse({ recurrence: 'monthly' }).success).toBe(false);
    expect(parse({ recurrence: 'monthly', weekdays: [] }).success).toBe(true);
    expect(parse({ recurrence: 'none', weekdays: [] }).success).toBe(true);
  });
  it('startsAt must be a whole minute', () => {
    expect(parse({ startsAt: '2027-01-04T17:00:30.000Z' }).success).toBe(false);
    expect(parse({ startsAt: '2027-01-04T17:00:00.500Z' }).success).toBe(false);
    expect(parse({ startsAt: 'tomorrow' }).success).toBe(false);
  });
  it('startsAt may be null (draft without a date); weekly rule then needs only non-empty weekdays', () => {
    expect(parse({ startsAt: null }).data?.startsAt).toBeNull();
    expect(parse({ startsAt: null, weekdays: [2, 4] }).success).toBe(true);
    expect(parse({ startsAt: null, weekdays: [] }).success).toBe(false);
    expect(parse({ startsAt: null, recurrence: 'none', weekdays: [] }).success).toBe(true);
    expect(gameInputSchema(TZ).safeParse({ ...ok, startsAt: undefined }).success).toBe(false);
    expect(gamePatchSchema.parse({ startsAt: null })).toEqual({ startsAt: null });
    expect(scheduleRuleInputSchema.safeParse({ startsAt: null, recurrence: 'none' }).success).toBe(
      false,
    );
    expect(resumeInputSchema.safeParse({ startsAt: null, recruit: false }).success).toBe(false);
  });
  it('limits application questions and custom warnings', () => {
    expect(parse({ applicationQuestions: Array(11).fill('q') }).success).toBe(false);
    expect(parse({ applicationQuestions: ['x'.repeat(301)] }).success).toBe(false);
    expect(parse({ customWarnings: ['x'.repeat(61)] }).success).toBe(false);
  });
  it('rejects unknown keys', () => {
    expect(parse({ timezone: 'Europe/Kyiv' }).success).toBe(false);
    expect(parse({ status: 'recruiting' }).success).toBe(false);
  });
});

describe('approximate start window', () => {
  it('30..720 minutes, step 30; null (default) — exact time', () => {
    expect([START_WINDOW_MIN, START_WINDOW_MAX]).toEqual([30, 720]);
    expect(parse({}).data!.startWindowMinutes).toBeNull();
    for (const m of [30, 120, 720, null]) {
      expect(parse({ startWindowMinutes: m }).data?.startWindowMinutes).toBe(m);
    }
    for (const m of [0, 15, 45, 750, 60.5, '60']) {
      expect(parse({ startWindowMinutes: m }).success).toBe(false);
    }
    expect(gamePatchSchema.safeParse({ startWindowMinutes: 90 }).success).toBe(true);
    expect(gamePatchSchema.safeParse({ startWindowMinutes: 10 }).success).toBe(false);
  });
  it('schedule rule: optional window', () => {
    const rule = { startsAt: ok.startsAt, recurrence: 'weekly', weekdays: [0] };
    expect(scheduleRuleInputSchema.parse(rule).startWindowMinutes).toBeUndefined();
    expect(
      scheduleRuleInputSchema.parse({ ...rule, startWindowMinutes: null }).startWindowMinutes,
    ).toBeNull();
    expect(scheduleRuleInputSchema.safeParse({ ...rule, startWindowMinutes: 20 }).success).toBe(
      false,
    );
  });
  it('schedule rule: optional target kind for convert (campaign or module only)', () => {
    const rule = { startsAt: ok.startsAt, recurrence: 'weekly', weekdays: [0] };
    expect(scheduleRuleInputSchema.parse(rule).kind).toBeUndefined();
    expect(scheduleRuleInputSchema.parse({ ...rule, kind: 'module' }).kind).toBe('module');
    expect(scheduleRuleInputSchema.parse({ ...rule, kind: 'campaign' }).kind).toBe('campaign');
    expect(scheduleRuleInputSchema.safeParse({ ...rule, kind: 'oneshot' }).success).toBe(false);
  });
  it('kind change: only to campaign', () => {
    expect(gameKindChangeSchema.safeParse({ kind: 'campaign' }).success).toBe(true);
    expect(gameKindChangeSchema.safeParse({ kind: 'module' }).success).toBe(false);
    expect(gameKindChangeSchema.safeParse({ kind: 'oneshot' }).success).toBe(false);
    expect(gameKindChangeSchema.safeParse({}).success).toBe(false);
  });
  it('windowEnd adds the window in UTC ms (DST does not shift it)', () => {
    // Київ, 28.03.2027 03:00 → 04:00: 02:00 EET + 3 год = 06:00 EEST.
    const start = new Date('2027-03-28T00:00:00.000Z');
    expect(windowEnd(start, 180).toISOString()).toBe('2027-03-28T03:00:00.000Z');
    expect(windowEnd(start, null)).toEqual(start);
  });
});

describe('sessions estimate and play styles (План 68)', () => {
  const parse = (patch: object) => gameInputSchema(TZ).safeParse({ ...ok, ...patch });
  it('defaults: no estimate, no styles', () => {
    const g = gameInputSchema(TZ).parse(ok);
    expect(g.sessionsEstimate).toBeNull();
    expect(g.playStyles).toEqual([]);
  });
  it('estimate only for a campaign or a module', () => {
    expect(parse({ sessionsEstimate: 'short' }).success).toBe(true);
    expect(parse({ kind: 'module', sessionsEstimate: 'medium' }).success).toBe(true);
    const one = parse({
      kind: 'oneshot',
      recurrence: 'none',
      weekdays: [],
      sessionsEstimate: 'short',
    });
    expect(one.success).toBe(false);
    expect(one.error!.issues[0]!.path).toEqual(['sessionsEstimate']);
    expect(parse({ sessionsEstimate: 'forever' }).success).toBe(false);
  });
  it(`styles: canonical order, no duplicates, at most ${PLAY_STYLES_MAX}`, () => {
    const g = parse({ playStyles: ['humor', 'roleplay', 'humor'] });
    expect(g.success && g.data.playStyles).toEqual(['roleplay', 'humor']);
    expect(parse({ playStyles: ['roleplay', 'combat', 'mystery', 'humor'] }).success).toBe(false);
    expect(parse({ playStyles: ['dancing'] }).success).toBe(false);
  });
  it('search filters accept estimates and styles', () => {
    const f = searchFiltersSchema.parse({ sessionsEstimates: ['short'], playStyles: ['combat'] });
    expect(f).toMatchObject({ sessionsEstimates: ['short'], playStyles: ['combat'] });
    expect(searchFiltersSchema.safeParse({ playStyles: [] }).success).toBe(false);
  });
});

describe('gamePatchSchema', () => {
  it('accepts partial patches without filling defaults', () => {
    expect(gamePatchSchema.parse({ title: 'New' })).toEqual({ title: 'New' });
  });
  it('validates field shapes', () => {
    expect(gamePatchSchema.safeParse({ coverUrl: 'http://a.test' }).success).toBe(false);
    expect(gamePatchSchema.safeParse({ nope: 1 }).success).toBe(false);
  });
});

describe('scheduleRuleInputSchema', () => {
  it('normalizes startsAt, defaults weekdays, keeps duration optional', () => {
    expect(
      scheduleRuleInputSchema.parse({
        startsAt: '2027-01-07T19:00:00+02:00',
        recurrence: 'monthly',
      }),
    ).toEqual({ startsAt: '2027-01-07T17:00:00.000Z', recurrence: 'monthly', weekdays: [] });
    expect(
      scheduleRuleInputSchema.parse({
        startsAt: '2027-01-07T17:00:00Z',
        recurrence: 'weekly',
        weekdays: [3, 1, 3],
        durationMinutes: 180,
      }),
    ).toMatchObject({ weekdays: [1, 3], durationMinutes: 180 });
  });
  it('rejects unknown keys, odd durations and non-whole minutes', () => {
    const base = { startsAt: '2027-01-07T17:00:00Z', recurrence: 'weekly', weekdays: [3] };
    expect(scheduleRuleInputSchema.safeParse({ ...base, title: 'x' }).success).toBe(false);
    expect(scheduleRuleInputSchema.safeParse({ ...base, durationMinutes: 45 }).success).toBe(false);
    expect(
      scheduleRuleInputSchema.safeParse({ ...base, startsAt: '2027-01-07T17:00:10Z' }).success,
    ).toBe(false);
  });
});

describe('searchFiltersSchema', () => {
  it('fills defaults', () => {
    expect(searchFiltersSchema.parse({})).toEqual({
      sort: 'soonest',
      limit: 20,
      priceMode: 'any',
      calendar: { mode: 'off', includePartial: false },
    });
  });
  it('bounds limit to 1–50', () => {
    expect(searchFiltersSchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(searchFiltersSchema.safeParse({ limit: 51 }).success).toBe(false);
    expect(searchFiltersSchema.parse({ limit: 50 }).limit).toBe(50);
  });
  it('trims city and treats blank as absent', () => {
    expect(searchFiltersSchema.parse({ city: '  Київ ' }).city).toBe('Київ');
    expect(searchFiltersSchema.parse({ city: '  ' }).city).toBeUndefined();
  });
  it('custom calendar requires availability; off/mine forbid it', () => {
    const availability = { timezone: 'Europe/Kyiv', slots: [], busyDates: [] };
    expect(searchFiltersSchema.safeParse({ calendar: { mode: 'custom' } }).success).toBe(false);
    expect(
      searchFiltersSchema.safeParse({ calendar: { mode: 'custom', availability } }).success,
    ).toBe(true);
    expect(
      searchFiltersSchema.safeParse({ calendar: { mode: 'mine', availability } }).success,
    ).toBe(false);
  });
  it('gmPublicIds: optional, deduplicated, up to the limit of distinct ids', () => {
    const ids = Array.from({ length: SEARCH_GMS_MAX }, (_, i) => `gm${i}`);
    expect(searchFiltersSchema.parse({ gmPublicIds: [...ids, ...ids] }).gmPublicIds).toEqual(ids);
    expect(searchFiltersSchema.safeParse({ gmPublicIds: [...ids, 'more'] }).success).toBe(false);
    expect(searchFiltersSchema.safeParse({ gmPublicIds: [' '] }).success).toBe(false);
    // Збережене читається тією самою схемою — повторний розбір нічого не змінює.
    const saved = savedFiltersSchema.parse({ gmPublicIds: ['a', 'a', 'b'], cursor: 'x', limit: 5 });
    expect(saved.gmPublicIds).toEqual(['a', 'b']);
    expect(savedFiltersSchema.parse(saved)).toEqual(saved);
  });
  it('searchGmsInputSchema: filters default to the empty search, unknown keys fail', () => {
    expect(searchGmsInputSchema.parse({}).filters).toEqual(searchFiltersSchema.parse({}));
    expect(searchGmsInputSchema.parse({ q: '  ' }).q).toBeUndefined();
    expect(searchGmsInputSchema.safeParse({ x: 1 }).success).toBe(false);
  });
  it('limits the date window to 366 days', () => {
    const ok = { dateFrom: '2027-01-01T00:00:00Z', dateTo: '2028-01-01T00:00:00Z' };
    expect(searchFiltersSchema.safeParse(ok).success).toBe(true);
    const tooLong = { dateFrom: '2027-01-01T00:00:00Z', dateTo: '2028-01-03T00:00:00Z' };
    expect(searchFiltersSchema.safeParse(tooLong).success).toBe(false);
    const empty = { dateFrom: '2027-01-01T00:00:00Z', dateTo: '2027-01-01T00:00:00Z' };
    expect(searchFiltersSchema.safeParse(empty).success).toBe(false);
  });
  it('rejects unknown keys and dateFrom after dateTo', () => {
    expect(searchFiltersSchema.safeParse({ status: 'draft' }).success).toBe(false);
    expect(
      searchFiltersSchema.safeParse({
        dateFrom: '2027-01-10T00:00:00Z',
        dateTo: '2027-01-01T00:00:00Z',
      }).success,
    ).toBe(false);
  });
});

describe('campaign pause contracts', () => {
  it('adds the paused status, pause/resume actions and hides the reason from outsiders', () => {
    expect(GAME_STATUSES).toContain('paused');
    expect(GAME_ACTIONS).toEqual(expect.arrayContaining(['pause', 'resume']));
    expect(GAME_PRIVATE_FIELDS).toEqual(expect.arrayContaining(['pauseReason', 'pauseNote']));
  });

  it('pauseInputSchema: reason from the list, optional note ≤ 300 (empty → null)', () => {
    expect(pauseInputSchema.parse({ reason: 'vacation' })).toEqual({
      reason: 'vacation',
      note: null,
    });
    expect(pauseInputSchema.parse({ reason: 'other', note: '  до березня ' })).toEqual({
      reason: 'other',
      note: 'до березня',
    });
    expect(pauseInputSchema.parse({ reason: 'illness', note: '' }).note).toBeNull();
    expect(pauseInputSchema.safeParse({ reason: 'bored' }).success).toBe(false);
    expect(pauseInputSchema.safeParse({}).success).toBe(false);
    expect(pauseInputSchema.safeParse({ reason: 'other', note: 'x'.repeat(301) }).success).toBe(
      false,
    );
    expect(pauseInputSchema.safeParse({ reason: 'other', extra: 1 }).success).toBe(false);
  });

  it('resumeInputSchema: whole-minute startsAt (normalized to UTC) and boolean recruit', () => {
    expect(
      resumeInputSchema.parse({ startsAt: '2027-01-04T19:00:00+02:00', recruit: true }),
    ).toEqual({ startsAt: '2027-01-04T17:00:00.000Z', recruit: true });
    expect(
      resumeInputSchema.safeParse({ startsAt: '2027-01-04T17:00:30Z', recruit: false }).success,
    ).toBe(false);
    expect(resumeInputSchema.safeParse({ startsAt: '2027-01-04T17:00:00Z' }).success).toBe(false);
    expect(
      resumeInputSchema.safeParse({ startsAt: '2027-01-04T17:00:00Z', recruit: 'yes' }).success,
    ).toBe(false);
  });
});

describe('isOpenByDate / oneshotEnd / oneshotPhase', () => {
  const START = Date.parse('2027-01-04T17:00:00.000Z');
  const MIN = 60_000;
  const oneshot = {
    kind: 'oneshot',
    recurrence: 'none',
    startsAt: new Date(START).toISOString(),
    startWindowMinutes: null,
    durationMinutes: 240,
  } as const;
  const windowed = { ...oneshot, startWindowMinutes: 60 };
  const at = (min: number) => new Date(START + min * MIN);

  it('the end is the end of the start window plus the duration', () => {
    expect(oneshotEnd(oneshot)).toEqual(at(240));
    expect(oneshotEnd(windowed)).toEqual(at(300));
    expect(oneshotEnd({ ...oneshot, startsAt: new Date(START) })).toEqual(at(240));
    expect(oneshotEnd({ ...oneshot, startsAt: null })).toBeNull();
  });

  it('open until the start (the search boundary), started until the end, then ended', () => {
    const phase = (ms: number) => oneshotPhase(oneshot, new Date(START + ms));
    expect([phase(-1), phase(0), phase(1)]).toEqual(['open', 'started', 'started']);
    expect([phase(240 * MIN - 1), phase(240 * MIN)]).toEqual(['started', 'ended']);
    for (const ms of [-1, 0]) {
      expect(isOpenByDate(oneshot, new Date(START + ms))).toBe(phase(ms) === 'open');
    }
  });

  it('a start window closes nothing earlier and postpones only the end', () => {
    const phase = (min: number) => oneshotPhase(windowed, at(min));
    expect([0, 30, 60, 299, 300].map(phase)).toEqual([
      'started',
      'started',
      'started',
      'started',
      'ended',
    ]);
  });

  it('campaigns and games without a date are always open here', () => {
    const late = at(100_000);
    expect(oneshotPhase({ ...oneshot, kind: 'campaign', recurrence: 'weekly' }, late)).toBe('open');
    expect(oneshotPhase({ ...oneshot, kind: 'campaign' }, late)).toBe('open');
    expect(oneshotPhase({ ...oneshot, startsAt: null }, late)).toBe('open');
    expect(isOpenByDate({ recurrence: 'weekly', startsAt: oneshot.startsAt }, late)).toBe(true);
    expect(isOpenByDate({ recurrence: 'none', startsAt: null }, late)).toBe(false);
  });
});
