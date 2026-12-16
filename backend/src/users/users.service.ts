import { hasPartnerCabinet } from '../partners/partner-cabinet.service.js';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  BIRTH_DATE_CHANGE_COOLDOWN_DAYS,
  ME_CHANGED_EVENT,
  availableThemes,
  canRegister,
  localDate,
  newTour,
  resolveTheme,
  type AcceptedLegalDoc,
  type CompleteProfileInput,
  type MeChangeScope,
  type MeChangedPing,
  type MeDto,
  type ThemeId,
  type UpdateAvatarInput,
  type UpdateUiPrefsInput,
  type ViewMode,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import {
  evictUserSessionCache,
  revokeAllUserSessions,
  revokeTokenHashes,
} from '../auth/session.service.js';
import { isDeadlock, isDuplicateKey, retryDeadlock } from '../db/errors.js';
import { upsertTombstone } from '../auth/identity.service.js';
import {
  achievementSettings,
  applicationConstraintResponses,
  availabilityDays,
  gameRolls,
  authIdentities,
  availabilityBusyDates,
  calendarFeeds,
  calendarPinnedGames,
  availabilityBusySlots,
  availabilitySlots,
  entityViews,
  gameApplications,
  games,
  gameTermChanges,
  gmBlacklist,
  hiddenProfileGames,
  gameInvites,
  replacementInvites,
  playAgain,
  playerRequests,
  userAchievements,
  legalAcceptances,
  notes,
  notificationPrefs,
  notifications,
  savedSearches,
  sessions,
  userProfiles,
  userSettings,
  users,
} from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import { AppError } from '../http/errors.js';
import { assertImageUrl } from '../http/image-url.js';
import {
  findStoredPerson,
  lastStoredIds,
  scrubStoredPerson,
  type StoredIds,
  type StoredPerson,
} from '../notifications/people.js';
import { cancelPendingOutbox } from '../notifications/telegram-outbox.js';
import {
  leaveCandidates,
  lockLeaveGames,
  logLeaveCascade,
  cascadeGameIds,
  pingLeaveCascade,
  runLeaveCascade,
} from './leave-cascade.js';
import { syncChannelPost } from '../telegram-channel/channel.service.js';
import { avatarOptions, recomputeAvatar } from './avatar.js';
import { applyLimitsConsent, legalState, recordRegistration } from './legal.service.js';
import { hasRequests } from './my-requests.service.js';
import { hasClubs } from '../partners/clubs.service.js';
import { moveCalendarMarks, moveGmSessions } from './timezone-transfer.js';
import { assertUpdated, liveUser } from './live-account.js';
import { clearContactPhones, clearGameContacts, gamesWithContacts } from './game-contacts.js';
import { assertNicknameNotReserved } from './nickname.js';
import {
  consumeOrAbort,
  lockDeletedAccount,
  type DeletedAccountAccess,
} from './restore.service.js';
import { isErased } from './restorable.js';
import { deleteCalendarImportTx } from '../scheduling/ical/calendar-import.service.js';
import { evictSitemap } from '../seo/sitemap-cache.js';
import { anonymiseTextAlerts, nicknameTarget, syncTextAlerts } from '../text-guard/alerts.js';
import { assertNickname } from '../text-guard/texts.js';
import { logger } from '../lib/logger.js';

type Provider = typeof authIdentities.$inferSelect.provider;
type AvatarSourceValue = typeof users.$inferSelect.avatarSource;

const DAY_MS = 86_400_000;
export type Clock = () => Date;
/**
 * Низькорівневий бан без санкції (тести, аварійний доступ): лише прапорець. Модерація банить
 * через `imposeSanction` (`global_ban`) — там і каскад, і надгробки, і журнал.
 * Ставить is_banned і скидає Redis-кеш сесій, тож бан діє з наступного ж запиту:
 * requireAuth бачить isBanned -> 403 ACCOUNT_BANNED і викликає revokeAllUserSessions
 * (далі 401). Рядки БД тут свідомо лишаються, щоб перший запит отримав зрозумілий 403.
 */
