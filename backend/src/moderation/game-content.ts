import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  gameContentRemoveSchema,
  gameContentRestoreSchema,
  type GameContentDto,
  type GameContentPart,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { games, gameTakedowns, users } from '../db/schema/index.js';
import { emitGameChanged } from '../realtime/game-rooms.js';
import { AppError } from '../http/errors.js';
import {
  createNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { syncChannelPost } from '../telegram-channel/channel.service.js';
import { writeLog } from './log.js';
import { assertCan, ROLE_RANK } from './permissions.js';
import { actorRole } from './sanctions.service.js';

const column = { cover: 'coverUrl', description: 'description' } as const;

/** Що є в кожній грі зараз і що прибрано. */
export async function gameContents(
  db: Db | Tx,
  gameIds: number[],
): Promise<Map<number, GameContentDto>> {
  const out = new Map<number, GameContentDto>();
  if (gameIds.length === 0) return out;
  const rows = await db
    .select({ id: games.id, coverUrl: games.coverUrl, description: games.description })
    .from(games)
    .where(inArray(games.id, gameIds));
  for (const g of rows) {
    const present: GameContentPart[] = [];
    if (g.coverUrl !== null) present.push('cover');
    if (g.description !== '') present.push('description');
    out.set(g.id, { present, removed: [] });
  }
  const gone = await db
    .select({ gameId: gameTakedowns.gameId, part: gameTakedowns.part })
    .from(gameTakedowns)
    .where(and(inArray(gameTakedowns.gameId, gameIds), isNull(gameTakedowns.restoredAt)));
  for (const t of gone) {
    const c = out.get(t.gameId);
    if (c && !c.removed.includes(t.part)) c.removed.push(t.part);
  }
  return out;
}

/** Прибране персоналом повернути самому не можна: те саме значення — 422 `CONTENT_REMOVED`. */
export async function assertNotTakenDown(
  tx: Tx,
  gameId: number,
  next: { coverUrl: string | null; description: string },
): Promise<void> {
  const rows = await tx
    .select({ part: gameTakedowns.part, value: gameTakedowns.value })
    .from(gameTakedowns)
    .where(and(eq(gameTakedowns.gameId, gameId), isNull(gameTakedowns.restoredAt)));
  for (const t of rows) {
    if (next[column[t.part]] === t.value) {
      throw new AppError(422, 'CONTENT_REMOVED', { part: t.part });
    }
  }
}

interface Change {
  row: NotificationRow | null;
  content: GameContentDto;
}

/** Рядок гри під X; право — на майстра (роль нижча, ніж у того, хто діє). */
async function lockGame(tx: Tx, actorId: number, gameId: number) {
  const role = await actorRole(tx, actorId);
  assertCan(role, 'complaints.review');
  const [g] = await tx.select().from(games).where(eq(games.id, gameId)).for('update');
  if (!g || g.publishedAt === null) throw new AppError(404, 'NOT_FOUND');
  const [gm] = await tx.select({ role: users.role }).from(users).where(eq(users.id, g.gmUserId));
  if (g.gmUserId === actorId || ROLE_RANK[gm!.role] >= ROLE_RANK[role]) {
    throw new AppError(403, 'MODERATION_FORBIDDEN');
  }
  return g;
}

async function finish(deps: AppDeps, gameId: number, done: Change): Promise<GameContentDto> {
  if (done.row) emitNotificationsNew(deps, [done.row]);
  emitGameChanged(deps, gameId, 'details', 'watchers');
  await syncChannelPost(deps, gameId);
  return done.content;
}

/** `POST /api/admin/games/:id/content/remove`: прибирає обкладинку чи опис, майстру — причина. */
export async function removeGameContent(
  deps: AppDeps,
  actorId: number,
  gameId: number,
  body: unknown,
): Promise<GameContentDto> {
  const { part, reason } = gameContentRemoveSchema.parse(body);
  const done = await deps.db.transaction(async (tx): Promise<Change> => {
    const g = await lockGame(tx, actorId, gameId);
    const value = part === 'cover' ? g.coverUrl : g.description || null;
    if (value === null) throw new AppError(409, 'COMPLAINT_RESOLVED');
    await tx.insert(gameTakedowns).values({ gameId, part, value, reason, removedBy: actorId });
    await tx
      .update(games)
      .set(part === 'cover' ? { coverUrl: null } : { description: '' })
      .where(eq(games.id, gameId));
    await writeLog(tx, {
      actorId,
      action: 'game_content_remove',
      targetType: 'game',
      targetId: gameId,
      reason,
      meta: { part },
    });
    const row = await createNotification(deps, tx, {
      userId: g.gmUserId,
      type: 'game.content_removed',
      category: 'moderation',
      params: { gameId, gameTitle: g.title, part, reason },
      entityType: 'game',
      entityId: gameId,
    });
    return { row, content: (await gameContents(tx, [gameId])).get(gameId)! };
  });
  return finish(deps, gameId, done);
}

/** `POST /api/admin/games/:id/content/restore`: повертає прибране; нове значення майстра не чіпає. */
export async function restoreGameContent(
  deps: AppDeps,
  actorId: number,
  gameId: number,
  body: unknown,
): Promise<GameContentDto> {
  const { part } = gameContentRestoreSchema.parse(body);
  const done = await deps.db.transaction(async (tx): Promise<Change> => {
    const g = await lockGame(tx, actorId, gameId);
    const rows = await tx
      .select()
      .from(gameTakedowns)
      .where(
        and(
          eq(gameTakedowns.gameId, gameId),
          eq(gameTakedowns.part, part),
          isNull(gameTakedowns.restoredAt),
        ),
      )
      .for('update');
    const last = rows.at(-1);
    if (!last) throw new AppError(409, 'COMPLAINT_RESOLVED');
    await tx
      .update(gameTakedowns)
      .set({ restoredAt: new Date(), restoredBy: actorId })
      .where(
        inArray(
          gameTakedowns.id,
          rows.map((r) => r.id),
        ),
      );
    if (part === 'cover' && g.coverUrl === null) {
      await tx.update(games).set({ coverUrl: last.value }).where(eq(games.id, gameId));
    }
    if (part === 'description' && g.description === '') {
      await tx.update(games).set({ description: last.value }).where(eq(games.id, gameId));
    }
    await writeLog(tx, {
      actorId,
      action: 'game_content_restore',
      targetType: 'game',
      targetId: gameId,
      meta: { part },
    });
    const row = await createNotification(deps, tx, {
      userId: g.gmUserId,
      type: 'game.content_restored',
      category: 'moderation',
      params: { gameId, gameTitle: g.title, part },
      entityType: 'game',
      entityId: gameId,
    });
    return { row, content: (await gameContents(tx, [gameId])).get(gameId)! };
  });
  return finish(deps, gameId, done);
}
