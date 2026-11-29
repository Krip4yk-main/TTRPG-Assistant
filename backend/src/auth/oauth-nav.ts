import type { Request } from 'express';
import { withReturnTo } from './return-to.js';

/**
 * `GET /api/auth/:provider/(start|callback)` — це top-level навігація браузера, а не XHR:
 * помилки тут треба віддавати редиректом на сторінку SPA, а не JSON.
 */
const OAUTH_NAV = /^\/api\/auth\/[^/]+\/(start|callback)\/?$/i;

/**
 * Куди редиректити помилку OAuth-навігації: `/account?error=…` для `?mode=link` на start,
 * інакше `/login?error=…` (зі start — з безпечним `returnTo`). `null` — запит не є
 * OAuth-навігацією.
 */
export function oauthNavErrorUrl(req: Request, code: string): string | null {
  if (req.method !== 'GET') return null;
  const path = req.originalUrl.split('?')[0] ?? '';
  const m = OAUTH_NAV.exec(path);
  if (!m) return null;
  if (m[1]?.toLowerCase() !== 'start') return `/login?error=${code}`;
  return req.query.mode === 'link'
    ? `/account?error=${code}`
    : withReturnTo(`/login?error=${code}`, req.query.returnTo);
}