export async function banUser(deps: AppDeps, userId: number): Promise<void> {
  // Новий період бану (ban_epoch+1) лише для незабаненого: повторний виклик не відкриває
  // ще одну апеляцію.
  await deps.db
    .update(users)
    .set({ isBanned: true, banEpoch: sql`${users.banEpoch} + 1` })
    .where(and(eq(users.id, userId), eq(users.isBanned, false)));
  await evictUserSessionCache(deps, userId);
  deps.realtime?.disconnectUser(userId);
}

export async function getMe(deps: Pick<AppDeps, 'db'>, userId: number): Promise<MeDto> {
  const { db } = deps;
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  if (!u || u.status === 'deleted') throw new AppError(401, 'UNAUTHENTICATED');
  const identities = await db
    .select({
      provider: authIdentities.provider,
      displayName: authIdentities.displayName,
      avatarUrl: authIdentities.avatarUrl,
    })
    .from(authIdentities)
    .where(eq(authIdentities.userId, userId))
    .orderBy(authIdentities.id);
  return {
    id: u.id,
    publicId: u.publicId,
    nickname: u.nickname,
    avatarUrl: u.avatarUrl,
    avatarSource: u.avatarSource,
    customAvatarUrl: u.customAvatarUrl,
    avatarOptions: avatarOptions(identities),
    birthDate: u.birthDate,
    role: u.role,
    status: u.status,
    timezone: u.timezone,
    locale: u.locale,
    identities: identities.map(({ provider, displayName }) => ({ provider, displayName })),
    uiTheme: resolveTheme(u.uiTheme, u.role),
    availableThemes: availableThemes(u.role),
    uiPrefs: {
      tearAnimation: u.qbTearAnimation,
      sendAnimation: u.uiSendAnimation,
      shareDesign: u.uiShareDesign,
      othersDesign: u.uiOthersDesign,
      diceAnimation: u.uiDiceAnimation,
    },
    myLimits: u.myLimits,
    ...(await legalState(db, userId, u.role)),
    defaultView: u.defaultView,
    hasRequests: await hasRequests(db, userId),
    // «Мої клуби» в меню (План 84) — лише коли є що показати.
    ...((await hasClubs(db, userId)) ? { clubs: true as const } : {}),
    // «Кабінет партнера» (План 92) — власникам і координаторам партнерів.
    ...((await hasPartnerCabinet(db, userId)) ? { partnerCabinet: true as const } : {}),
  };
}

/**
 * Зміна джерела аватара. Провайдер має бути прив'язаний і мати аватар (інакше 422
 * `AVATAR_SOURCE_UNAVAILABLE`); `custom` — посилання перевіряється (`assertImageUrl`, поза транзакцією).
 */
export async function changeAvatar(
  deps: Pick<AppDeps, 'db' | 'imageUrlChecker'>,
  userId: number,
  input: UpdateAvatarInput,
): Promise<MeDto> {
  const { db } = deps;
  const { source, customUrl } = input;
  if (source === 'custom') await assertImageUrl(deps, 'customUrl', customUrl!);
  await db.transaction(async (tx) => {
    const [u] = await tx
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    if (u?.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED');
    if (source !== 'auto' && source !== 'none' && source !== 'custom') {
      // Перевірка в транзакції з блокуванням рядка ідентичності: паралельне відв'язування зачекає.
      const [row] = await tx
        .select({ avatarUrl: authIdentities.avatarUrl })
        .from(authIdentities)
        .where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, source)))
        .for('update');
      if (!row?.avatarUrl) throw new AppError(422, 'AVATAR_SOURCE_UNAVAILABLE');
    }
    await tx
      .update(users)
      .set({
        avatarSource: source,
        ...(source === 'custom' ? { customAvatarUrl: customUrl! } : {}),
      })
      .where(eq(users.id, userId));
    await recomputeAvatar(tx, userId);
  });
  return getMe(deps, userId);
}

