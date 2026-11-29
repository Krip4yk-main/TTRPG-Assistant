import { createHash } from 'node:crypto';
import { and, asc, eq, isNull, lte, notInArray } from 'drizzle-orm';
import {
  GAME_TERM_FIELDS,
  meetsAgeRating,
  type GameInput,
  type GameStatus,
  type GameTermField,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { TermHistory } from '../db/schema/games.js';
import { isTransientDbError } from '../db/errors.js';
import {
  gameApplications,
  gameMembers,
  games,
  gameTermChanges,
  users,
} from '../db/schema/index.js';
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

/**
 * Відбиток кожної умови: для порівняння «було — стало» значення не потрібні. Це не таємниця (коротку
 * адресу за відбитком можна вгадати): рядок живе щонайдовше до найближчого прогону джоба.
 */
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

/** Не більше стількох записів історії на поле (кожен — лише після чергового вступу чи заявки). */
export const TERM_HISTORY_MAX = 30;
/** `game_applications.created_at` — до секунди (відкидається дріб). */
const SINCE_PRECISION_MS = 1000;

/** Умови, яких на публічній сторінці гри немає (`GAME_PRIVATE_FIELDS`). */
const PRIVATE_TERMS: readonly GameTermField[] = ['address', 'channels'];

/** Кому й про правки від якого моменту. */
interface Recipient {
  userId: number;
  birthDate: string | null;
  timezone: string;
  /** Заявка (чи вступ, якщо заявки немає): правки після неї. */
  since: Date;
  /** Від коли видно приватні умови — вступ; `null` — не видно (заявка на розгляді). */
  privateSince: Date | null;
}

/**
 * Активні незабанені учасники й автори заявок на розгляді (за зростанням id). Учасник знав умови
 * від подання заявки, приватні — від вступу.
 */
async function recipientsOf(tx: Tx, gameId: number): Promise<Recipient[]> {
  const live = and(eq(users.status, 'active'), eq(users.isBanned, false));
  const person = { userId: users.id, birthDate: users.birthDate, timezone: users.timezone };
  const members = await tx
    .select({
      ...person,
      joinedAt: gameMembers.joinedAt,
      appliedAt: gameApplications.createdAt,
    })
    .from(gameMembers)
    .innerJoin(users, eq(users.id, gameMembers.userId))
    .leftJoin(gameApplications, eq(gameApplications.id, gameMembers.applicationId))
    .where(and(eq(gameMembers.gameId, gameId), isNull(gameMembers.leftAt), live));
  const applicants = await tx
    .select({ ...person, since: gameApplications.createdAt })
    .from(gameApplications)
    .innerJoin(users, eq(users.id, gameApplications.userId))
    .where(and(eq(gameApplications.gameId, gameId), eq(gameApplications.status, 'pending'), live));
  const all = new Map<number, Recipient>();
  for (const a of applicants) all.set(a.userId, { ...a, privateSince: null });
  for (const { joinedAt, appliedAt, ...m } of members) {
    const since = appliedAt && appliedAt < joinedAt ? appliedAt : joinedAt;
    all.set(m.userId, { ...m, since, privateSince: joinedAt });
  }
  return [...all.values()].sort((a, b) => a.userId - b.userId);
}

/**
 * Запам'ятовує правку умов (у транзакції правки, рядок гри під X): до історії кожного зміненого
 * поля дописується відбиток попереднього значення, видача відсувається. Запис, після якого ніхто
 * ще не вступив і не подався, охоплює й цю правку — новий не потрібен.
 */
export async function recordTermChanges(
  tx: Tx,
  gameId: number,
  current: GameInput,
  next: GameInput,
  now: Date,
): Promise<void> {
  const before = termsOf(current);
  const after = termsOf(next);
  const changed = GAME_TERM_FIELDS.filter((f) => before[f] !== after[f]);
  if (changed.length === 0) return;
  const [pending] = await tx
    .select()
    .from(gameTermChanges)
    .where(eq(gameTermChanges.gameId, gameId));
  const quietAt = now.getTime() + TERM_CHANGES_QUIET_MS;
  if (!pending) {
    const history: TermHistory = {};
    for (const f of changed) history[f] = [{ at: now.toISOString(), before: before[f] }];
    await tx
      .insert(gameTermChanges)
      .values({ gameId, history, firstChangedAt: now, dueAt: new Date(quietAt) });
    return;
  }
  const newest = Math.max(
    0,
    ...(await recipientsOf(tx, gameId)).map((r) =>
      Math.max(r.since.getTime(), r.privateSince?.getTime() ?? 0),
    ),
  );
  const history: TermHistory = { ...pending.history };
  for (const f of changed) {
    const list = history[f] ?? [];
    const last = list.at(-1);
    if (last && newest + SINCE_PRECISION_MS < Date.parse(last.at)) continue;
    if (list.length >= TERM_HISTORY_MAX) continue;
    history[f] = [...list, { at: now.toISOString(), before: before[f] }];
  }
  const maxAt = pending.firstChangedAt.getTime() + TERM_CHANGES_MAX_MINUTES * 60_000;
  await tx
    .update(gameTermChanges)
    .set({ history, dueAt: new Date(Math.min(quietAt, maxAt)) })
    .where(eq(gameTermChanges.gameId, gameId));
}

/** Чи поле тепер не таке, яким було для того, хто знає його від `since`. */
function changedFor(
  entries: TermHistory[GameTermField],
  current: string,
  since: Date | null,
): boolean {
  const first = since && entries?.find((e) => new Date(e.at) > since);
  return !!first && first.before !== current;
}

/**
 * Видає накопичені зміни умов (`game.terms_changed`): гра, що триває, → кожному учаснику й автору
 * заявки на розгляді (`recipientsOf`; майстер — автор правок, собі не шле) перелік полів, що тепер
 * інші, ніж були до першої правки після його заявки (приватні — після вступу; заявнику їх не
 * називаємо). Значень у сповіщенні немає; хто не проходить вікової позначки, бачить лише саму
 * позначку, тож і дізнається лише про неї. Рядок видаляється в транзакції зі сповіщеннями під S
 * рядка гри (правка бере X): повтор чи паралельний прогін не дублює, а пізніша правка починає нове
 * накопичення.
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
  const current = termsOf(toInput(game, await catalogRefsOf(tx, gameId)));
  const created: NotificationRow[] = [];
  for (const r of await recipientsOf(tx, gameId)) {
    if (r.userId === game.gmUserId) continue;
    const seesAll = meetsAgeRating(viewerAge(r, now), game.ageRating);
    const changedFields = GAME_TERM_FIELDS.filter(
      (f) =>
        (seesAll || f === 'ageRating') &&
        changedFor(
          pending.history[f],
          current[f],
          PRIVATE_TERMS.includes(f) ? r.privateSince : r.since,
        ),
    );
    if (changedFields.length === 0) continue;
    const n = await createNotification(deps, tx, {
      userId: r.userId,
      type: 'game.terms_changed',
      category: 'games',
      params: {
        gameId,
        gameTitle: game.title,
        changedFields,
        ...(r.privateSince ? {} : { applicant: true }),
      },
      entityType: 'game',
      entityId: gameId,
    });
    if (n) created.push(n);
  }
  return created;
}
