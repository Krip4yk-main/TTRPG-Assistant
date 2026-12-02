import { ACHIEVEMENT_YEARS, DICE_BAG, dayNumber, toZoned } from '@nri/shared';

/**
 * Чисті правила ачівок: факти людини → що й коли здобуто. Дані збирає `facts.ts`.
 *
 * Зарахована сесія — проведена, з майстром і щонайменше двома присутніми гравцями; не більше двох
 * на добу людини (у її поясі), раніші перемагають. «Різні люди» — лише ті, кого `qualified`
 * підтверджує: живий акаунт зі способом входу, старший за тиждень.
 */

/** Найбільше зарахованих сесій на добу людини. */
export const MAX_SESSIONS_PER_DAY = 2;
export const MIN_PLAYERS_PRESENT = 2;
/** Скільки гравців має бути за «повним столом» і сесій у «завершеній кампанії». */
const FULL_TABLE_PLAYERS = 4;
const CAMPAIGN_END_SESSIONS = 5;

/** Проведена сесія, у якій людина була майстром або присутнім гравцем. */
export interface SessionFact {
  sessionId: number;
  startsAt: Date;
  /** Кінець сесії — мить, коли вона «здобута». */
  endsAt: Date;
  gameId: number;
  role: 'player' | 'gm';
  gmId: number;
  system: string;
  format: 'online' | 'offline';
  /** Кампанію завершено, і людина була в ній до кінця: коли. */
  campaignEndedAt: Date | null;
  isCampaign: boolean;
  /** Присутні гравці (без майстра). */
  players: readonly number[];
  /** Усі учасники на час сесії були присутні. */
  allPresent: boolean;
  hasSummary: boolean;
}

/**
 * Чи рахується людина серед «різних людей» на мить `at`: живий акаунт зі способом входу, старший
 * за тиждень.
 */
export type Qualified = (userId: number, at: Date) => boolean;

/**
 * Відповідь «буду» з явною позначкою присутності (для «Слово тримає»). Без позначки сесія серії
 * не рве й не подовжує: це не провина людини.
 */
export interface KeptWordFact {
  sessionId: number;
  startsAt: Date;
  endsAt: Date;
  present: boolean;
}

export interface UserFacts {
  timezone: string;
  registeredAt: Date;
  sessions: readonly SessionFact[];
  keptWord: readonly KeptWordFact[];
  /** Перший опрацьований відгук тестера. */
  testerAt: Date | null;
  /** Коли пройдено навчання. */
  tourAt: Date | null;
  /** Гравці, чия перша зарахована сесія — в цього майстра: сесія → люди. */
  newcomers: ReadonlyMap<number, readonly number[]>;
  /** Кубики (План 55): лічильники `user_dice_stats`; немає — ще не кидала. */
  dice?: DiceFact | null;
  /** Календар (План 55). */
  calendar?: CalendarFact;
}

export interface DiceFact {
  firstAt: Date;
  counted: number;
  sidesMask: number;
  bagAt: Date | null;
  hundredAt: Date | null;
  critAt: Date | null;
  failAt: Date | null;
  oddsAt: Date | null;
  riseAt?: Date | null;
  fallAt?: Date | null;
  streakAt?: Date | null;
}

export interface CalendarFact {
  /** Хвилин вільного часу в типовому тижні. */
  templateMinutes: number;
  /** Різних майбутніх тижнів з особливими днями. */
  aheadWeeks: number;
  /** Коли підключено зовнішній календар. */
  importAt: Date | null;
  /** Перший голос у кожному опитуванні часу гри, за часом. */
  pollVotes: readonly Date[];
}

/** «Мене можна знайти»: стільки хвилин вільного часу в типовому тижні. */
export const CALENDAR_WEEK_MINUTES = 6 * 60;
/** «Планую наперед»: особливі дні в стількох різних тижнях. */
export const CALENDAR_AHEAD_WEEKS = 3;
const TIME_VOTES = 5;
const DICE_HUNDRED = 100;

export interface Earned {
  /** Ключ → коли здобуто. */
  earned: Map<string, Date>;
  /** Ключ → скільки є (для прогресу). */
  have: Map<string, number>;
}

