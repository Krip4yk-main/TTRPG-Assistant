import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACHIEVEMENTS, ACHIEVEMENT_FRAMES, shownAchievements } from '@nri/shared';
import {
  activeYears,
  countedSessions,
  evaluate,
  type SessionFact,
  type UserFacts,
} from '../../src/achievements/rules.js';

const KYIV = 'Europe/Kyiv';
const DAY = 86_400_000;
const NOW = new Date('2026-12-01T12:00:00Z');
const REG = new Date('2024-01-10T10:00:00Z');
let nextId = 1;
/** Сесія о 18:00 UTC через `day` діб від 2026-01-01 (3 год). */
const at = (day: number, hour = 18) => new Date(Date.UTC(2026, 0, 1 + day, hour));
const s = (day: number, p: Partial<SessionFact> = {}): SessionFact => {
  const startsAt = p.startsAt ?? at(day);
  return {
    sessionId: nextId++,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 3 * 3_600_000),
    gameId: 1,
    role: 'player',
    gmId: 100,
    system: '#1',
    format: 'online',
    isCampaign: true,
    campaignEndedAt: null,
    players: [1, 2],
    allPresent: false,
    hasSummary: false,
    ...p,
  };
};
const facts = (p: Partial<UserFacts> = {}): UserFacts => ({
  timezone: KYIV,
  registeredAt: REG,
  sessions: [],
  keptWord: [],
  testerAt: null,
  tourAt: null,
  newcomers: new Map(),
  ...p,
});
const run = (p: Partial<UserFacts>, qualified: (id: number) => boolean = () => true) =>
  evaluate(facts(p), NOW, qualified);
const many = (n: number, p: (i: number) => Partial<SessionFact> = () => ({})) =>
  Array.from({ length: n }, (_, i) => s(i, p(i)));
const keys = (p: Partial<UserFacts>, q?: (id: number) => boolean) => [...run(p, q).earned.keys()];

describe('catalog', () => {
  it('keys are unique; frames and year steps belong to it', () => {
    expect(new Set(ACHIEVEMENTS.map((a) => a.key)).size).toBe(ACHIEVEMENTS.length);
    expect(ACHIEVEMENTS.filter((a) => !a.group)).toHaveLength(40);
    expect(ACHIEVEMENT_FRAMES).toHaveLength(7);
    expect(ACHIEVEMENTS.every((a) => a.key.length <= 40)).toBe(true);
  });
  it('every achievement has a picture on the site, and there are no extra ones', () => {
    const dir = new URL('../../../frontend/public/achievement-marks/', import.meta.url);
    const need = new Set(ACHIEVEMENTS.map((a) => `${a.icon}.svg`));
    expect(new Set(readdirSync(dir))).toEqual(need);
  });
  it('only the highest year step is shown; unknown keys are dropped', () => {
    const list = ['years_1', 'first_session', 'years_3', 'from_the_future'].map((key) => ({ key }));
    expect(shownAchievements(list).map((x) => x.key)).toEqual(['first_session', 'years_3']);
  });
  it('the rules know every key of the catalog', () => {
    const { have, earned } = run({
      sessions: many(1),
      calendar: { templateMinutes: 0, aheadWeeks: 0, importAt: null, pollVotes: [] },
      dice: {
        firstAt: at(0),
        counted: 0,
        sidesMask: 0,
        bagAt: null,
        hundredAt: null,
        critAt: null,
        failAt: null,
        oddsAt: null,
      },
    });
    const known = new Set([
      ...have.keys(),
      ...earned.keys(),
      'campaign_end',
      'gm_campaign_end',
      'both_sides',
      'both_formats',
      'full_table',
      'nat_20',
      'tester',
      'tour_done',
      'calendar_week',
      'calendar_sync',
      'dice_first',
      'dice_crit',
      'dice_fail',
      'dice_odds',
      'dice_rise',
      'dice_fall',
      'dice_streak',
      // Обмежені роздає окремий прохід (`pioneers.ts`).
      ...ACHIEVEMENTS.filter((a) => a.limited).map((a) => a.key),
    ]);
    for (const a of ACHIEVEMENTS) expect(known, a.key).toContain(a.key);
  });
});

describe('counted sessions', () => {
  it('needs two present players', () => {
    expect(keys({ sessions: [s(0, { players: [1] })] })).toEqual([]);
    expect(keys({ sessions: [s(0)] })).toContain('first_session');
  });
  it('at most two a day — in the person zone, earlier ones win, roles together', () => {
    const three = [s(0, { startsAt: at(0, 8) }), s(0, { startsAt: at(0, 12), role: 'gm' }), s(0)];
    expect(countedSessions(facts({ sessions: three })).map((x) => x.sessionId)).toEqual([
      three[0]!.sessionId,
      three[1]!.sessionId,
    ]);
    // 22:30 UTC — уже наступна доба в Києві, але та сама в UTC.
    const late = [
      s(0, { startsAt: at(0, 8) }),
      s(0, { startsAt: at(0, 12) }),
      s(0, { startsAt: new Date(at(0, 22).getTime() + 1_800_000) }),
    ];
    expect(countedSessions(facts({ sessions: late }))).toHaveLength(3);
    expect(countedSessions(facts({ sessions: late, timezone: 'UTC' }))).toHaveLength(2);
  });
  it('a night of ten sessions gives two', () => {
    const night = Array.from({ length: 10 }, (_, i) =>
      s(0, { startsAt: new Date(at(0, 1).getTime() + i * 1_800_000) }),
    );
    expect(run({ sessions: night }).have.get('sessions_10')).toBe(2);
  });
});

