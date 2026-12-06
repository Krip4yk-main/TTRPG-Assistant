import { describe, expect, it } from 'vitest';
import { tourActionSchema } from './tour-schema.js';
import {
  applyTour,
  canResumeTour,
  hasNewTour,
  isTourDue,
  isTourLeft,
  isTourPassed,
  isTourReminderDue,
  newTour,
  nextTourSteps,
  parseTour,
  TOUR_POSTPONE_MS,
  TOUR_REMIND_MS,
  TOUR_STEPS,
  TOUR_TAB_REMIND_MS,
  tourDto,
  tourRoleOffer,
  tourRoleTraining,
  type TourAction,
  type TourState,
  type TourStepDef,
  type TourStepKey,
} from './tour.js';

const NOW = new Date('2026-11-23T10:00:00.000Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const UNTIL = later(TOUR_POSTPONE_MS).toISOString();

const PLAYER: TourStepKey[] = ['search', 'gameCard', 'myGames', 'calendar'];
const GM: TourStepKey[] = ['viewSwitch', 'createGame', 'applications', 'sessions'];
const COMMON: TourStepKey[] = ['notifications', 'profile'];

/** Застосовує дії по черзі; `string` — `see` цього кроку. */
function run(state: TourState | null, ...actions: (TourAction | string)[]): TourState {
  return actions.reduce<TourState | null>(
    (s, a) => applyTour(s, typeof a === 'string' ? { type: 'see', key: a } : a, NOW),
    state,
  )!;
}
const start = (role: 'player' | 'gm' | 'both'): TourAction => ({ type: 'start', role });
const see = (key: string): TourAction => ({ type: 'see', key });
const type = (t: 'postpone' | 'decline' | 'finish' | 'reset' | 'startNew' | 'dismissRoleOffer') =>
  ({ type: t }) as TourAction;
const startRole = (role: 'player' | 'gm'): TourAction => ({ type: 'startRole', role });
const donePlayer = () => run(newTour(), start('player'), ...PLAYER, ...COMMON, type('finish'));

/** Той самий список із новою версією кроку чи новим кроком. */
const bumped = (key: TourStepKey): TourStepDef[] =>
  TOUR_STEPS.map((s) => (s.key === key ? { ...s, version: s.version + 1 } : s));
const added = (role: 'common' | 'player' | 'gm'): TourStepDef[] => [
  ...TOUR_STEPS,
  { key: 'extra' as TourStepKey, role, version: 1 },
];

describe('leaving, the reminder and passing', () => {
  const at = (s: TourState, ms: number) => isTourReminderDue(s, later(ms));
  const DAY = TOUR_REMIND_MS;
  const leave: TourAction = { type: 'leave' };

  it('a declined or left tour is due for a reminder a day later, once', () => {
    for (const s of [
      run(newTour(), 'welcome', type('decline')),
      run(newTour(), start('player'), 'search', leave),
    ]) {
      expect(s.leftAt).toBe(NOW.toISOString());
      expect(at(s, DAY - 1)).toBe(false);
      expect(at(s, DAY)).toBe(true);
      expect(at({ ...s, reminded: true }, DAY)).toBe(false);
    }
    // Показ обірвався без жодної відповіді.
    expect(at(run(newTour(), 'welcome'), DAY)).toBe(true);
    // Давня відмова без часу.
    expect(at({ ...newTour(), status: 'declined' }, 0)).toBe(true);
  });

  it('never after a deliberate postpone, for a tour not shown yet or a passed one', () => {
    expect(at(newTour(), 9 * DAY)).toBe(false);
    const postponed = run(newTour(), start('gm'), type('postpone'));
    expect(at(postponed, 9 * DAY)).toBe(false);
    // Запізнілий відхід свідомого перенесення не скасовує, перенесення відхід — так.
    expect(run(postponed, leave)).toBe(postponed);
    expect(run(newTour(), 'welcome', leave, type('postpone')).leftAt).toBeUndefined();
    expect(at(donePlayer(), 9 * DAY)).toBe(false);
    expect(at(run(donePlayer(), startRole('gm'), type('decline')), 9 * DAY)).toBe(false);
  });

  it('declined, postponed and left are resumed from the same place', () => {
    const resume: TourAction = { type: 'resume' };
    const going = run(newTour(), start('player'), 'search', 'gameCard');
    for (const a of [type('decline'), type('postpone'), leave]) {
      const stored = parseTour(JSON.parse(JSON.stringify(run(going, a))))!;
      expect(canResumeTour(stored)).toBe(true);
      const back = run(stored, resume);
      expect(back).toMatchObject({ status: 'active', step: 'gameCard', run: going.run });
      expect(back.leftAt).toBeUndefined();
      expect(tourDto(back, NOW)).toMatchObject({ step: 'gameCard', steps: going.run });
    }
    // Відхилене — не показується само, і місця назовні не видно.
    const declined = run(going, type('decline'));
    expect(tourDto(declined, later(9 * DAY))).toMatchObject({
      due: false,
      steps: [],
      step: null,
      canResume: true,
    });
    // Давня відмова місця не має: з першого непобаченого.
    const old = run({ ...declined, run: null, step: null }, resume);
    expect(old).toMatchObject({ status: 'active', step: 'myGames' });
    // Перенесене на вітанні — знову вітання.
    expect(run(newTour(), 'welcome', type('postpone'), resume)).toMatchObject({
      status: 'active',
      run: null,
    });
  });

  it('nothing to resume: new, finished, declined on the welcome card', () => {
    for (const s of [newTour(), donePlayer(), run(newTour(), 'welcome', type('decline'))]) {
      expect(canResumeTour(s)).toBe(false);
      expect(run(s, { type: 'resume' })).toBe(s);
    }
    expect(canResumeTour(null)).toBe(false);
  });

  it('a closed tab: due in ten minutes, unless the show goes on; then another page counts', () => {
    const closed = run(newTour(), start('player'), 'search', { type: 'leave', tab: true });
    expect(at(closed, TOUR_TAB_REMIND_MS - 1)).toBe(false);
    expect(at(closed, TOUR_TAB_REMIND_MS)).toBe(true);
    expect(isTourLeft(closed)).toBe(false);
    expect(parseTour(JSON.parse(JSON.stringify(closed)))).toEqual(closed);
    const reloaded = run(closed, 'search');
    expect(reloaded.status).toBe('active');
    expect(reloaded.leftTab).toBeUndefined();
    expect(at(reloaded, TOUR_TAB_REMIND_MS)).toBe(false);
    expect(isTourLeft(run(reloaded, leave))).toBe(true);
    expect(isTourLeft(run(closed, leave))).toBe(true);
    expect(isTourLeft(run(closed, leave, type('postpone')))).toBe(false);
  });

  it('coming back clears the mark; leaving keeps the place', () => {
    const left = run(newTour(), start('player'), 'search', 'gameCard', leave);
    expect(left).toMatchObject({ status: 'postponed', postponedUntil: UNTIL, step: 'gameCard' });
    expect(isTourDue(left, later(TOUR_POSTPONE_MS))).toBe(true);
    const back = applyTour(left, see('gameCard'), later(TOUR_POSTPONE_MS))!;
    expect(back.status).toBe('active');
    expect(back.leftAt).toBeUndefined();
  });

  it('passed: finished with every step seen, kept through a reset and the stored form', () => {
    expect(donePlayer().finishedAt).toBe(NOW.toISOString());
    expect(isTourPassed(donePlayer())).toBe(true);
    const early = run(newTour(), start('player'), 'search', type('finish'));
    expect(isTourPassed(early)).toBe(false);
    expect(isTourPassed(run(newTour(), 'welcome', type('decline')))).toBe(false);
    const again = run({ ...donePlayer(), reminded: true }, type('reset'));
    expect(again).toEqual({ ...newTour(), finishedAt: NOW.toISOString(), reminded: true });
    const stored = run(newTour(), 'welcome', type('decline'));
    expect(parseTour(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    // Давній пройдений — без часу.
    const old = donePlayer();
    delete old.finishedAt;
    expect(isTourPassed(old)).toBe(true);
  });
});

describe('TOUR_STEPS', () => {
  it('has unique keys, whole versions and the welcome card first', () => {
    const keys = TOUR_STEPS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys[0]).toBe('welcome');
    expect(TOUR_STEPS.every((s) => Number.isInteger(s.version) && s.version > 0)).toBe(true);
  });

  it('keeps ≤ 7 cards for one role with the welcome and ≤ 10 steps after it for both', () => {
    for (const role of ['player', 'gm'] as const) {
      expect(nextTourSteps(run(newTour(), start(role))).length).toBeLessThanOrEqual(7);
    }
    const both = nextTourSteps(run(newTour(), start('both')));
    expect(both.filter((k) => k !== 'welcome').length).toBeLessThanOrEqual(10);
  });
});

describe('start and steps', () => {
  it('a new user is due and starts with the welcome only', () => {
    expect(tourDto(newTour(), NOW)).toEqual({
      state: newTour(),
      steps: ['welcome'],
      step: 'welcome',
      due: true,
      canResume: false,
      hasNew: false,
      roleTraining: [],
      roleOffer: null,
      serverNow: NOW.toISOString(),
    });
  });

  it.each([
    ['player', [...PLAYER, ...COMMON]],
    ['gm', [...GM, ...COMMON]],
    ['both', [...PLAYER, ...GM, ...COMMON]],
  ] as const)('%s gets only the needed steps', (role, keys) => {
    const s = run(newTour(), 'welcome', start(role));
    expect(s).toMatchObject({ role, status: 'active', step: keys[0], postponedUntil: UNTIL });
    expect(nextTourSteps(s)).toEqual(['welcome', ...keys]);
    expect(s.seen).toEqual({});
  });

  it('repeating start with the same role changes nothing', () => {
    const s = run(newTour(), start('player'), 'search', 'gameCard');
    expect(run(s, start('player'))).toBe(s);
  });

  it('another role may be chosen back on the welcome; seen steps stay', () => {
    const s = run(newTour(), start('player'), 'search', 'gameCard', start('both'));
    expect(s).toMatchObject({ role: 'both', step: 'myGames', seen: { search: 2, gameCard: 1 } });
    expect(nextTourSteps(s)).toEqual(['welcome', ...PLAYER, ...GM, ...COMMON]);
  });

  it('a finished tour is not reopened by a stale start', () => {
    for (const s of [donePlayer(), run(newTour(), type('decline'))]) {
      expect(run(s, start('gm'))).toBe(s);
    }
  });

  it('a stale welcome does not replace another run', () => {
    const s = run(donePlayer(), startRole('gm'));
    expect(run(s, start('player'))).toBe(s);
  });
});

describe('see', () => {
  it('records the version and moves forward only', () => {
    const s = run(newTour(), start('player'), 'search', 'gameCard', 'myGames');
    expect(s).toMatchObject({ step: 'myGames', seen: { search: 2, gameCard: 1, myGames: 1 } });
    expect(run(s, 'search')).toMatchObject({ step: 'myGames', seen: s.seen, status: 'active' });
  });

  it('is commutative', () => {
    const base = run(newTour(), start('player'));
    expect(run(base, 'search', 'myGames', 'gameCard')).toEqual(
      run(base, 'gameCard', 'search', 'myGames'),
    );
  });

  it('the welcome is not a seen step; showing it claims the tour for this tab', () => {
    const s = run(newTour(), 'welcome');
    expect(s).toMatchObject({ status: 'active', seen: {}, role: null, postponedUntil: UNTIL });
    expect(isTourDue(s, NOW)).toBe(false);
    expect(nextTourSteps(s)).toEqual(['welcome']);
  });

  it('ignores unknown keys, prototype names and steps of another run', () => {
    const s = run(newTour(), start('player'));
    for (const key of ['nope', '__proto__', 'constructor', 'createGame']) {
      expect(run(s, key)).toBe(s);
    }
    expect(run(newTour(), 'search')).toEqual(newTour());
  });

  it('a late see after the end is still recorded, the status is not', () => {
    const s = run(newTour(), start('player'), 'search', type('decline'), 'gameCard');
    expect(s).toMatchObject({ status: 'declined', seen: { search: 2, gameCard: 1 } });
    expect(run(s, 'gameCard')).toBe(s);
  });

  it('a late see does not undo a postpone, and starts a due one', () => {
    const p = run(newTour(), start('player'), 'search', type('postpone'));
    const late = run(p, 'gameCard');
    expect(late).toMatchObject({ status: 'postponed', postponedUntil: UNTIL, step: 'gameCard' });
    const next = later(TOUR_POSTPONE_MS);
    expect(applyTour(p, see('search'), next)).toMatchObject({
      status: 'active',
      step: 'search',
      postponedUntil: new Date(next.getTime() + TOUR_POSTPONE_MS).toISOString(),
    });
  });

  it('never lowers a version seen on a newer site', () => {
    const s = { ...run(newTour(), start('player')), seen: { search: 5 } };
    expect(run(s, 'search').seen).toEqual({ search: 5 });
  });
});

describe('postpone and due', () => {
  it('moves by 24 h and resumes from the same step, any number of times', () => {
    let s = run(newTour(), start('gm'), 'viewSwitch', 'createGame', type('postpone'));
    expect(isTourDue(s, later(TOUR_POSTPONE_MS - 1))).toBe(false);
    expect(isTourDue(s, later(TOUR_POSTPONE_MS))).toBe(true);
    expect(tourDto(s, later(TOUR_POSTPONE_MS))).toMatchObject({
      steps: ['welcome', ...GM, ...COMMON],
      step: 'createGame',
      due: true,
    });
    const again = later(3 * TOUR_POSTPONE_MS);
    s = applyTour(s, type('postpone'), again)!;
    expect(isTourDue(s, again)).toBe(false);
    expect(s.step).toBe('createGame');
  });

  it('on the welcome: resumes with the welcome', () => {
    const s = run(newTour(), 'welcome', type('postpone'));
    expect(isTourDue(s, NOW)).toBe(false);
    expect(nextTourSteps(s)).toEqual(['welcome']);
  });

  it('a lost tab is the same as postponed: not shown twice, due in 24 h', () => {
    const s = run(newTour(), start('player'), 'search');
    expect(isTourDue(s, later(TOUR_POSTPONE_MS - 1))).toBe(false);
    expect(isTourDue(s, later(TOUR_POSTPONE_MS))).toBe(true);
  });

  it('does not reopen a finished tour', () => {
    for (const s of [donePlayer(), run(newTour(), type('decline'))]) {
      expect(run(s, type('postpone'))).toBe(s);
      expect(isTourDue(s, later(10 * TOUR_POSTPONE_MS))).toBe(false);
    }
  });
});

describe('decline, finish, reset', () => {
  it('decline and finish end the tour; the first answer stays', () => {
    const declined = run(newTour(), start('player'), 'search', type('decline'));
    // Місце лишається, щоб продовжити; саме не показується.
    expect(declined).toMatchObject({ status: 'declined', step: 'search' });
    expect(nextTourSteps(declined)).toEqual([]);
    expect(run(declined, type('finish'))).toBe(declined);
    const done = donePlayer();
    expect(done).toMatchObject({ status: 'done', postponedUntil: null });
    expect(run(done, type('decline'))).toBe(done);
  });

  it('reset starts anew for anyone, the role offer is not repeated', () => {
    expect(run(null, type('reset'))).toEqual(newTour());
    expect(run(donePlayer(), type('reset'))).toEqual({
      ...newTour(),
      finishedAt: NOW.toISOString(),
    });
    expect(run(newTour(), start('gm'), 'viewSwitch', type('reset'))).toEqual(newTour());
    expect(run(donePlayer(), type('dismissRoleOffer'), type('reset'))).toEqual({
      ...newTour(),
      offeredOtherRole: true,
      finishedAt: NOW.toISOString(),
    });
  });

  it('existing users (null): no autostart, nothing but reset works', () => {
    expect(tourDto(null, NOW)).toEqual({
      state: null,
      steps: [],
      step: null,
      due: false,
      canResume: false,
      hasNew: false,
      roleTraining: [],
      roleOffer: null,
      serverNow: NOW.toISOString(),
    });
    for (const a of [
      start('player'),
      see('search'),
      startRole('gm'),
      ...(['postpone', 'decline', 'finish', 'startNew', 'dismissRoleOffer'] as const).map(type),
      { type: 'leave' } as const,
      { type: 'resume' } as const,
    ]) {
      expect(applyTour(null, a, NOW)).toBeNull();
    }
  });
});

describe('what is new', () => {
  it('nothing after the whole tour; changed and added steps of the role are new', () => {
    const s = donePlayer();
    expect(hasNewTour(s)).toBe(false);
    expect(run(s, type('startNew'))).toBe(s);
    expect(hasNewTour(s, bumped('search'))).toBe(true);
    expect(hasNewTour(s, added('common'))).toBe(true);
    const shown = applyTour(s, type('startNew'), NOW, bumped('search'))!;
    expect(shown).toMatchObject({ status: 'active', run: ['search'], step: 'search' });
    const seen = applyTour(shown, see('search'), NOW, bumped('search'))!;
    expect(seen.seen.search).toBe(3);
    expect(hasNewTour(seen, bumped('search'))).toBe(false);
  });

  it('steps of the other role and the welcome are not new', () => {
    const s = donePlayer();
    expect(hasNewTour(s, bumped('createGame'))).toBe(false);
    expect(hasNewTour(s, added('gm'))).toBe(false);
    expect(hasNewTour(s, bumped('welcome'))).toBe(false);
  });

  it('only for those who saw at least one step', () => {
    const none = run(newTour(), 'welcome', start('player'), type('decline'));
    expect(hasNewTour(none, bumped('search'))).toBe(false);
    expect(run(none, type('startNew'))).toBe(none);
    const some = run(newTour(), start('player'), 'search', type('decline'));
    expect(hasNewTour(some)).toBe(true);
    expect(run(some, type('startNew'))).toMatchObject({
      run: ['gameCard', 'myGames', 'calendar', ...COMMON],
      step: 'gameCard',
    });
  });

  it('a new step does not open the tour by itself', () => {
    expect(tourDto(donePlayer(), NOW, added('player'))).toMatchObject({ due: false, steps: [] });
  });
});

describe('the other role', () => {
  it('is offered once after the own tour, and trains only its own steps', () => {
    const s = donePlayer();
    expect(tourRoleOffer(s)).toBe('gm');
    expect(tourRoleTraining(s)).toEqual(['gm']);
    const t = run(s, startRole('gm'));
    expect(t).toMatchObject({ role: 'both', status: 'active', run: GM, step: GM[0] });
    const seen = run(t, ...GM, type('finish'));
    expect(tourRoleTraining(seen)).toEqual([]);
    expect(tourRoleOffer(seen)).toBeNull();
    expect(hasNewTour(seen)).toBe(false);
    expect(hasNewTour(seen, bumped('createGame'))).toBe(true);
  });

  it('works the other way round', () => {
    const s = run(newTour(), start('gm'), ...GM, ...COMMON, type('finish'));
    expect(tourRoleOffer(s)).toBe('player');
    expect(run(s, startRole('player')).run).toEqual(PLAYER);
  });

  it('stays available until all its steps are seen', () => {
    const s = run(donePlayer(), startRole('gm'), 'viewSwitch', 'createGame', type('decline'));
    expect(tourRoleTraining(s)).toEqual(['gm']);
    expect(tourRoleOffer(s)).toBeNull();
    // Продовжуємо з першого непобаченого; побачені — за «Назад».
    expect(run(s, startRole('gm'))).toMatchObject({ run: GM, step: 'applications' });
  });

  it('a repeated or resumed training keeps the step', () => {
    const s = run(donePlayer(), startRole('gm'), 'viewSwitch', 'createGame');
    expect(run(s, startRole('gm'))).toBe(s);
    expect(run(s, type('postpone'), startRole('gm'))).toMatchObject({
      status: 'active',
      step: 'createGame',
    });
  });

  it('the own role is not a training; no training without a role', () => {
    const s = donePlayer();
    expect(run(s, startRole('player'))).toBe(s);
    const none = run(newTour(), type('decline'));
    expect(tourRoleTraining(none)).toEqual([]);
    expect(tourRoleOffer(none)).toBeNull();
    expect(run(none, startRole('gm'))).toBe(none);
  });

  it('is not offered to «both», during the tour or after «Не треба»', () => {
    expect(tourRoleOffer(run(newTour(), start('both'), type('decline')))).toBeNull();
    expect(tourRoleOffer(run(newTour(), start('player'), 'search'))).toBeNull();
    const s = run(donePlayer(), type('dismissRoleOffer'));
    expect(tourRoleOffer(s)).toBeNull();
    expect(tourRoleTraining(s)).toEqual(['gm']);
    expect(run(s, type('dismissRoleOffer'))).toBe(s);
  });
});

describe('parseTour', () => {
  it('round-trips every state through JSON', () => {
    for (const s of [
      newTour(),
      run(newTour(), 'welcome'),
      run(newTour(), start('player'), 'search', 'gameCard'),
      run(newTour(), start('both'), 'search', type('postpone')),
      donePlayer(),
      run(donePlayer(), startRole('gm'), 'viewSwitch'),
      run(newTour(), type('decline')),
    ]) {
      expect(parseTour(JSON.parse(JSON.stringify(s)))).toEqual(s);
    }
  });

  it('treats a corrupted value as null', () => {
    for (const raw of [
      null,
      undefined,
      'x',
      7,
      [],
      {},
      { ...newTour(), status: 'x' },
      { ...newTour(), role: 'admin' },
      { ...newTour(), role: undefined },
      { ...newTour(), seen: null },
      { ...newTour(), seen: [] },
    ]) {
      expect(parseTour(raw)).toBeNull();
    }
  });

  it('drops unknown and removed keys, broken versions and dates', () => {
    const s = parseTour({
      ...run(newTour(), start('player'), 'search'),
      seen: { search: 1, gone: 3, welcome: 1, gameCard: 'x', myGames: -1 },
      run: ['welcome', 'gone', 'search', 'gameCard', 5],
      step: 'gone',
      postponedUntil: 'soon',
      extra: true,
    });
    expect(s).toEqual({
      ...run(newTour(), start('player')),
      seen: { search: 1 },
      run: ['welcome', 'search', 'gameCard'],
      step: 'gameCard',
      postponedUntil: null,
    });
    expect(isTourDue(s, NOW)).toBe(true);
  });

  it('a run with no steps left is finished', () => {
    const s = parseTour({ ...run(newTour(), start('player')), run: ['welcome', 'gone'] });
    expect(s).toMatchObject({ status: 'done', run: null, step: null });
  });
});

describe('tourActionSchema', () => {
  it('accepts every action and any step key', () => {
    for (const action of [
      start('both'),
      see('whatever'),
      startRole('gm'),
      ...(['postpone', 'decline', 'finish', 'reset', 'startNew', 'dismissRoleOffer'] as const).map(
        type,
      ),
    ]) {
      expect(tourActionSchema.parse({ action })).toEqual({ action });
    }
  });

  it('rejects the rest', () => {
    for (const body of [
      {},
      { action: 'reset' },
      { action: { type: 'x' } },
      { action: { type: 'start' } },
      { action: { type: 'start', role: 'admin' } },
      { action: { type: 'startRole', role: 'both' } },
      { action: { type: 'see', key: '' } },
      { action: { type: 'see', key: 'a'.repeat(65) } },
      { action: { type: 'postpone', until: '2030-01-01' } },
      { action: { type: 'reset' }, now: 1 },
    ]) {
      expect(tourActionSchema.safeParse(body).success).toBe(false);
    }
  });
});
