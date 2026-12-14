import { Router } from 'express';
import { and, count, eq, isNull } from 'drizzle-orm';
import {
  resolveTheme,
  type ReplaceAnswer,
  telegramActionSchema,
  type TelegramActionResult,
  type ThemeId,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { approveApplication, rejectApplication } from '../applications/applications.service.js';
import { authIdentities, gameApplications, gameMembers, games, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import { pollIdOfOption, vote } from '../scheduling/polls.service.js';
import { answerReplacement } from '../replacements/replacements.service.js';
import { markNotHeld } from '../sessions/not-held.service.js';
import { setRsvp } from '../sessions/rsvp.js';

type Decision = 'approved' | 'rejected';

/**
 * Користувач (і його дизайн — голос відповіді бота) за Telegram-ідентичністю: невідомий id → 404 `NOT_FOUND`
 * (`details.reason = 'NOT_LINKED'`), заблокований → 403 `ACCOUNT_BANNED`, неактивний → 403
 * `PROFILE_INCOMPLETE` (як `requireActive` у вебі).
 */
async function actorOf(
  deps: AppDeps,
  telegramId: string | number,
): Promise<{ userId: number; theme: ThemeId }> {
  const [u] = await deps.db
    .select({
      id: users.id,
      status: users.status,
      isBanned: users.isBanned,
      uiTheme: users.uiTheme,
      role: users.role,
    })
    .from(authIdentities)
    .innerJoin(users, eq(users.id, authIdentities.userId))
    .where(
      and(eq(authIdentities.provider, 'telegram'), eq(authIdentities.subject, String(telegramId))),
    );
  if (!u || u.status === 'deleted') throw new AppError(404, 'NOT_FOUND', { reason: 'NOT_LINKED' });
  if (u.isBanned) throw new AppError(403, 'ACCOUNT_BANNED');
  if (u.status !== 'active') throw new AppError(403, 'PROFILE_INCOMPLETE');
  return { userId: u.id, theme: resolveTheme(u.uiTheme, u.role) };
}

/**
 * Рішення по заявці тими самими функціями, що й у вебі (права майстра перевіряє сервіс:
 * чужа заявка → 403, неіснуюча → 404). Повторне натискання (заявка вже затверджена чи
 * відхилена — зокрема з сайту) не є помилкою: повертається поточний стан. Відкликана чи
 * скасована заявка — 409 `APPLICATION_CLOSED`.
 */
async function decide(
  deps: AppDeps,
  userId: number,
  id: number,
  action: 'approve' | 'reject',
): Promise<Decision> {
  try {
    if (action === 'approve') await approveApplication(deps, userId, id);
    else await rejectApplication(deps, userId, id);
    return action === 'approve' ? 'approved' : 'rejected';
  } catch (err) {
    if (!(err instanceof AppError) || err.code !== 'APPLICATION_CLOSED') throw err;
    // До 409 сервіс уже перевірив, що це заявка гри цього майстра.
    const [row] = await deps.db
      .select({ status: gameApplications.status })
      .from(gameApplications)
      .where(eq(gameApplications.id, id));
    if (row?.status === 'approved' || row?.status === 'rejected') return row.status;
    throw err;
  }
}

/**
 * Склад гри цієї заявки понад максимум — для відповіді бота (сайт питає наперед, бот затверджує
 * одним натиском). Саму межу сервіс свідомо не перевіряє; у межах максимуму — `undefined`. Рішення
 * вже закомічено, тож збій підрахунку його не ламає: журнал і відповідь без лічильника.
 */
async function overMaxOf(deps: AppDeps, id: number): Promise<TelegramActionResult['overMax']> {
  try {
    const [row] = await deps.db
      .select({ max: games.maxPlayers, count: count(gameMembers.id) })
      .from(gameApplications)
      .innerJoin(games, eq(games.id, gameApplications.gameId))
      .innerJoin(
        gameMembers,
        and(eq(gameMembers.gameId, gameApplications.gameId), isNull(gameMembers.leftAt)),
      )
      .where(eq(gameApplications.id, id))
      .groupBy(games.id);
    return row && row.count > row.max ? { count: row.count, max: row.max } : undefined;
  } catch (err) {
    logger.error({ err }, '[telegram] over-max count failed');
    return undefined;
  }
}

/**
 * `POST /api/internal/telegram/action` (бот, за `requireInternalKey`): дія з кнопки
 * сповіщення від імені користувача, чий Telegram натиснув кнопку.
 */
export function telegramActionsRouter(deps: AppDeps): Router {
  const router = Router();
  router.post('/', async (req, res) => {
    const input = telegramActionSchema.parse(req.body);
    const { userId, theme } = await actorOf(deps, input.telegramId);
    let result: TelegramActionResult['result'];
    let overMax: TelegramActionResult['overMax'];
    if (input.action === 'rsvp') {
      result = await setRsvp(deps, userId, input.id, { status: input.value });
    } else if (input.action === 'replace') {
      // Запрошення на заміну (План 74): `id` — запрошення; чуже — 404.
      result = await answerReplacement(deps, userId, input.id, input.value as ReplaceAnswer);
    } else if (input.action === 'not_held') {
      // «Не відбулася» (Плани 80–81): лише майстер гри, поки ніхто з гравців не поставив оцінки.
      await markNotHeld(deps, userId, input.id);
      result = 'not_held';
    } else if (input.action === 'vote') {
      // `id` — варіант голосування; членство, відкритість і належність варіанта перевіряє `vote`.
      const value = input.value as 'yes' | 'no' | 'maybe';
      await vote(deps, userId, await pollIdOfOption(deps, input.id), {
        votes: [{ optionId: input.id, value }],
      });
      result = `vote_${value}`;
    } else {
      result = await decide(deps, userId, input.id, input.action as 'approve' | 'reject');
      if (result === 'approved') overMax = await overMaxOf(deps, input.id);
    }
    const body: TelegramActionResult = { ok: true, result, ...(overMax && { overMax }), theme };
    res.json(body);
  });
  return router;
}