describe('thresholds', () => {
  it('N−1 / N; the date is the end of the session that crossed the line', () => {
    expect(run({ sessions: many(9) }).earned.has('sessions_10')).toBe(false);
    expect(run({ sessions: many(9) }).have.get('sessions_10')).toBe(9);
    const ten = many(11);
    expect(run({ sessions: ten }).earned.get('sessions_10')).toEqual(ten[9]!.endsAt);
  });
  it('player and gm counts are separate; both sides', () => {
    const mix = [...many(1), s(5, { role: 'gm' })];
    const e = run({ sessions: mix }).earned;
    expect(e.get('both_sides')).toEqual(mix[1]!.endsAt);
    expect(e.has('gm_first')).toBe(true);
    expect(keys({ sessions: many(3) })).not.toContain('both_sides');
  });
  it('systems, formats, different GMs (only qualified ones)', () => {
    const list = many(8, (i) => ({
      system: `#${i}`,
      gmId: 100 + i,
      format: i ? 'online' : 'offline',
    }));
    const got = keys({ sessions: list });
    expect(got).toEqual(
      expect.arrayContaining(['systems_3', 'systems_8', 'gms_5', 'both_formats']),
    );
    const sock = keys({ sessions: list }, (id) => id < 104);
    expect(sock).not.toContain('gms_5');
    expect(keys({ sessions: many(8, () => ({ system: '#1' })) })).not.toContain('systems_3');
  });
  it('gm: different players and newcomers count qualified people only', () => {
    const list = many(5, (i) => ({ role: 'gm', players: [10 + i * 2, 11 + i * 2] }));
    expect(keys({ sessions: list })).toContain('gm_players_10');
    expect(keys({ sessions: list }, (id) => id !== 19)).not.toContain('gm_players_10');
    const newcomers = new Map(list.map((x, i) => [x.sessionId, [10 + i * 2]]));
    expect(keys({ sessions: list, newcomers })).toContain('gm_newcomers_5');
    expect(keys({ sessions: list, newcomers }, (id) => id !== 10)).not.toContain('gm_newcomers_5');
  });
  it('gm summaries: only sessions with a summary', () => {
    const list = many(12, (i) => ({ role: 'gm', hasSummary: i > 1 }));
    expect(keys({ sessions: list })).toContain('gm_summaries_10');
    expect(keys({ sessions: list.slice(0, 11) })).not.toContain('gm_summaries_10');
  });
});

describe('campaigns', () => {
  const end = at(60);
  it('to the credits: five sessions and staying till the end', () => {
    expect(
      run({ sessions: many(5, () => ({ campaignEndedAt: end })) }).earned.get('campaign_end'),
    ).toEqual(end);
    expect(keys({ sessions: many(4, () => ({ campaignEndedAt: end })) })).not.toContain(
      'campaign_end',
    );
    expect(keys({ sessions: many(6) })).not.toContain('campaign_end');
  });
  it('gm end is separate; 20 sessions of one campaign, not of two', () => {
    expect(keys({ sessions: many(5, () => ({ campaignEndedAt: end, role: 'gm' })) })).toContain(
      'gm_campaign_end',
    );
    expect(keys({ sessions: many(20) })).toContain('campaign_20');
    const two = many(22, (i) => ({ gameId: 1 + (i % 2) }));
    expect(keys({ sessions: two })).not.toContain('campaign_20');
    expect(run({ sessions: two }).have.get('campaign_20')).toBe(11);
  });
});

