import { createHash } from 'node:crypto';
import { and, asc, eq, isNull, lte, notInArray, sql } from 'drizzle-orm';
import {
  GAME_TERM_FIELDS,
  meetsAgeRating,
  type GameInput,
  type GameStatus,
  type GameTermField,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import { isTransientDbError } from '../db/errors.js';
import { gameMembers, games, gameTermChanges, users } from '../db/schema/index.js';
import {
  createNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { logger } from '../lib/logger.js';
import { catalogRefsOf, toInput } from './games.service.js';
import { viewerAge } from './games.visibility.js';

export const TERM_CHANGES_JOB = 'games.term_changes';
export const TERM_CHANGES_EVERY_MS = 60_000;
/** Тиша після останньої правки, що завершує накопичення. */
export const TERM_CHANGES_QUIET_MS = 10 * 60_000;
/** Не довше стількох хвилин від першої правки. */
export const TERM_CHANGES_MAX_MINUTES = 30;
/** Не більше стількох ігор за прогін (решта — за хвилину). */
export const TERM_CHANGES_PER_RUN = 200;
const BATCH = 50;

const NOTIFIED_STATUSES: GameStatus[] = ['recruiting', 'started', 'paused'];

type Terms = Record<GameTermField, string>;

/** Порядок переліку умов не змінює. */
const sorted = (list: readonly unknown[]) => list.map((x) => JSON.stringify(x)).sort();

/** Відбиток кожної умови: для порівняння «було — стало» самі значення не потрібні. */
function termsOf(g: GameInput): Terms {
  const values: Record<GameTermField, unknown> = {
    price: g.priceUah,
    city: g.city,
    address: g.address,
    platform: g.platform,
    channels: sorted(g.channelLinks.map((c) => [c.label, c.url])),
    warnings: [sorted(g.contentWarningIds), sorted(g.customWarnings)],
    ageRating: g.ageRating,
    limits: [g.lines, g.veils].map((l) => [sorted(l.warningIds), sorted(l.custom)]),
    safetyTools: sorted(g.safetyTools),
  };
  return Object.fromEntries(
    GAME_TERM_FIELDS.map((f) => [
      f,
      createHash('sha256').update(JSON.stringify(values[f])).digest('hex'),
    ]),
  ) as Terms;
}

const diff = (a: Terms, b: Terms): GameTermField[] => GAME_TERM_FIELDS.filter((f) => a[f] !== b[f]);

/**
 * Запам'ятовує правку умов (у транзакції правки, рядок гри під X): перша зберігає відбитки
 * попередніх значень, наступні лише відсувають видачу.
 */
export async function recordTermChanges(
  tx: Tx,
  gameId: number,
  current: GameInput,
  next: GameInput,
  now: Date,
): Promise<void> {
  const baseline = termsOf(current);
  const changed = diff(baseline, termsOf(next));
  if (changed.length === 0) return;
  const fieldChangedAt = Object.fromEntries(changed.map((f) => [f, now.toISOString()]));
  const dueAt = new Date(now.getTime() + TERM_CHANGES_QUIET_MS);
  await tx
    .insert(gameTermChanges)
    .values({ gameId, baseline, fieldChangedAt, firstChangedAt: now, dueAt })
    .onDuplicateKeyUpdate({
      set: {
        fieldChangedAt: sql`JSON_MERGE_PATCH(${gameTermChanges.fieldChangedAt}, CAST(${JSON.stringify(fieldChangedAt)} AS JSON))`,
        dueAt: sql`LEAST(${sql.param(dueAt, gameTermChanges.dueAt)}, DATE_ADD(${gameTermChanges.firstChangedAt}, INTERVAL ${TERM_CHANGES_MAX_MINUTES} MINUTE))`,
      },
    });
}

/**
 * Видає накопичені зміни умов (`game.terms_changed`): гра, що триває, і досі інші умови, ніж до
 * першої правки → кожному активному учаснику (майстер — автор правок, собі не шле; видаленим і
 * забаненим — ні) перелік полів, змінених після його вступу. Значень у сповіщенні немає; учасник,
 * що не проходить вікової позначки, бачить лише саму позначку, тож і дізнається лише про неї. Рядок
 * видаляється в транзакції зі сповіщеннями під S рядка гри (правка бере X): повтор чи паралельний
 * прогін не дублює, а пізніша правка починає нове накопичення.
 */
export async function runTermChangeNotices(
  deps: Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>,
  now: Date,
  maxPerRun = TERM_CHANGES_PER_RUN,
): Promise<NotificationRow[]> {
  const { db } = deps;
  const created: NotificationRow[] = [];
  const skipped: number[] = [];
  let failure: unknown;
  let handled = 0;
  while (handled < maxPerRun) {
    const rows = await db
      .select({ gameId: gameTermChanges.gameId })
      .from(gameTermChanges)
      .where(
        and(
          lte(gameTermChanges.dueAt, now),
          skipped.length ? notInArray(gameTermChanges.gameId, skipped) : undefined,
        ),
      )
      .orderBy(asc(gameTermChanges.dueAt))
      .limit(Math.min(BATCH, maxPerRun - handled));
    for (const { gameId } of rows) {
      handled++;
      try {
        created.push(...(await db.transaction((tx) => notifyGame(deps, tx, gameId, now))));
      } catch (err) {
        logger.error({ err }, `term changes: game ${gameId} failed`);
        skipped.push(gameId);
        if (isTransientDbError(err)) failure ??= err;
        // Постійна помилка: рядок не має займати голову черги.
        else
          await db
            .delete(gameTermChanges)
            .where(eq(gameTermChanges.gameId, gameId))
            .catch((e: unknown) => logger.error({ err: e }, `term changes: drop ${gameId} failed`));
      }
    }
    if (rows.length < BATCH) break;
  }
  emitNotificationsNew(deps, created);
  if (failure) throw failure;
  return created;
}

async function notifyGame(
  deps: Pick<AppDeps, 'env'>,
  tx: Tx,
  gameId: number,
  now: Date,
): Promise<NotificationRow[]> {
  const [game] = await tx.select().from(games).where(eq(games.id, gameId)).for('share');
  if (!game) return [];
  const [pending] = await tx
    .select()
    .from(gameTermChanges)
    .where(and(eq(gameTermChanges.gameId, gameId), lte(gameTermChanges.dueAt, now)))
    .for('update');
  if (!pending) return [];
  await tx.delete(gameTermChanges).where(eq(gameTermChanges.gameId, gameId));
  if (!NOTIFIED_STATUSES.includes(game.status)) return [];
  const changed = diff(pending.baseline, termsOf(toInput(game, await catalogRefsOf(tx, gameId))));
  if (changed.length === 0) return [];
  const members = await tx
    .select({
      userId: gameMembers.userId,
      joinedAt: gameMembers.joinedAt,
      birthDate: users.birthDate,
      timezone: users.timezone,
    })
    .from(gameMembers)
    .innerJoin(users, eq(users.id, gameMembers.userId))
    .where(
      and(
        eq(gameMembers.gameId, gameId),
        isNull(gameMembers.leftAt),
        eq(users.status, 'active'),
        eq(users.isBanned, false),
      ),
    )
    .orderBy(asc(gameMembers.userId));
  const created: NotificationRow[] = [];
  for (const m of members) {
    const seesAll = meetsAgeRating(viewerAge(m, now), game.ageRating);
    const changedFields = changed.filter((f) => {
      const at = pending.fieldChangedAt[f];
      return (seesAll || f === 'ageRating') && at !== undefined && new Date(at) > m.joinedAt;
    });
    if (changedFields.length === 0) continue;
    const n = await createNotification(deps, tx, {
      userId: m.userId,
      type: 'game.terms_changed',
      category: 'games',
      params: { gameId, gameTitle: game.title, changedFields },
      entityType: 'game',
      entityId: gameId,
    });
    if (n) created.push(n);
  }
  return created;
}
