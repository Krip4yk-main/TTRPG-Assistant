import { Router } from 'express';
import type { Request, Response } from 'express';
import { banDataInputSchema } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { AppError } from '../http/errors.js';
import { createAppeal } from './appeals.service.js';
import { dropBanDataGrant, readBanDataGrant, type BanDataGrant } from './ban-data-grant.js';
import { banData, removeBannedData } from './ban-data.service.js';

/** `/api/appeals` — без сесії: апеляція за одноразовим токеном, дані — за дозволом у куці. */
export function appealsRouter(deps: AppDeps): Router {
  const router = Router();
  router.post('/', async (req, res) => {
    const { id } = await createAppeal(deps, req.body);
    res.status(201).json({ id });
  });

  // ---- «Мої дані» на екрані бану (План 38) ----
  /** Дія за дозволом цього браузера; 404 (бан знято, стерто, погашено) прибирає його. */
  const withGrant = async <T>(
    req: Request,
    res: Response,
    run: (grant: BanDataGrant, consume: () => Promise<boolean>) => Promise<T>,
  ): Promise<T> => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const found = await readBanDataGrant(deps, req);
      if (!found) throw new AppError(404, 'NOT_FOUND');
      return await run(found.grant, found.consume);
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_FOUND') {
        await dropBanDataGrant(deps, req, res);
      }
      throw err;
    }
  };

  router.get('/data', async (req, res) => {
    res.json(await withGrant(req, res, (grant) => banData(deps, grant)));
  });

  router.post('/data', async (req, res) => {
    const { action } = banDataInputSchema.parse(req.body);
    await withGrant(req, res, (grant, consume) => removeBannedData(deps, grant, consume, action));
    await dropBanDataGrant(deps, req, res);
    res.status(204).end();
  });

  router.delete('/data', async (req, res) => {
    await dropBanDataGrant(deps, req, res);
    res.status(204).end();
  });
  return router;
}
