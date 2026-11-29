import { Router } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { linkIdentity } from '../auth/identity.service.js';
import { eq } from 'drizzle-orm';
import { users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { hasValidInternalKey } from '../http/security.js';
import { getMe } from '../users/users.service.js';
import { recordBotHeartbeat } from '../health/snapshot.js';
import { getService } from '../health/registry.js';
import { telegramActionsRouter } from './telegram-actions.routes.js';
import { telegramChannelRouter } from './telegram-channel.routes.js';
import { telegramOutboxRouter } from './telegram-outbox.routes.js';

export const TG_LINK_PREFIX = 'tglink:';

const healthTriggerSchema = z.object({
  service: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .max(64),
});

/** Перевірка `X-Internal-Key` (довжина — перед `timingSafeEqual`). */
export function requireInternalKey(deps: Pick<AppDeps, 'env'>): RequestHandler {
  return (req, _res, next) => {
    if (!hasValidInternalKey(req, deps.env.INTERNAL_API_KEY)) {
      next(new AppError(401, 'UNAUTHENTICATED'));
      return;
    }
    next();
  };
}

const linkBody = z.object({
  token: z.string().min(1).max(128),
  telegramId: z.union([z.string().min(1).max(32), z.number().int()]),
  displayName: z.string().min(1).max(255),
});

/** Монтується на `/api/internal` (виклики бота, без cookie/CSRF). */
export function internalRouter(deps: AppDeps): Router {
  const router = Router();
  router.use(requireInternalKey(deps));

  router.post('/telegram/link', async (req, res) => {
    const input = linkBody.parse(req.body);
    // GETDEL: токен одноразовий, навіть якщо прив'язка далі не вдасться.
    const raw = await deps.redis.getdel(`${TG_LINK_PREFIX}${input.token}`);
    const userId = raw === null ? NaN : Number(raw);
    if (!Number.isInteger(userId)) throw new AppError(404, 'NOT_FOUND');
    // Токен міг пережити видалення/бан акаунта.
    const [owner] = await deps.db
      .select({ status: users.status, isBanned: users.isBanned })
      .from(users)
      .where(eq(users.id, userId));
    if (!owner || owner.status !== 'active' || owner.isBanned) {
      throw new AppError(404, 'NOT_FOUND');
    }
    await linkIdentity(deps, userId, {
      provider: 'telegram',
      subject: String(input.telegramId),
      displayName: input.displayName,
    });
    deps.realtime?.toUser(userId, 'identity.linked', { provider: 'telegram' });
    const me = await getMe(deps, userId);
    res.json({ ok: true, nickname: me.nickname, theme: me.uiTheme });
  });

  // Сигнал життя бота (План 25): бот шле кожні 30 с, поки працює long polling.
  router.post('/bot/heartbeat', async (_req, res) => {
    await recordBotHeartbeat(deps.redis);
    res.status(204).end();
  });

  // Позачергова перевірка сервісу (План 25): для інструментів поза бекендом (напр. бекап після
  // успіху/збою, бот), що знають про подію раніше за опитувач. Придушення — 10 с на сервіс.
  router.post('/health/trigger', (req, res) => {
    const { service } = healthTriggerSchema.parse(req.body);
    if (!getService(service)) throw new AppError(404, 'NOT_FOUND');
    void deps.healthMonitor?.trigger(service);
    res.status(202).end();
  });

  router.use('/telegram/outbox', telegramOutboxRouter(deps));
  router.use('/telegram/channel', telegramChannelRouter(deps));
  router.use('/telegram/action', telegramActionsRouter(deps));

  return router;
}
