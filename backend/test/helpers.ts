import { sql } from 'drizzle-orm';
import type { Pool } from 'mysql2/promise';
import { loadEnv } from '../src/config/env.js';
import type { AppDeps } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import type { Db } from '../src/db/client.js';
import { users } from '../src/db/schema/index.js';
import { generatePublicId } from '../src/users/nickname.js';
import { createRedis } from '../src/redis/client.js';

export const TEST_PEPPER = 'test-pepper-0123456789abcdefghijklmnop';
/** Тестовий ключ шифрування посилань iCal (32 байти, base64). */
export const TEST_CALENDAR_IMPORT_KEY = Buffer.from('test-calendar-import-key-0123456').toString(
  'base64',
);

const pools = new WeakMap<Db, { end(): Promise<void> }>();

export async function closeDeps(deps: AppDeps): Promise<void> {
  deps.redis.disconnect();
  await pools.get(deps.db)?.end();
}

export async function testDeps(extraEnv: Record<string, string> = {}): Promise<AppDeps> {
  const dbUrl = process.env.DATABASE_URL_TEST;
  if (!dbUrl) throw new Error('DATABASE_URL_TEST is required for tests');
  const base = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const redisUrl = `${base.replace(/\/\d+$/, '')}/${process.env.TEST_REDIS_DB ?? '15'}`;
  const env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: dbUrl,
    REDIS_URL: redisUrl,
    REALTIME_ADAPTER_KEY: process.env.REALTIME_ADAPTER_KEY,
    IDENTITY_PEPPER: TEST_PEPPER,
    INTERNAL_API_KEY: 'test-internal-key-0123456789abcdefghij',
    CALENDAR_IMPORT_KEY: TEST_CALENDAR_IMPORT_KEY,
    ...extraEnv,
  });
  const { db, pool } = createDb(dbUrl);
  syncDbClock(pool);
  pools.set(db, pool);
  const redis = createRedis(redisUrl);
  return { env, db, redis };
}

/**
 * Час MySQL = час JS у тестах. `CURRENT_TIMESTAMP`/`NOW()` у SQL і дефолтах колонок бачать
 * сесійний `TIMESTAMP`, тож щоразу, коли пул видає з'єднання (запит, `execute`, транзакція,
 * зокрема з'єднання з черги очікування), спершу ставимо `SET TIMESTAMP` = поточний `Date.now()`
 * тестового годинника — константного `TEST_NOW`, підміненого тестом (`vi.setSystemTime`) чи
 * реального (`vi.useRealTimers()`). З'єднання віддається лише після успішного `SET`; збій `SET`
 * знищує з'єднання й передає помилку викликачу. У межах транзакції час БД фіксується на її
 * початку (кілька `CURRENT_TIMESTAMP` у транзакції однакові — у проді вони могли б різнитися).
 * `SYSDATE()` на `SET TIMESTAMP` не зважає (у коді не вживається).
 */
export function syncDbClock(pool: Pool): void {
  const core = pool.pool;
  const getConnection = core.getConnection.bind(core);
  core.getConnection = (cb) =>
    getConnection((err, conn) => {
      if (err) return cb(err, conn);
      const now = Date.now();
      // `SET TIMESTAMP = 0` (і від'ємні) MySQL трактує як «повернути реальний час» — це тихо
      // розсинхронізувало б БД із тестовим годинником.
      if (!(now > 0)) {
        conn.release();
        return cb(new Error(`syncDbClock: тестовий Date.now() = ${now}, а має бути > 0`), conn);
      }
      // Запит іде лише після успішного SET: інакше він виконався б із чужим часом.
      conn.query(`SET TIMESTAMP = ${(now / 1000).toFixed(3)}`, (setErr) => {
        if (setErr) {
          conn.destroy();
          return cb(setErr, conn);
        }
        cb(null, conn);
      });
    });
}