/**
 * Збереження приватних «Моїх меж» (дублікати вже прибрані схемою): непорожні — лише зі згодою,
 * порожні її відкликають (`applyLimitsConsent`). Рядок під X: збереження й відкликання з двох
 * вкладок не розійдуться.
 */
export async function changeMyLimits(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  limits: string[],
  consent?: string,
): Promise<MeDto> {
  await retryDeadlock(() =>
    deps.db.transaction(async (tx) => {
      const [res] = await tx.update(users).set({ myLimits: limits }).where(liveUser(userId));
      assertUpdated(res);
      await applyLimitsConsent(tx, userId, limits, consent);
    }),
  );
  return getMe(deps, userId);
}

export type CompleteResult = { ok: true } | { ok: false; rejected: 'AGE_TOO_LOW' };

/**
 * Завершення профілю pending-користувача. Вік < 14: реєстрацію відхилено, pending-рядок
 * разом з ідентичностями та сесіями видаляється (tombstone не створюється).
 */
export async function completeProfile(
  deps: AppDeps,
  userId: number,
  input: CompleteProfileInput,
  now: Clock = () => new Date(),
): Promise<CompleteResult> {
  const { db } = deps;
  let tz = input.timezone;
  if (!tz) {
    const [u] = await db
      .select({ timezone: users.timezone })
      .from(users)
      .where(eq(users.id, userId));
    tz = u?.timezone;
  }
  if (!canRegister(input.birthDate, localDate(now(), tz))) {
    const [del] = await db.transaction(async (tx) =>
      tx.delete(users).where(and(eq(users.id, userId), eq(users.status, 'pending'))),
    );
    if (del.affectedRows === 0) throw new AppError(400, 'VALIDATION', { reason: 'ALREADY_ACTIVE' });
    await revokeAllUserSessions(deps, userId);
    return { ok: false, rejected: 'AGE_TOO_LOW' };
  }
  assertNickname(input.nickname);
  let legalAccepted: AcceptedLegalDoc[] = [];
  try {
    const res = await retryDeadlock(() =>
      db.transaction(async (tx) => {
        const [r] = await tx
          .update(users)
          .set({
            nickname: input.nickname,
            birthDate: input.birthDate,
            status: 'active',
            tour: newTour(),
            ...(input.timezone ? { timezone: input.timezone } : {}),
          })
          .where(and(eq(users.id, userId), eq(users.status, 'pending')));
        await assertNicknameNotReserved(tx, input.nickname);
        if (r.affectedRows)
          legalAccepted = await recordRegistration(tx, userId, input.acceptedLegal);
        return r;
      }),
    );
    if (res.affectedRows === 0) throw new AppError(400, 'VALIDATION', { reason: 'ALREADY_ACTIVE' });
  } catch (err) {
    if (nicknameContended(err)) throw new AppError(409, 'NICKNAME_TAKEN');
    throw err;
  }
  await evictUserSessionCache(deps, userId);
  await logEvent(db, { type: 'user.activated', userId, payload: { legalAccepted } });
  await syncTextAlerts(deps, nicknameTarget(userId));
  return { ok: true };
}

/** Нік узяв хтось інший чи за нього змагаються саме зараз (повтори взаємоблокування не зняли). */
const nicknameContended = (err: unknown): boolean => isDuplicateKey(err) || isDeadlock(err);

