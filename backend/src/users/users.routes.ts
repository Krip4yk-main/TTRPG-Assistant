import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  acceptLegalSchema,
  changeNicknameSchema,
  changeTimezoneSchema,
  completeProfileSchema,
  updateAvatarSchema,
  updateDefaultViewSchema,
  updateMyLimitsSchema,
  updateThemeSchema,
  updateUiPrefsSchema,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { countAction } from '../marketing/traffic.js';
import { myComplaintsPage, myRequests, myTesterReportsPage } from './my-requests.service.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { clearSessionCookie } from '../auth/session.service.js';
import { authIdentities } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { TG_LINK_PREFIX } from '../internal/internal.routes.js';
import { exportMyData } from './export.service.js';
import { acceptLegal } from './legal.service.js';
import {
  changeAvatar,
  changeBirthDate,
  changeDefaultView,
  changeNickname,
  changeTheme,
  changeUiPrefs,
  changeTimezone,
  completeProfile,
  changeMyLimits,
  deleteAccount,
  eraseAccount,
  getMe,
  unlinkIdentity,
} from './users.service.js';

const birthDateBody = completeProfileSchema.pick({ birthDate: true });
const providerParam = z.enum(authIdentities.provider.enumValues);

/** Монтується на `/api/me`. */
export function usersRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireAuth(deps);

  // Заголовок `X-Nri-Optional-Auth: 1` — перше завантаження сайту: гість отримує 204 без тіла, а не 401 (червона
  // помилка в консолі кожного відвідувача). Без параметра — як раніше (401 для перевірки сесії).
  router.get(
    '/',
    (req, res, next) => {
      if (!req.user && req.get('x-nri-optional-auth') === '1') {
        res.status(204).end();
        return;
      }
      next();
    },
    auth,
    async (req, res) => {
      res.json(await getMe(deps, req.user!.userId));
    },
  );

  // «Мої звернення» (План 63): свої скарги й відгуки про сайт з відповідями адміністрації.
  // Наступні сторінки звернень (План 77).
  router.get('/requests/complaints', auth, async (req, res) => {
    res.json(await myComplaintsPage(deps, req.user!.userId, req.query));
  });
  router.get('/requests/tester-reports', auth, async (req, res) => {
    res.json(await myTesterReportsPage(deps, req.user!.userId, req.query));
  });
  router.get('/requests', auth, async (req, res) => {
    res.json(await myRequests(deps, req.user!.userId));
  });

  router.post('/complete-profile', auth, async (req, res) => {
    const input = completeProfileSchema.parse(req.body);
    if (req.user!.status !== 'pending') {
      throw new AppError(400, 'VALIDATION', { reason: 'ALREADY_ACTIVE' });
    }
    const result = await completeProfile(deps, req.user!.userId, input);
    if (!result.ok) {
      clearSessionCookie(res);
      throw new AppError(422, 'AGE_TOO_LOW');
    }
    await countAction(deps, req, 'signup');
    res.json(await getMe(deps, req.user!.userId));
  });

  router.patch('/birth-date', auth, requireActive, async (req, res) => {
    const { birthDate } = birthDateBody.parse(req.body);
    await changeBirthDate(deps, req.user!.userId, birthDate);
    res.json(await getMe(deps, req.user!.userId));
  });

  router.patch('/nickname', auth, requireActive, async (req, res) => {
    const { nickname } = changeNicknameSchema.parse(req.body);
    res.json(await changeNickname(deps, req.user!.userId, nickname));
  });

  router.patch('/timezone', auth, requireActive, async (req, res) => {
    res.json(await changeTimezone(deps, req.user!.userId, changeTimezoneSchema.parse(req.body)));
  });

  router.put('/avatar', auth, requireActive, async (req, res) => {
    const input = updateAvatarSchema.parse(req.body);
    res.json(await changeAvatar(deps, req.user!.userId, input));
  });

  router.get('/export', auth, requireActive, async (req, res) => {
    const data = await exportMyData(deps, req.user!.userId);
    res.set('Cache-Control', 'no-store');
    res.attachment(`nri-data-${data.exportedAt.slice(0, 10)}.json`);
    res.type('application/json').send(JSON.stringify(data, null, 2));
  });

  router.post('/legal', auth, requireActive, async (req, res) => {
    await acceptLegal(deps, req.user!.userId, acceptLegalSchema.parse(req.body));
    res.json(await getMe(deps, req.user!.userId));
  });

  router.put('/limits', auth, requireActive, async (req, res) => {
    const { limits, consent } = updateMyLimitsSchema.parse(req.body);
    res.json(await changeMyLimits(deps, req.user!.userId, limits, consent));
  });

  router.patch('/theme', auth, requireActive, async (req, res) => {
    const { theme } = updateThemeSchema.parse(req.body);
    res.json(await changeTheme(deps, req.user!.userId, theme));
  });

  router.patch('/ui-prefs', auth, requireActive, async (req, res) => {
    const prefs = updateUiPrefsSchema.parse(req.body);
    res.json(await changeUiPrefs(deps, req.user!.userId, prefs));
  });

  router.patch('/default-view', auth, requireActive, async (req, res) => {
    const { defaultView } = updateDefaultViewSchema.parse(req.body);
    res.json(await changeDefaultView(deps, req.user!.userId, defaultView));
  });

  router.post('/telegram-link-token', auth, requireActive, async (req, res) => {
    const bot = deps.env.TELEGRAM_BOT_USERNAME;
    if (!bot) throw new AppError(404, 'NOT_FOUND');
    const token = randomBytes(16).toString('base64url');
    await deps.redis.set(`${TG_LINK_PREFIX}${token}`, String(req.user!.userId), 'EX', 600);
    res.json({ url: `https://t.me/${bot}?start=${token}` });
  });

  router.delete('/identities/:provider', auth, async (req, res) => {
    const provider = providerParam.parse(req.params.provider);
    await unlinkIdentity(deps, req.user!.userId, provider);
    const me = await getMe(deps, req.user!.userId);
    res.json({ identities: me.identities });
  });

  // Видалення з можливістю відновити (План 31). Окрема адреса, бо попередній образ бекенду на
  // `DELETE /api/me` стирає остаточно: новий сайт проти нього отримає 404 й нічого не втратить.
  router.post('/delete', auth, requireActive, async (req, res) => {
    await deleteAccount(deps, req.user!.userId);
    clearSessionCookie(res);
    res.status(204).end();
  });

  // Те саме для відкритих вкладок старого сайту (незавершену реєстрацію стирає).
  router.delete('/', auth, async (req, res) => {
    await deleteAccount(deps, req.user!.userId);
    clearSessionCookie(res);
    res.status(204).end();
  });

  // «Стерти назавжди» (План 31): незворотно; власнику — 409 `OWNER_CANNOT_DELETE`.
  router.post('/erase', auth, requireActive, async (req, res) => {
    await eraseAccount(deps, req.user!.userId);
    clearSessionCookie(res);
    res.status(204).end();
  });

  return router;
}