const TABLES = [
  'legal_acceptances',
  'text_alerts',
  'saved_searches',
  'sponsors',
  'venue_quiet_windows',
  'partner_events',
  'poster_posts',
  'partner_widgets',
  'partner_widget_views',
  'partner_feed_stats',
  'external_games',
  'partner_feeds',
  'partner_sponsor_stats',
  'partner_members',
  'convention_signups',
  'convention_slots',
  'convention_rooms',
  'conventions',
  'game_venues',
  'venues',
  'club_event_signups',
  'club_event_tables',
  'club_events',
  'game_clubs',
  'club_gms',
  'partner_item_clicks',
  'partner_item_systems',
  'partner_items',
  'partnerships',
  'partners',
  'tester_reports',
  'guest_reports',
  'game_rolls',
  'dice_alerts',
  'user_dice_stats',
  'time_poll_answers',
  'time_polls',
  'game_takedowns',
  'calendar_feeds',
  'calendar_import_busy',
  'calendar_imports',
  'rsvp_decline_notices',
  'calendar_reminders',
  'poll_votes',
  'poll_options',
  'polls',
  'demo_entities',
  'moderation_digest_log',
  'moderation_log',
  'sanction_appeals',
  'complaints',
  'sanctions',
  'rating_reminder_log',
  'published_ratings',
  'ratings',
  'entity_views',
  'telegram_outbox',
  'reminder_log',
  'notifications',
  'notification_prefs',
  'calendar_pinned_games',
  'user_settings',
  'notes',
  'session_rsvp',
  'session_attendance',
  'game_sessions',
  'application_constraint_responses',
  'game_applications',
  'gm_blacklist',
  'game_bans',
  'game_members',
  'game_content_warnings',
  'game_safety_topics',
  'game_staleness_log',
  'game_term_changes',
  'channel_posts',
  'channel_digests',
  'traffic_stats',
  'games',
  'user_achievements',
  'achievement_settings',
  'play_again',
  'player_requests',
  'replacement_invites',
  'replacement_calls',
  'game_invites',
  'availability_busy_dates',
  'availability_days',
  'availability_busy_slots',
  'availability_slots',
  'user_profiles',
  'hidden_profile_games',
  'events',
  'jobs',
  'identity_tombstones',
  'sessions',
  'auth_identities',
  'users',
];

/** Один запит: які з таблиць `TABLES` зараз не порожні. */
const NON_EMPTY = sql.raw(
  TABLES.map((t) => `SELECT '${t}' AS t FROM DUAL WHERE EXISTS (SELECT 1 FROM \`${t}\`)`).join(
    ' UNION ALL ',
  ),
);

/**
 * Очищує тестову БД між тестами. `TRUNCATE` усіх таблиць коштував ~1.2 с на тест (InnoDB
 * перестворює кожну таблицю), тож чистимо лише непорожні таблиці через `DELETE` і скидаємо
 * їм `AUTO_INCREMENT` (тести можуть розраховувати на id з 1) — ~30 мс.
 */
export async function resetDb(db: Db): Promise<void> {
  // Одна транзакція = одне з'єднання, тож SET FOREIGN_KEY_CHECKS діє на всі запити.
  await db.transaction(async (tx) => {
    const [rows] = (await tx.execute(NON_EMPTY)) as unknown as [{ t: string }[]];
    if (rows.length === 0) return;
    await tx.execute(sql`SET FOREIGN_KEY_CHECKS = 0`);
    try {
      for (const { t } of rows) {
        await tx.execute(sql.raw(`DELETE FROM \`${t}\``));
        await tx.execute(sql.raw(`ALTER TABLE \`${t}\` AUTO_INCREMENT = 1`));
      }
    } finally {
      await tx.execute(sql`SET FOREIGN_KEY_CHECKS = 1`);
    }
  });
}

export async function createUser(
  db: Db,
  overrides: Partial<typeof users.$inferInsert> = {},
): Promise<typeof users.$inferSelect> {
  const [res] = await db
    .insert(users)
    .values({ status: 'active', publicId: generatePublicId(), ...overrides })
    .$returningId();
  const [row] = await db
    .select()
    .from(users)
    .where(sql`${users.id} = ${res!.id}`);
  return row!;
}

/** БД, у якій `times` перших транзакцій падає з `err`. */
export function failingDb(db: Db, err: unknown, times: number): Db {
  let left = times;
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'transaction' && left > 0) {
        return () => {
          left--;
          return Promise.reject(err);
        };
      }
      const v = Reflect.get(target, prop) as unknown;
      return typeof v === 'function' ? (v as (...a: never[]) => unknown).bind(target) : v;
    },
  });
}
export const DEADLOCK = Object.assign(new Error('Deadlock found'), {
  code: 'ER_LOCK_DEADLOCK',
  errno: 1213,
});