export async function changeNickname(
  deps: AppDeps,
  userId: number,
  nickname: string,
): Promise<MeDto> {
  const { db } = deps;
  try {
    await retryDeadlock(() =>
      db.transaction(async (tx) => {
        const [u] = await tx
          .select({ status: users.status, nickname: users.nickname })
          .from(users)
          .where(eq(users.id, userId))
          .for('update');
        if (u?.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED');
        // Наявний нік, що вже не за правилами, зберегти без змін можна.
        if (u.nickname !== nickname) assertNickname(nickname);
        await tx.update(users).set({ nickname }).where(eq(users.id, userId));
        await assertNicknameNotReserved(tx, nickname);
      }),
    );
  } catch (err) {
    if (nicknameContended(err)) throw new AppError(409, 'NICKNAME_TAKEN');
    throw err;
  }
  await logEvent(db, { type: 'user.nickname_changed', userId });
  await syncTextAlerts(deps, nicknameTarget(userId));
  return getMe(deps, userId);
}

/**
 * Змінює пояс акаунта. Слоти календаря не перераховуються — лишаються тим самим «настінним»
 * часом у новому поясі (R5). Сесійний кеш пояса не містить (`SessionUser`), тож не чіпаємо.
 */
/**
 * Зміна поясу акаунта (План 66). Типово реальний час нічого не змінюється: позначки календаря
 * перераховуються на ті самі моменти (тією самою транзакцією), сесії лишаються. За бажанням:
 * `keepCalendarClock` — позначки лишаються тим самим часом за годинником; `keepSessionsClock` —
 * ігри, які людина веде, переходять у новий пояс із тією самою годиною сесій
 * (див. `timezone-transfer`).
 */
export async function changeTimezone(
  deps: AppDeps,
  userId: number,
  input: { timezone: string; keepSessionsClock?: boolean; keepCalendarClock?: boolean },
): Promise<MeDto> {
  const { db } = deps;
  const { timezone } = input;
  const now = new Date();
  const from = await db.transaction(async (tx) => {
    const [u] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!u || u.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED');
    if (u.timezone !== timezone) {
      await tx.update(users).set({ timezone }).where(eq(users.id, userId));
      if (!input.keepCalendarClock) {
        await moveCalendarMarks(tx, userId, u.timezone, timezone, now);
      }
    }
    return u.timezone;
  });
  if (from !== timezone) {
    await logEvent(db, {
      type: 'user.timezone_changed',
      userId,
      payload: {
        from,
        to: timezone,
        keepSessionsClock: input.keepSessionsClock === true,
        keepCalendarClock: input.keepCalendarClock === true,
      },
    });
    if (input.keepSessionsClock) await moveGmSessions(deps, userId, from, timezone, now);
  }
  return getMe(deps, userId);
}

/**
 * Зберігає обраний дизайн. Роль перечитується з БД під локом рядка (кеш сесії може відставати),
 * недоступний ролі дизайн → 403 `THEME_NOT_AVAILABLE`.
 */
export async function changeTheme(deps: AppDeps, userId: number, theme: ThemeId): Promise<MeDto> {
  await deps.db.transaction(async (tx) => {
    const [u] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!u || u.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED');
    if (!availableThemes(u.role).includes(theme)) throw new AppError(403, 'THEME_NOT_AVAILABLE');
    await tx.update(users).set({ uiTheme: theme }).where(eq(users.id, userId));
  });
  pingMeChanged(deps, userId, 'appearance');
  return getMe(deps, userId);
}

/** Зберігає налаштування вигляду (`PATCH /api/me/ui-prefs`): лише передані, решта — як були. */
export async function changeUiPrefs(
  deps: AppDeps,
  userId: number,
  prefs: UpdateUiPrefsInput,
): Promise<MeDto> {
  const [res] = await deps.db
    .update(users)
    .set({
      qbTearAnimation: prefs.tearAnimation,
      uiSendAnimation: prefs.sendAnimation,
      uiShareDesign: prefs.shareDesign,
      uiOthersDesign: prefs.othersDesign,
      uiDiceAnimation: prefs.diceAnimation,
    })
    .where(liveUser(userId));
  assertUpdated(res);
  pingMeChanged(deps, userId, 'appearance');
  return getMe(deps, userId);
}

/** Зберігає «Вид за замовчуванням» (`PATCH /api/me/default-view`). Відкриті вкладки свій вид не змінюють. */
export async function changeDefaultView(
  deps: AppDeps,
  userId: number,
  defaultView: ViewMode,
): Promise<MeDto> {
  const [res] = await deps.db.update(users).set({ defaultView }).where(liveUser(userId));
  assertUpdated(res);
  pingMeChanged(deps, userId, 'appearance');
  return getMe(deps, userId);
}

/**
 * Пінг `me.changed {scope}` в особисту кімнату — інші сесії користувача перезапитають
 * `/api/me`. Лише після коміту; збій емісії не валить запит; без realtime — нічого.
 */
function pingMeChanged(
  deps: Pick<Partial<AppDeps>, 'realtime'>,
  userId: number,
  scope: MeChangeScope,
): void {
  try {
    deps.realtime?.toUser(userId, ME_CHANGED_EVENT, { scope } satisfies MeChangedPing);
  } catch (err) {
    logger.error({ err }, '[realtime] me.changed emit failed');
  }
}

export async function changeBirthDate(
  deps: AppDeps,
  userId: number,
  birthDate: string,
  now: Clock = () => new Date(),
): Promise<void> {
  const { db } = deps;
  const current = now();
  const cutoff = new Date(current.getTime() - BIRTH_DATE_CHANGE_COOLDOWN_DAYS * DAY_MS);
  const changed = await db.transaction(async (tx) => {
    const [u] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!u || u.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED');
    if (u.birthDate === birthDate) return false;
    if (u.birthDateChangedAt && u.birthDateChangedAt > cutoff) {
      const availableAt = new Date(
        u.birthDateChangedAt.getTime() + BIRTH_DATE_CHANGE_COOLDOWN_DAYS * DAY_MS,
      );
      throw new AppError(409, 'BIRTH_DATE_COOLDOWN', { availableAt: availableAt.toISOString() });
    }
    if (!canRegister(birthDate, localDate(current, u.timezone)))
      throw new AppError(422, 'AGE_TOO_LOW');
    await tx
      .update(users)
      .set({ birthDate, birthDateChangedAt: current })
      .where(eq(users.id, userId));
    return true;
  });
  if (!changed) return;
  await evictUserSessionCache(deps, userId);
  await logEvent(db, { type: 'user.birth_date_changed', userId });
}

export async function unlinkIdentity(
  deps: AppDeps,
  userId: number,
  provider: Provider,
): Promise<void> {
  const { db } = deps;
  await db.transaction(async (tx) => {
    // Лок рядка користувача серіалізує паралельні відв'язування.
    const [u] = await tx
      .select({ isBanned: users.isBanned, role: users.role, status: users.status })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    if (!u || u.status === 'deleted') throw new AppError(401, 'UNAUTHENTICATED');
    const rows = await tx
      .select({
        id: authIdentities.id,
        provider: authIdentities.provider,
        subject: authIdentities.subject,
      })
      .from(authIdentities)
      .where(eq(authIdentities.userId, userId));
    const target = rows.find((r) => r.provider === provider);
    if (!target) throw new AppError(404, 'NOT_FOUND');
    // Персонал — лише з Telegram (План 20): спершу зняти роль. Лок рядка `users` вище серіалізує
    // це з призначенням ролі (`changeRole` блокує той самий рядок).
    if (provider === 'telegram' && u && u.role !== 'user') {
      throw new AppError(409, 'TELEGRAM_REQUIRED_FOR_STAFF');
    }
    if (rows.length <= 1) throw new AppError(409, 'LAST_IDENTITY');
    // Надгробок на кожне відв'язування: бан (зараз чи пізніше) закриває цій ідентичності
    // повторну реєстрацію й прив'язку (ухилення від бану).
    await upsertTombstone(tx, deps.env.IDENTITY_PEPPER, userId, u?.isBanned ?? false, target);
    await tx.delete(authIdentities).where(eq(authIdentities.id, target.id));
    // Обране джерело зникло разом з ідентичністю → повертаємось до `auto`.
    await tx
      .update(users)
      .set({ avatarSource: 'auto' })
      .where(and(eq(users.id, userId), eq(users.avatarSource, provider as AvatarSourceValue)));
    await recomputeAvatar(tx, userId);
    // Ще не надіслане в цей чат більше не доставляємо.
    if (provider === 'telegram') await cancelPendingOutbox(tx, userId, 'unlinked');
  });
  await logEvent(db, { type: 'identity.unlinked', userId, payload: { provider } });
}

/**
 * Видалення, яке можна скасувати (План 31): дані й способи входу лишаються, профіль ховається —
 * `nickname` і `avatar_url` стають NULL (нік — у `deleted_nickname`, зарезервований), тож усі
 * споживачі показують «Видалений користувач». Каскад виходу, відкликання сесій, скасування
 * Telegram-черги, зняття ролі й вимкнення ICS-посилання відновлення не повертає. Надгробки не
 * створюються: ідентичність і так зайнята цим акаунтом. Незавершена реєстрація (`pending`)
 * стирається повністю.
 */
export async function deleteAccount(deps: AppDeps, userId: number): Promise<void> {
  await removeAccount(deps, userId, 'soft');
}

/**
 * Повне стирання («Стерти назавжди») чинного акаунта: каскад виходу, дані й способи входу
 * видаляються, лишаються надгробки. Історія ігор, оцінки, скарги й санкції лишаються без імені.
 */
export async function eraseAccount(deps: AppDeps, userId: number): Promise<void> {
  await removeAccount(deps, userId, 'erase');
}

/** Повне стирання вже видаленого акаунта (за дозволом із входу): без повторного каскаду. */
export async function eraseDeletedAccount(
  deps: AppDeps,
  access: DeletedAccountAccess,
): Promise<void> {
  await removeAccount(deps, access.userId, 'erase', access);
}

/** Право на дію з забаненим акаунтом (екран бану, стирання постійного бану). */
export interface BannedAccountAccess {
  userId: number;
  /** Остання перевірка під X рядка користувача (забанений, не стертий); відмова — виняток. */
  guard: (tx: Tx, u: typeof users.$inferSelect) => Promise<void>;
  /** Одноразове гасіння дозволу. */
  consume?: () => Promise<boolean>;
  /** Одразу після коміту: акаунт уже видалено, далі — лише побічні дії. */
  onCommit?: () => void;
  /** Стирання системою (строк постійного бану минув). */
  system?: boolean;
}

/**
 * Видалення чи стирання забаненого акаунта (План 38): бан лишається, надгробки — з позначкою бану.
 * Уже видаленому каскад не повторюється; у забаненого він порожній (його зробив бан).
 */
export async function removeBannedAccount(
  deps: AppDeps,
  mode: 'soft' | 'erase',
  access: BannedAccountAccess,
): Promise<void> {
  await removeAccount(deps, access.userId, mode, undefined, access);
}

async function removeAccount(
  deps: AppDeps,
  userId: number,
  mode: 'soft' | 'erase',
  deleted?: DeletedAccountAccess,
  banned?: BannedAccountAccess,
): Promise<void> {
  const { db, env } = deps;
  const now = new Date();
  // Хеші токенів збираємо в транзакції (до видалення рядків), щоб відкликання
  // не залежало лише від Redis-сету `usess:`. Рядок `users` лишається надгробком, тож
  // FK-каскади не спрацьовують: профіль і календар стираємо явно, а вихід з ігор, заявки й
  // скасування своїх активних ігор (рішення R8) — спільний каскад `leave-cascade.ts` (той самий,
  // що для глобального бану), з його порядком блокувань: ігри → `users` → заявки/членства.
  // Межа — до першого пошуку: усе пізніше дочистить повторний.
  const searched = mode === 'erase' ? await lastStoredIds(db) : { notifications: 0, outbox: 0 };
  const result = await retryDeadlock(async () => {
    const contacts = await gamesWithContacts(db, userId);
    const lockIds = deleted ? contacts : [...(await leaveCandidates(db, userId)), ...contacts];
    const stored = mode === 'erase' ? await storedPerson(db, userId) : null;
    return db.transaction(async (tx) => {
      const active = await lockLeaveGames(tx, userId, lockIds);
      const u = deleted
        ? await lockDeletedAccount(tx, deleted)
        : banned
          ? await lockBannedAccount(tx, banned)
          : await lockLiveAccount(tx, userId);
      if (u.role === 'owner') throw new AppError(409, 'OWNER_CANNOT_DELETE');
      const soft = mode === 'soft' && u.status === 'active';
      if (!soft) await erasePersonalData(tx, env.IDENTITY_PEPPER, u);
      if (stored) await scrubStoredPerson(tx, u.publicId, stored);
      await cancelPendingOutbox(tx, userId, 'unlinked');
      const sess = await tx
        .select({ tokenHash: sessions.tokenHash })
        .from(sessions)
        .where(eq(sessions.userId, userId));
      await tx.delete(sessions).where(eq(sessions.userId, userId));
      await tx.delete(calendarFeeds).where(eq(calendarFeeds.userId, userId));
      // Ігри скасовуються (чи скасовані давно): сповіщати про зміну умов нікого.
      await tx
        .delete(gameTermChanges)
        .where(
          inArray(
            gameTermChanges.gameId,
            tx.select({ id: games.id }).from(games).where(eq(games.gmUserId, userId)),
          ),
        );
      // Адреси й канали зв'язку — в усіх своїх іграх, хоч би якого статусу (План 38).
      await clearGameContacts(tx, userId);
      await clearContactPhones(tx, userId);
      // Закріплення зникають разом із членством (каскад завершує його нижче).
      await tx.delete(calendarPinnedGames).where(eq(calendarPinnedGames.userId, userId));
      const cascade =
        u.status === 'deleted'
          ? null
          : await runLeaveCascade(tx, userId, active, now, 'account_deleted');
      const hide = (patch: Partial<typeof users.$inferInsert>) =>
        tx
          .update(users)
          .set({
            status: 'deleted',
            role: 'user',
            nickname: null,
            avatarUrl: null,
            deletedAt: u.deletedAt ?? now,
            ...patch,
          })
          .where(eq(users.id, userId));
      if (soft) {
        try {
          await hide({ deletedNickname: u.nickname });
        } catch (err) {
          // Цей нік уже зарезервовано за іншим видаленим акаунтом (попередній образ віддав його
          // під час оновлення): видалення все одно відбувається, відновлення видасть інший нік.
          if (!isDuplicateKey(err)) throw err;
          await hide({ deletedNickname: null });
        }
      } else {
        await hide({
          deletedNickname: null,
          avatarSource: 'auto',
          customAvatarUrl: null,
          myLimits: [],
          tour: null,
          privacy: {},
          birthDate: null,
          birthDateChangedAt: null,
        });
      }
      if (deleted) await consumeOrAbort(deleted);
      if (banned?.consume) await consumeOrAbort({ consume: banned.consume });
      return { tokenHashes: sess.map((r) => r.tokenHash), cascade, soft, publicId: u.publicId };
    });
  });
  banned?.onCommit?.();
  await revokeTokenHashes(deps, result.tokenHashes);
  await revokeAllUserSessions(deps, userId);
  await evictSitemap(deps);
  if (result.cascade) await logLeaveCascade(db, userId, result.cascade, 'account_deleted');
  await logEvent(db, {
    type: 'user.deleted',
    userId,
    ...(result.soft
      ? {}
      : { payload: { erased: true, ...(banned?.system ? { reason: 'ban_wipe' } : {}) } }),
  });
  if (result.cascade) {
    await pingLeaveCascade(deps, userId, result.cascade);
    await syncChannelPost(deps, cascadeGameIds(result.cascade));
  }
  if (mode === 'erase') await scrubLateMentions(deps, userId, result.publicId, searched);
}

/**
 * Рядки, що їхні транзакції отримали id до першого пошуку, а закомітились після нього: повторний
 * пошук захоплює й стільки id перед межею.
 */
const LATE_COMMIT_IDS = 1000;

/**
 * Сповіщення, створені між пошуком і блокуванням рядка (пізніші людини вже не називають). Акаунт
 * уже стерто: збій тут не псує відповіді, лише пишеться в журнал.
 */
async function scrubLateMentions(
  deps: AppDeps,
  userId: number,
  publicId: string,
  searched: StoredIds,
): Promise<void> {
  const after = {
    notifications: searched.notifications - LATE_COMMIT_IDS,
    outbox: searched.outbox - LATE_COMMIT_IDS,
  };
  try {
    await retryDeadlock(async () =>
      scrubStoredPerson(deps.db, publicId, await findStoredPerson(deps.db, publicId, after)),
    );
  } catch (err) {
    logger.error({ err, userId }, 'account erase: scrub of late notifications failed');
  }
}

async function storedPerson(db: AppDeps['db'], userId: number): Promise<StoredPerson | null> {
  const [u] = await db.select({ publicId: users.publicId }).from(users).where(eq(users.id, userId));
  return u ? findStoredPerson(db, u.publicId) : null;
}

async function lockLiveAccount(tx: Tx, userId: number): Promise<typeof users.$inferSelect> {
  const [u] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
  if (!u || u.status === 'deleted') throw new AppError(401, 'UNAUTHENTICATED');
  return u;
}

async function lockBannedAccount(
  tx: Tx,
  access: BannedAccountAccess,
): Promise<typeof users.$inferSelect> {
  const [u] = await tx.select().from(users).where(eq(users.id, access.userId)).for('update');
  if (!u || !u.isBanned || u.status === 'pending' || isErased(u)) {
    throw new AppError(404, 'NOT_FOUND');
  }
  await access.guard(tx, u);
  return u;
}

/**
 * Межі людини в її заявках і відповіді майстрів на них (можуть їх цитувати). Заявка від цього не
 * «оновлена».
 */
async function eraseApplicationLimits(tx: Tx, userId: number): Promise<void> {
  // Спершу X на заявки: відповідь майстра, що саме пишеться, дочекаємось і видалимо.
  await tx
    .update(gameApplications)
    .set({ constraints: [], updatedAt: sql`${gameApplications.updatedAt}` })
    .where(eq(gameApplications.userId, userId));
  // За id, а не підзапитом: той міг би пройти всю таблицю й заблокувати чужі рядки.
  const own = await tx
    .select({ id: gameApplications.id })
    .from(gameApplications)
    .where(eq(gameApplications.userId, userId))
    .for('update');
  if (own.length === 0) return;
  await tx.delete(applicationConstraintResponses).where(
    inArray(
      applicationConstraintResponses.applicationId,
      own.map((a) => a.id),
    ),
  );
}

/**
 * Особисте, що бачить лише сама людина, і способи входу (з надгробками, зі станом бану). Решта
 * (заявки без меж, членства, присутність, оцінки, голоси, скарги, санкції, журнали) — історія інших і
 * модерації: лишається прив'язаною до безіменного рядка.
 */
async function erasePersonalData(
  tx: Tx,
  pepper: string,
  u: Pick<typeof users.$inferSelect, 'id' | 'isBanned'>,
): Promise<void> {
  const userId = u.id;
  const identities = await tx
    .select()
    .from(authIdentities)
    .where(eq(authIdentities.userId, userId));
  for (const i of identities) await upsertTombstone(tx, pepper, userId, u.isBanned, i);
  for (const t of [
    authIdentities,
    userProfiles,
    hiddenProfileGames,
    achievementSettings,
    userAchievements,
    playAgain,
    playerRequests,
    gameInvites,
    replacementInvites,
    availabilitySlots,
    availabilityBusySlots,
    availabilityBusyDates,
    availabilityDays,
    gameRolls,
    userSettings,
    notificationPrefs,
    // Разом із рядками черги Telegram (FK CASCADE) — у них id чату.
    notifications,
    entityViews,
    savedSearches,
    legalAcceptances,
  ] as const) {
    await tx.delete(t).where(eq(t.userId, userId));
  }
  await deleteCalendarImportTx(tx, userId);
  await anonymiseTextAlerts(tx, userId);
  await tx.delete(gmBlacklist).where(eq(gmBlacklist.gmUserId, userId));
  await eraseApplicationLimits(tx, userId);
  // Приватні нотатки бачить лише автор; спільні нотатки гри — її історія.
  await tx.delete(notes).where(and(eq(notes.userId, userId), ne(notes.scope, 'game_shared')));
}
