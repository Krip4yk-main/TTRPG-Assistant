import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { and, desc, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import {
  GAME_ROLL_KEEP_DAYS,
  GAME_ROLLS_SHOWN,
  diceRollSchema,
  gameRollsQuerySchema,
  parseDice,
  rollDice,
  rollOutcome,
  type GameRollDto,
  type GameRollsDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { gameMembers, gameRolls, gameSystems, games, users } from '../db/schema/index.js';
import { gameId as numericId } from '../games/games.routes.js';
import { isHiddenFromNonGm } from '../games/games.visibility.js';
import { AppError } from '../http/errors.js';
import { emitGameChanged } from '../realtime/game-rooms.js';
import { assertLiveUser } from '../users/live-account.js';
import { recordDiceFacts } from './dice-facts.js';

const DAY_MS = 86_400_000;

type Deps = Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>;

/**
 * Кубики бачать і кидають лише майстер і активні учасники: невідома чи прихована від
 * не-майстра гра → 404, сторонній → 403 `NOT_A_MEMBER`.
 */
async function assertMember(deps: Deps, userId: number, gameId: number) {
  const [game] = await deps.db.select().from(games).where(eq(games.id, gameId));
  if (!game) throw new AppError(404, 'NOT_FOUND');
  if (game.gmUserId === userId) return game;
  if (isHiddenFromNonGm(game)) throw new AppError(404, 'NOT_FOUND');
  const [m] = await deps.db
    .select({ id: gameMembers.id })
    .from(gameMembers)
    .where(
      and(
        eq(gameMembers.gameId, gameId),
        eq(gameMembers.userId, userId),
        isNull(gameMembers.leftAt),
      ),
    );
  if (!m) throw new AppError(403, 'NOT_A_MEMBER');
  return game;
}

/**
 * Кидки гри сторінками, нові першими; `before` — лише старіші за цей id (довантаження).
 * Приховані бачать лише майстер і автор кидка.
 */
export async function listGameRolls(
  deps: Deps,
  userId: number,
  gameId: number,
  before?: number,
): Promise<GameRollsDto> {
  const game = await assertMember(deps, userId, gameId);
  const rows = await deps.db
    .select()
    .from(gameRolls)
    .where(
      and(
        eq(gameRolls.gameId, gameId),
        before === undefined ? undefined : lt(gameRolls.id, before),
        game.gmUserId === userId
          ? undefined
          : or(eq(gameRolls.hidden, false), eq(gameRolls.userId, userId)),
      ),
    )
    .orderBy(desc(gameRolls.id))
    // На один більше — щоб знати, чи є наступна сторінка, без окремого підрахунку.
    .limit(GAME_ROLLS_SHOWN + 1);
  const hasMore = rows.length > GAME_ROLLS_SHOWN;
  if (hasMore) rows.pop();
  const ids = [...new Set(rows.map((r) => r.userId))];
  const people = ids.length
    ? await deps.db
        .select({
          id: users.id,
          publicId: users.publicId,
          nickname: users.nickname,
          avatarUrl: users.avatarUrl,
          status: users.status,
        })
        .from(users)
        .where(inArray(users.id, ids))
    : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  return {
    hasMore,
    items: rows.map((r): GameRollDto => {
      const p = byId.get(r.userId);
      return {
        id: r.id,
        roller:
          p && p.status !== 'deleted'
            ? { publicId: p.publicId, nickname: p.nickname, avatarUrl: p.avatarUrl }
            : null,
        mine: r.userId === userId,
        expression: r.expression,
        parts: r.parts,
        total: r.total,
        hidden: r.hidden,
        outcome: r.outcome ?? null,
        createdAt: r.createdAt.toISOString(),
      };
    }),
  };
}

/**
 * Кидок: вираз розбирає `parseDice`, числа дає `crypto.randomInt` (криптографічний генератор
 * ОС, рівномірно, без сторонніх сервісів). Крит/провал — за правилами системи гри (План 55).
 * Пінг `rolls` — учасникам; для прихованого — лише майстру й автору. Далі — лічильники ачівок.
 */
export async function createGameRoll(
  deps: Deps,
  userId: number,
  gameId: number,
  body: unknown,
): Promise<GameRollDto> {
  const { expression, hidden = false } = diceRollSchema.parse(body);
  const parsed = parseDice(expression);
  if (!parsed.ok) throw new AppError(400, 'DICE_INVALID', { reason: parsed.error });
  const game = await assertMember(deps, userId, gameId);
  const { parts, total } = rollDice(parsed.terms, (max) => randomInt(1, max + 1));
  const [system] =
    game.systemId !== null
      ? await deps.db
          .select({ rules: gameSystems.diceRules })
          .from(gameSystems)
          .where(eq(gameSystems.id, game.systemId))
      : [];
  const outcome = rollOutcome(parts, system?.rules ?? null);
  const { id, createdAt } = await deps.db.transaction(async (tx) => {
    await assertLiveUser(tx, userId);
    const createdAt = new Date();
    const [res] = await tx
      .insert(gameRolls)
      .values({ gameId, userId, expression: parsed.text, parts, total, hidden, outcome, createdAt })
      .$returningId();
    return { id: res!.id, createdAt };
  });
  emitGameChanged(deps, gameId, 'rolls', hidden ? { userIds: [game.gmUserId, userId] } : 'members');
  await recordDiceFacts(deps, { rollId: id, userId, game, parts, total, outcome, at: createdAt });
  const [me] = await deps.db
    .select({ publicId: users.publicId, nickname: users.nickname, avatarUrl: users.avatarUrl })
    .from(users)
    .where(eq(users.id, userId));
  return {
    id,
    roller: me ?? null,
    mine: true,
    expression: parsed.text,
    parts,
    total,
    hidden,
    outcome,
    createdAt: createdAt.toISOString(),
  };
}

/** Щоденна задача: кидки старші за `GAME_ROLL_KEEP_DAYS`. */
export async function purgeGameRolls(deps: Pick<AppDeps, 'db'>, now = new Date()): Promise<number> {
  const [res] = await deps.db
    .delete(gameRolls)
    .where(lt(gameRolls.createdAt, new Date(now.getTime() - GAME_ROLL_KEEP_DAYS * DAY_MS)));
  return res.affectedRows;
}

/** Монтується на `/api/games/:id/rolls`. */
export function gameRollsRouter(deps: AppDeps): Router {
  const router = Router({ mergeParams: true });
  const auth = requireAuth(deps);
  const idOf = (req: { params: unknown }) => numericId((req.params as { id?: string }).id);
  router.get('/', auth, requireActive, async (req, res) => {
    const { before } = gameRollsQuerySchema.parse({ before: req.query.before });
    res.json(await listGameRolls(deps, req.user!.userId, idOf(req), before));
  });
  router.post('/', auth, requireActive, async (req, res) => {
    res.status(201).json(await createGameRoll(deps, req.user!.userId, idOf(req), req.body));
  });
  return router;
}
