import { Router } from 'express';
import { z } from 'zod';
import type { ChannelClaimResult } from '@nri/shared';
import type { AppDeps } from '../app.js';
import {
  claimChannelPosts,
  markChannelFailed,
  markChannelSent,
} from '../telegram-channel/channel.service.js';

const idParam = z.coerce.number().int().positive();

/** Дописи Telegram-каналу для бота (за `requireInternalKey`); видача — POST, бо ставить лок. */
export function telegramChannelRouter(deps: AppDeps): Router {
  const router = Router();

  router.post('/claim', async (req, res) => {
    const items = await claimChannelPosts(deps, req.body);
    res.json({ items } satisfies ChannelClaimResult);
  });

  router.post('/:gameId/sent', async (req, res) => {
    await markChannelSent(deps, idParam.parse(req.params.gameId), req.body);
    res.status(204).end();
  });

  router.post('/:gameId/failed', async (req, res) => {
    await markChannelFailed(deps, idParam.parse(req.params.gameId), req.body);
    res.status(204).end();
  });

  return router;
}