const byTime = (a: { startsAt: Date }, b: { startsAt: Date }) =>
  a.startsAt.getTime() - b.startsAt.getTime();

const localDay = (d: Date, tz: string) => {
  const z = toZoned(d, tz);
  return { n: dayNumber(z.year, z.month, z.day), day: z.day };
};

/** Зараховані сесії за часом: достатньо гравців і не більше двох на добу. */
export function countedSessions(f: Pick<UserFacts, 'sessions' | 'timezone'>): SessionFact[] {
  const perDay = new Map<number, number>();
  return [...f.sessions]
    .filter((s) => s.players.length >= MIN_PLAYERS_PRESENT)
    .sort((a, b) => byTime(a, b) || a.sessionId - b.sessionId)
    .filter((s) => {
      const { n } = localDay(s.startsAt, f.timezone);
      const used = perDay.get(n) ?? 0;
      perDay.set(n, used + 1);
      return used < MAX_SESSIONS_PER_DAY;
    });
}

/** Дата річниці (29 лютого → 1 березня в невисокосний рік). */
function anniversary(from: Date, years: number): Date {
  const d = new Date(from);
  d.setUTCFullYear(from.getUTCFullYear() + years);
  return d;
}

/** Завершені роки від реєстрації, у яких була хоч одна сесія: кінці цих років. */
export function activeYears(registeredAt: Date, at: readonly Date[], now: Date): Date[] {
  const out: Date[] = [];
  for (let k = 0; ; k++) {
    const end = anniversary(registeredAt, k + 1);
    if (end > now) return out;
    const start = anniversary(registeredAt, k);
    if (at.some((d) => d >= start && d < end)) out.push(end);
  }
}

