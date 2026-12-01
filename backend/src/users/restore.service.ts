import { and, eq } from 'drizzle-orm';
import { DEACTIVATED_KEEP_DAYS, type RestorableAccountDto } from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import { revokeAllUserSessions, revokeTokenHashes } from '../auth/session.service.js';
import { retryDeadlock } from '../db/errors.js';
import { calendarFeeds, sessions, users, notifications } from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import { AppError } from '../http/errors.js';
import { cancelPendingOutbox } from '../notifications/telegram-outbox.js';
import { markRatingDeadlines } from '../ratings/ratings.reminders.js';
import { evictSitemap } from '../seo/sitemap-cache.js';
import {
  lookingTarget,
  nicknameTarget,
  profileTarget,
  syncTextAlerts,
} from '../text-guard/alerts.js';
import { recomputeAvatar } from './avatar.js';
import { assertNicknameNotReserved, writeNicknameOrFallback } from './nickname.js';
import { isRestorable } from './restorable.js';

/** База ніка, якщо зарезервованого немає (його тримав інший видалений акаунт). */
const NO_NICKNAME = 'Гравець';

type UserRow = typeof users.$inferSelect;

/** Право на дію з видаленим акаунтом: яке саме видалення й одноразове гасіння дозволу. */
export interface DeletedAccountAccess {
  userId: number;
  deletedAt: number;
  consume: () => Promise<boolean>;
}

/**
 * Дозвіл не підходить (уже відновлено, стерто чи видалено знову) → 404; забанений → 403
 * `ACCOUNT_BANNED` (токен апеляції додає маршрут).
 */
function assertAccess(u: UserRow | undefined, access: DeletedAccountAccess): asserts u is UserRow {
  if (!u || !isRestorable(u) || (u.deletedAt?.getTime() ?? 0) !== access.deletedAt) {
    throw new AppError(404, 'NOT_FOUND');
  }
  if (u.isBanned) throw new AppError(403, 'ACCOUNT_BANNED');
}

/** Дані екрана «Відновити акаунт?». */
export async function restorableAccount(
  { db }: Pick<AppDeps, 'db'>,
  access: DeletedAccountAccess,
): Promise<RestorableAccountDto> {
  const [u] = await db.select().from(users).where(eq(users.id, access.userId));
  assertAccess(u, access);
  return {
    nickname: u.deletedNickname,
    deletedAt: new Date(access.deletedAt).toISOString(),
    eraseAt: new Date(access.deletedAt + DEACTIVATED_KEEP_DAYS * 86_400_000).toISOString(),
  };
}

/** Рядок видаленого акаунта під X-блокуванням. */
export async function lockDeletedAccount(tx: Tx, access: DeletedAccountAccess): Promise<UserRow> {
  const [u] = await tx.select().from(users).where(eq(users.id, access.userId)).for('update');
  assertAccess(u, access);
  return u;
}

/**
 * Гасить дозвіл останньою дією транзакції: рішення вже ухвалено під блокуванням рядка, тож два
 * паралельні запити не виграють обидва, а тимчасова помилка БД (відкат, повтор) дозвіл не спалює.
 */
export async function consumeOrAbort(access: Pick<DeletedAccountAccess, 'consume'>): Promise<void> {
  if (!(await access.consume())) throw new AppError(404, 'NOT_FOUND');
}

/**
 * Відновлення видаленого акаунта (План 31): нік і аватар повертаються, роль — `user`. Заявки й
 * скасовані ігри не повертаються, ICS-посилання треба увімкнути знову. Нік зайнятий — видається
 * похідний (акаунт одразу активний: незавершена реєстрація `pending` може бути стерта повністю).
 * Накопиченого не надсилаємо: черга Telegram скасовується, дедлайни оцінювання, чиє нагадування
 * припало на час видалення, позначаються надісланими. Сесію створює викликач.
 */
export async function restoreAccount(
  deps: AppDeps,
  access: DeletedAccountAccess,
): Promise<{ nicknameChanged: boolean }> {
  const { db } = deps;
  const { userId } = access;
  const now = new Date();
  const done = await retryDeadlock(() =>
    db.transaction(async (tx) => {
      const u = await lockDeletedAccount(tx, access);
      const write = async (nickname: string) => {
        await tx
          .update(users)
          .set({ status: 'active', role: 'user', nickname, deletedNickname: null, deletedAt: null })
          .where(eq(users.id, userId));
        // Похідний нік міг збігтися із зарезервованим за іншим видаленим.
        await assertNicknameNotReserved(tx, nickname);
      };
      const nickname = await writeNicknameOrFallback(u.deletedNickname ?? NO_NICKNAME, write);
      // Попередній образ під час оновлення міг лишити сесію чи ICS-посилання.
      const sess = await tx
        .select({ tokenHash: sessions.tokenHash })
        .from(sessions)
        .where(eq(sessions.userId, userId));
      await tx.delete(sessions).where(eq(sessions.userId, userId));
      await tx.delete(calendarFeeds).where(eq(calendarFeeds.userId, userId));
      await cancelPendingOutbox(tx, userId, 'unlinked');
      // Попередження про стирання вже не про цей акаунт.
      await tx
        .delete(notifications)
        .where(and(eq(notifications.userId, userId), eq(notifications.type, 'account.erase_soon')));
      await recomputeAvatar(tx, userId);
      await markRatingDeadlines(tx, userId, now);
      await consumeOrAbort(access);
      return {
        nicknameChanged: nickname !== u.deletedNickname,
        tokenHashes: sess.map((r) => r.tokenHash),
      };
    }),
  );
  await logEvent(db, { type: 'user.restored', userId });
  await revokeTokenHashes(deps, done.tokenHashes);
  await revokeAllUserSessions(deps, userId);
  await evictSitemap(deps);
  // Відновлення не забороняється: лише тривоги за ніком і описом, які знову видно.
  await syncTextAlerts(deps, nicknameTarget(userId));
  await syncTextAlerts(deps, profileTarget(userId));
  await syncTextAlerts(deps, lookingTarget(userId));
  return { nicknameChanged: done.nicknameChanged };
}
