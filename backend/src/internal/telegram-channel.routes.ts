import { Router } from 'express';
import { z } from 'zod';
import {
  type ChannelClaimResult,
  type ChannelDigestClaimResult,
  channelDigestWeekSchema,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import {
  claimChannelDigest,
  markChannelDigestFailed,
  markChannelDigestSent,
} from '../marketing/channel-digest.js';
import {
  claimPosterPost,
  markPosterPostFailed,
  markPosterPostSent,
} from '../partners/poster.service.js';
import {
  claimChannelPosts,
  markChannelFailed,
  markChannelSent,
} from '../telegram-channel/channel.service.js';

const idParam = z.coerce.number().int().positive();

/** Дописи Telegram-каналу для бота (за `requireInternalKey`); видача — POST, бо ставить лок. */
export function telegramChannelRouter(deps: AppDeps): Router {
  const router = Router();

  // Щотижнева добірка (картинка з підписом): одне завдання за раз.
  router.post('/digest/claim', async (_req, res) => {
    res.json({ item: await claimChannelDigest(deps) } satisfies ChannelDigestClaimResult);
  });

  router.post('/digest/:week/sent', async (req, res) => {
    await markChannelDigestSent(deps, channelDigestWeekSchema.parse(req.params.week), req.body);
    res.status(204).end();
  });

  router.post('/digest/:week/failed', async (req, res) => {
    await markChannelDigestFailed(deps, channelDigestWeekSchema.parse(req.params.week), req.body);
    res.status(204).end();
  });

  // Допис афіші партнерів (План 88): ставить адміністрація кнопкою; формат — як у добірки.
  router.post('/poster/claim', async (_req, res) => {
    res.json({ item: await claimPosterPost(deps) } satisfies ChannelDigestClaimResult);
  });

  router.post('/poster/:week/sent', async (req, res) => {
    await markPosterPostSent(deps, channelDigestWeekSchema.parse(req.params.week), req.body);
    res.status(204).end();
  });

  router.post('/poster/:week/failed', async (req, res) => {
    await markPosterPostFailed(deps, channelDigestWeekSchema.parse(req.params.week), req.body);
    res.status(204).end();
  });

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
