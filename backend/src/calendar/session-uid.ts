import type { Env } from '../config/env.js';

/** Домен сайту — частина UID сесій в експорті календаря. */
export const sessionUidHost = (env: Pick<Env, 'PUBLIC_BASE_URL'>): string =>
  new URL(env.PUBLIC_BASE_URL).hostname;

/** UID сесії в експорті календаря (`calendar-feed.service`). */
export const sessionUid = (sessionId: number, host: string): string =>
  `session-${sessionId}@${host}`;

/**
 * Чи подія — сесія з нашого експорту. Імпорт її пропускає: чи займає гра час, вирішують самі
 * ігри й налаштування «автозайнятість».
 */
export function isSessionUid(uid: string, host: string): boolean {
  const m = /^session-\d+@(.+)$/.exec(uid.trim());
  return m?.[1]!.toLowerCase() === host.toLowerCase();
}