export function evaluate(f: UserFacts, now: Date, qualified: Qualified): Earned {
  const earned = new Map<string, Date>();
  const have = new Map<string, number>();
  const give = (key: string, at: Date | undefined | null) => {
    if (at && at <= now && !earned.has(key)) earned.set(key, at);
  };
  /** N-та подія списку здобуває ключ. */
  const nth = (key: string, list: readonly Date[], n: number) => {
    have.set(key, Math.min(list.length, n));
    give(key, list[n - 1]);
  };
  /** Дати, коли з'явився кожен новий елемент. */
  const firsts = <T>(rows: readonly SessionFact[], of: (s: SessionFact) => readonly T[]) => {
    const seen = new Set<T>();
    const out: Date[] = [];
    for (const s of rows) {
      for (const v of of(s)) {
        if (seen.has(v)) continue;
        seen.add(v);
        out.push(s.endsAt);
      }
    }
    return out;
  };

  const counted = countedSessions(f);
  const played = counted.filter((s) => s.role === 'player');
  const led = counted.filter((s) => s.role === 'gm');
  const ends = (list: readonly SessionFact[]) => list.map((s) => s.endsAt);

  nth('first_session', ends(played), 1);
  nth('sessions_10', ends(played), 10);
  nth('sessions_50', ends(played), 50);
  nth('sessions_150', ends(played), 150);
  nth('gm_first', ends(led), 1);
  nth('gm_10', ends(led), 10);
  nth('gm_50', ends(led), 50);
  nth('gm_150', ends(led), 150);

  const systems = firsts(played, (s) => [s.system]);
  nth('systems_3', systems, 3);
  nth('systems_8', systems, 8);
  nth(
    'gms_5',
    firsts(played, (s) => (qualified(s.gmId, s.startsAt) ? [s.gmId] : [])),
    5,
  );
  const people = firsts(led, (s) => s.players.filter((u) => qualified(u, s.startsAt)));
  nth('gm_players_10', people, 10);
  nth('gm_players_30', people, 30);
  nth(
    'gm_newcomers_5',
    // Новачок щойно зареєстрований, тож вік акаунта — на зараз.
    firsts(led, (s) => (f.newcomers.get(s.sessionId) ?? []).filter((u) => qualified(u, now))),
    5,
  );
  nth('gm_summaries_10', ends(led.filter((s) => s.hasSummary)), 10);

  const perGame = (rows: readonly SessionFact[]) => {
    const m = new Map<number, SessionFact[]>();
    for (const s of rows) m.set(s.gameId, [...(m.get(s.gameId) ?? []), s]);
    return [...m.values()];
  };
  const campaigns = perGame(played.filter((s) => s.isCampaign));
  const longest = campaigns.reduce((n, g) => Math.max(n, g.length), 0);
  have.set('campaign_20', Math.min(longest, 20));
  give(
    'campaign_20',
    campaigns
      .map((g) => g[19]?.endsAt)
      .filter((d): d is Date => d !== undefined)
      .sort((a, b) => a.getTime() - b.getTime())[0],
  );
  const ended = (games: SessionFact[][]) =>
    games
      .filter((g) => g.length >= CAMPAIGN_END_SESSIONS && g[0]!.campaignEndedAt)
      .map((g) => g[0]!.campaignEndedAt!)
      .sort((a, b) => a.getTime() - b.getTime())[0];
  give('campaign_end', ended(campaigns));
  give('gm_campaign_end', ended(perGame(led.filter((s) => s.isCampaign))));

  const later = (a?: Date, b?: Date) => (a && b ? (a > b ? a : b) : undefined);
  give('both_sides', later(played[0]?.endsAt, led[0]?.endsAt));
  give(
    'both_formats',
    later(
      counted.find((s) => s.format === 'online')?.endsAt,
      counted.find((s) => s.format === 'offline')?.endsAt,
    ),
  );
  give(
    'full_table',
    counted.find((s) => s.allPresent && s.players.length >= FULL_TABLE_PLAYERS)?.endsAt,
  );
  give('nat_20', counted.find((s) => localDay(s.startsAt, f.timezone).day === 20)?.endsAt);
  give('tester', f.testerAt);
  give('tour_done', f.tourAt);

  let run = 0;
  let best = 0;
  // Подовжує серію лише зарахована сесія (достатньо гравців, не більше двох на добу).
  const countedIds = new Set(counted.map((s) => s.sessionId));
  for (const k of [...f.keptWord].sort(byTime)) {
    if (k.present && !countedIds.has(k.sessionId)) continue;
    run = k.present ? run + 1 : 0;
    best = Math.max(best, run);
    if (run >= 10) give('kept_word_10', k.endsAt);
  }
  have.set('kept_word_10', Math.min(earned.has('kept_word_10') ? best : run, 10));

  const years = activeYears(
    f.registeredAt,
    counted.map((s) => s.startsAt),
    now,
  );
  for (const n of ACHIEVEMENT_YEARS) nth(`years_${n}`, years, n);

  // Календар: стан «зараз» (минулі дні стираються), тож здобуто — в мить перевірки.
  const cal = f.calendar;
  if (cal) {
    if (cal.templateMinutes >= CALENDAR_WEEK_MINUTES) give('calendar_week', now);
    have.set('calendar_ahead', Math.min(cal.aheadWeeks, CALENDAR_AHEAD_WEEKS));
    if (cal.aheadWeeks >= CALENDAR_AHEAD_WEEKS) give('calendar_ahead', now);
    give('calendar_sync', cal.importAt);
    nth('time_votes_5', cal.pollVotes, TIME_VOTES);
  }

  const dice = f.dice;
  if (dice) {
    give('dice_first', dice.firstAt);
    let bag = 0;
    for (let x = dice.sidesMask; x; x &= x - 1) bag++;
    have.set('dice_bag', Math.min(bag, DICE_BAG.length));
    give('dice_bag', dice.bagAt);
    have.set('dice_100', Math.min(dice.counted, DICE_HUNDRED));
    give('dice_100', dice.hundredAt);
    give('dice_crit', dice.critAt);
    give('dice_fail', dice.failAt);
    give('dice_odds', dice.oddsAt);
    give('dice_rise', dice.riseAt);
    give('dice_fall', dice.fallAt);
    give('dice_streak', dice.streakAt);
  }

  return { earned, have };
}