describe('word, table, date, tester', () => {
  /** Відповіді «буду» на сесії; `missAt` — не прийшов (її серед зіграних немає). */
  const word = (n: number, missAt = -1, p: (i: number) => Partial<SessionFact> = () => ({})) => {
    const all = many(n, p);
    return {
      sessions: all.filter((_, i) => i !== missAt),
      keptWord: all.map((x, i) => ({
        sessionId: x.sessionId,
        startsAt: x.startsAt,
        endsAt: x.endsAt,
        present: i !== missAt,
      })),
    };
  };
  it('ten in a row; a miss starts over', () => {
    expect(run(word(10)).earned.get('kept_word_10')).toEqual(at(9, 21));
    expect(keys(word(10, 5))).not.toContain('kept_word_10');
    expect(run(word(10, 5)).have.get('kept_word_10')).toBe(4);
    expect(keys(word(16, 5))).toContain('kept_word_10');
  });
  it('only counted sessions make the streak', () => {
    expect(keys(word(10, -1, () => ({ players: [1] })))).not.toContain('kept_word_10');
    expect(keys(word(10, -1, (i) => ({ startsAt: at(0, i) })))).not.toContain('kept_word_10');
  });
  it('full table needs everyone and four players', () => {
    expect(keys({ sessions: [s(0, { allPresent: true, players: [1, 2, 3, 4] })] })).toContain(
      'full_table',
    );
    expect(keys({ sessions: [s(0, { allPresent: true, players: [1, 2, 3] })] })).not.toContain(
      'full_table',
    );
    expect(keys({ sessions: [s(0, { players: [1, 2, 3, 4] })] })).not.toContain('full_table');
  });
  it('natural twenty: the 20th in the person zone', () => {
    const d = new Date('2026-03-19T22:30:00Z'); // 20-те 00:30 у Києві
    expect(keys({ sessions: [s(0, { startsAt: d })] })).toContain('nat_20');
    expect(keys({ sessions: [s(0, { startsAt: d })], timezone: 'UTC' })).not.toContain('nat_20');
  });
  it('calendar (План 55): thresholds, progress, sync and five time polls', () => {
    const cal = (p: Partial<NonNullable<UserFacts['calendar']>>) => ({
      calendar: { templateMinutes: 0, aheadWeeks: 0, importAt: null, pollVotes: [], ...p },
    });
    expect(keys(cal({ templateMinutes: 359 }))).toEqual([]);
    expect(keys(cal({ templateMinutes: 360 }))).toEqual(['calendar_week']);
    expect(run(cal({ aheadWeeks: 2 })).have.get('calendar_ahead')).toBe(2);
    expect(keys(cal({ aheadWeeks: 3 }))).toEqual(['calendar_ahead']);
    expect(keys(cal({ importAt: at(1) }))).toEqual(['calendar_sync']);
    expect(keys(cal({ pollVotes: [at(1), at(2), at(3), at(4)] }))).toEqual([]);
    expect(
      run(cal({ pollVotes: [at(1), at(2), at(3), at(4), at(5)] })).earned.get('time_votes_5'),
    ).toEqual(at(5));
  });
  it('dice (План 55): from the counters', () => {
    const dice = {
      firstAt: at(1),
      counted: 42,
      sidesMask: 0b0000111,
      bagAt: null,
      hundredAt: null,
      critAt: at(2),
      failAt: null,
      oddsAt: null,
    };
    const r = run({ dice });
    expect([...r.earned.keys()].sort()).toEqual(['dice_crit', 'dice_first']);
    expect(r.have.get('dice_bag')).toBe(3);
    expect(r.have.get('dice_100')).toBe(42);
    expect(
      keys({
        dice: { ...dice, bagAt: at(3), hundredAt: at(4), failAt: at(5), oddsAt: at(6) },
      }).sort(),
    ).toEqual(['dice_100', 'dice_bag', 'dice_crit', 'dice_fail', 'dice_first', 'dice_odds']);
  });
  it('tester, the tour; nothing from the future', () => {
    expect(keys({ tourAt: at(3) })).toEqual(['tour_done']);
    expect(keys({ testerAt: at(3) })).toEqual(['tester']);
    expect(keys({ testerAt: new Date(NOW.getTime() + DAY) })).toEqual([]);
  });
});

describe('years', () => {
  const d = (iso: string) => new Date(iso);
  it('a year from the registration date with at least one session; a gap does not reset', () => {
    const reg = d('2020-05-01T00:00:00Z');
    // Роки: 20–21 так, 21–22 ні, 22–23 так, 23–24 так; 24–25 ні; 25–26 так.
    const when = ['2020-06-01', '2022-07-01', '2024-04-30', '2025-12-01'].map((x) =>
      d(`${x}T12:00:00Z`),
    );
    expect(activeYears(reg, when, NOW).map((x) => x.toISOString().slice(0, 10))).toEqual([
      '2021-05-01',
      '2023-05-01',
      '2024-05-01',
      '2026-05-01',
    ]);
  });
  it('the current unfinished year does not count; the anniversary is exact', () => {
    const reg = d('2025-12-01T12:00:00Z');
    expect(activeYears(reg, [d('2026-01-01T00:00:00Z')], d('2026-12-01T11:59:59Z'))).toEqual([]);
    expect(activeYears(reg, [d('2026-01-01T00:00:00Z')], NOW)).toHaveLength(1);
  });
  it('29 February and steps 1, 2 from two active years', () => {
    expect(activeYears(d('2024-02-29T00:00:00Z'), [d('2024-03-05T00:00:00Z')], NOW)).toEqual([
      d('2025-03-01T00:00:00Z'),
    ]);
    const list = [
      s(0, { startsAt: d('2024-05-01T18:00:00Z') }),
      s(0, { startsAt: d('2025-05-01T18:00:00Z') }),
    ];
    expect(keys({ sessions: list }).filter((k) => k.startsWith('years'))).toEqual([
      'years_1',
      'years_2',
    ]);
  });
});
