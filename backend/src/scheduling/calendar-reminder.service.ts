import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lte,
  ne,
  notExists,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { AnyMySqlColumn } from 'drizzle-orm/mysql-core';
import { CALENDAR_REMINDER_DELAY_MS, SERIES_KINDS } from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { isTransientDbError } from '../db/errors.js';
import {
  availabilityBusySlots,
  availabilitySlots,
  calendarImports,
  calendarReminders,
  gameMembers,
  games,
  users,
} from '../db/schema/index.js';
import {
  createOptionalNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { logger } from '../lib/logger.js';

export const CALENDAR_REMINDERS_JOB = 'schedule.calendar_reminders';
/** Кожні 10 хв: «через 24 год після вступу» — з точністю до 10 хв. */
export const CALENDAR_REMINDERS_EVERY_MS = 600_000;
/**
 * Не більше стількох користувачів за прогін (≈150/год). Перший запуск після деплою має чергу
 * з усіх давніх учасників — розтягуємо її на години, щоб не завалити сервер і доставку в
 * Telegram сплеском; черга йде від найраніше вступивших.
 */
export const CALENDAR_REMINDERS_PER_RUN = 25;
const BATCH = 100;
const MAX_BATCHES_PER_RUN = 10;

type DbLike = Db | Tx;

/**
 * **Точка розширення** «у користувача немає даних календаря» — умова для `userId` (колонки
 * зовнішнього запиту): немає ні вільних, ні зайнятих інтервалів тижня — і вибірка кандидатів, і
 * перевірка в момент надсилання. Підключений імпорт iCal нагадування **не** скасовує: імпорт
 * знає лише зайнятість, а не звичні години гри (у підборі такий учасник ніколи не «може»), тож
 * йому йде варіант тексту «додайте звичні години» (`params.hasImport`). Зайняті дати календарем не вважаються (як і в
 * підборі: без слотів учасник для майстра «невідомо»).
 */
export function noCalendarData(db: DbLike, userId: AnyMySqlColumn): SQL[] {
  return [
    notExists(
      db
        .select({ x: sql`1` })
        .from(availabilitySlots)
        .where(eq(availabilitySlots.userId, userId)),
    ),
    notExists(
      db
        .select({ x: sql`1` })
        .from(availabilityBusySlots)
        .where(eq(availabilityBusySlots.userId, userId)),
    ),
  ];
}

/**
 * Нагадування заповнити календар (`calendar.empty`, категорія `schedule` — вимикається на сайті
 * й у Telegram): активному користувачу, що щонайменше 24 год є активним учасником кампейну
 * (набирає, йде чи на паузі), але не має даних календаря (`noCalendarData`). Для наявних
 * учасників (вступили давно) — на першому ж запуску. Рівно один раз назавжди: рядок
 * `calendar_reminders` вставляється в транзакції зі сповіщенням (`INSERT IGNORE` по PK), тож
 * повтор, перезапуск чи паралельний прогін не дублюють; вимкнена категорія — позначка є, а
 * сповіщення немає (і не буде). Колишні учасники, забанені й неактивні акаунти, майстри своїх
 * ігор — не кандидати. Повертає id користувачів, яким створено сповіщення.
 */
export async function runCalendarReminders(
  deps: Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>,
  now: Date,
  maxPerRun = CALENDAR_REMINDERS_PER_RUN,
): Promise<number[]> {
  const { db } = deps;
  let handled = 0;
  const cutoff = new Date(now.getTime() - CALENDAR_REMINDER_DELAY_MS);
  const sent: number[] = [];
  const created: NotificationRow[] = [];
  let failure: unknown;
  // Тимчасово невдалі в цьому прогоні — не вибирати їх знову (наступні пачки не голодують).
  const skipped = new Set<number>();
  for (let i = 0; i < MAX_BATCHES_PER_RUN; i++) {
    const rows = await db
      .select({
        userId: gameMembers.userId,
        gameId: games.id,
        gameTitle: games.title,
      })
      .from(gameMembers)
      .innerJoin(games, eq(games.id, gameMembers.gameId))
      .innerJoin(users, eq(users.id, gameMembers.userId))
      .where(
        and(
          isNull(gameMembers.leftAt),
          lte(gameMembers.joinedAt, cutoff),
          inArray(games.kind, [...SERIES_KINDS]),
          inArray(games.status, ['recruiting', 'started', 'paused']),
          ne(games.gmUserId, gameMembers.userId),
          eq(users.status, 'active'),
          eq(users.isBanned, false),
          notExists(
            db
              .select({ x: sql`1` })
              .from(calendarReminders)
              .where(eq(calendarReminders.userId, gameMembers.userId)),
          ),
          ...noCalendarData(db, gameMembers.userId),
          skipped.size ? notInArray(gameMembers.userId, [...skipped]) : undefined,
        ),
      )
      .orderBy(asc(gameMembers.joinedAt), asc(gameMembers.id))
      .limit(BATCH);
    // Кампейн для тексту — той, у який вступили найраніше.
    const firstGame = new Map<number, { gameId: number; gameTitle: string }>();
    for (const r of rows) if (!firstGame.has(r.userId)) firstGame.set(r.userId, r);
    let progressed = 0;
    for (const [userId, g] of firstGame) {
      if (handled >= maxPerRun) break;
      try {
        const n = await db.transaction(async (tx) => {
          // Даних календаря могло з'явитись між вибіркою й транзакцією.
          const [still] = await tx
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.id, userId), ...noCalendarData(tx, users.id)));
          if (!still) return undefined;
          const [ins] = await tx
            .insert(calendarReminders)
            .ignore()
            .values({ userId, gameId: g.gameId, sentAt: now });
          if (ins.affectedRows === 0) return undefined;
          const [imp] = await tx
            .select({ userId: calendarImports.userId })
            .from(calendarImports)
            .where(eq(calendarImports.userId, userId));
          return createOptionalNotification(deps, tx, {
            userId,
            type: 'calendar.empty',
            category: 'schedule',
            params: {
              gameId: g.gameId,
              gameTitle: g.gameTitle,
              ...(imp ? { hasImport: true } : {}),
            },
            entityType: 'game',
            entityId: g.gameId,
          });
        });
        if (n === undefined) continue;
        progressed++;
        handled++;
        if (n) {
          created.push(n);
          sent.push(userId);
        }
      } catch (err) {
        logger.error({ err }, `calendar reminder: user ${userId} failed`);
        skipped.add(userId);
        progressed++;
        handled++;
        if (isTransientDbError(err)) {
          failure ??= err;
        } else {
          // Постійна помилка (повтор не допоможе): позначаємо без сповіщення, щоб цей
          // користувач не займав голову черги в кожному прогоні.
          await db
            .insert(calendarReminders)
            .ignore()
            .values({ userId, gameId: g.gameId, sentAt: now })
            .catch((e: unknown) =>
              logger.error({ err: e }, `calendar reminder: mark ${userId} failed`),
            );
        }
      }
    }
    if (rows.length < BATCH || progressed === 0 || handled >= maxPerRun) break;
  }
  emitNotificationsNew(deps, created);
  if (failure) throw failure;
  return sent;
}
