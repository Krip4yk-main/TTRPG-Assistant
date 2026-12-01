import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  GAME_TEXT_FIELDS,
  type TextAlertField,
  type TextAlertReason,
  type TextAlertSource,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { retryDeadlock } from '../db/errors.js';
import {
  games,
  playerRequests,
  ratings,
  textAlerts,
  userProfiles,
  users,
} from '../db/schema/index.js';
import { logger } from '../lib/logger.js';
import { checkField, gameTexts, joinParts, snapshot, textHash, type Parts } from './texts.js';

/** Що звірити: автор, сутність і змінені поля. */
export interface AlertTarget {
  userId: number;
  source: TextAlertSource;
  entityId: number;
  fields: readonly TextAlertField[];
}

/** Опис профілю, який бачать інші (схований — не публічний). */
export const publicBio = (p: { bio: string | null; privacy: { bio?: boolean } }): string | null =>
  p.privacy.bio !== false ? p.bio : null;

/** Порівняння причин: JSON у MySQL не зберігає порядку ключів. */
const reasonsKey = (rs: TextAlertReason[]): string =>
  JSON.stringify(rs.map((r) => [r.category, r.match]));

type Texts = Partial<Record<TextAlertField, Parts>>;

/**
 * Публічні тексти сутності, які зараз у БД (FOR SHARE: паралельна зміна чи приховування або вже
 * видні, або зачекають); `null` — публічної сутності автора немає (зокрема гра — чернетка).
 */
async function currentTexts(tx: Tx, t: AlertTarget): Promise<Texts | null> {
  const one = (s: string | null | undefined): Parts => (s ? [s] : []);
  switch (t.source) {
    case 'nickname': {
      const [u] = await tx
        .select({ nickname: users.nickname })
        .from(users)
        .where(eq(users.id, t.entityId))
        .for('share');
      return u ? { nickname: one(u.nickname) } : null;
    }
    case 'profile': {
      const [p] = await tx
        .select({ bio: userProfiles.bio, privacy: userProfiles.privacy })
        .from(userProfiles)
        .where(eq(userProfiles.userId, t.entityId))
        .for('share');
      const [r] = await tx
        .select({ about: playerRequests.about })
        .from(playerRequests)
        .where(eq(playerRequests.userId, t.entityId))
        .for('share');
      return { bio: one(p ? publicBio(p) : null), looking: one(r?.about) };
    }
    case 'game': {
      const [g] = await tx
        .select()
        .from(games)
        .where(and(eq(games.id, t.entityId), eq(games.gmUserId, t.userId)))
        .for('share');
      return g?.publishedAt ? gameTexts(g) : null;
    }
    case 'rating': {
      const [r] = await tx
        .select({ comment: ratings.comment, moderated: ratings.moderated })
        .from(ratings)
        .where(and(eq(ratings.id, t.entityId), eq(ratings.raterId, t.userId)))
        .for('share');
      return r ? { comment: one(r.moderated === 'none' ? r.comment : null) } : null;
    }
  }
}

/**
 * Приводить тривоги зазначених полів до тексту, який ЗАРАЗ у БД (а не в запиті: паралельні
 * збереження сходяться до останнього). Інші тексти поля й той самий, що вже за правилами (словник
 * пом'якшено), — `superseded_at`; підозрілий — нова тривога (чи та сама з оновленими причинами;
 * якщо текст повернувся, позначки автора й «хибна тривога» діють далі, а «розглянуто»
 * відкривається знову). Чернетка гри тривог не створює. Рядок автора під X-блокуванням: записи
 * одного автора йдуть по черзі, а видалений чи стертий автор нічого не пише. Порядок блокувань —
 * як у видаленні акаунта: гра → `users` → решта. Повертає, скільки тривог створено чи відкрито знову.
 */
export async function reconcileTextAlerts(db: Db, t: AlertTarget): Promise<number> {
  if (t.fields.length === 0) return 0;
  return retryDeadlock(() =>
    db.transaction(async (tx) => {
      const game = t.source === 'game' ? await currentTexts(tx, t) : null;
      const [u] = await tx
        .select({ status: users.status })
        .from(users)
        .where(eq(users.id, t.userId))
        .for('update');
      if (u?.status !== 'active') return 0;
      const texts = t.source === 'game' ? game : await currentTexts(tx, t);
      if (!texts) return 0;
      const known = await tx
        .select({
          id: textAlerts.id,
          field: textAlerts.field,
          hash: textAlerts.textHash,
          supersededAt: textAlerts.supersededAt,
          adminState: textAlerts.adminState,
          reasons: textAlerts.reasons,
        })
        .from(textAlerts)
        .where(
          and(
            eq(textAlerts.source, t.source),
            eq(textAlerts.entityId, t.entityId),
            inArray(textAlerts.field, [...t.fields]),
          ),
        );
      const now = new Date();
      const gone: number[] = [];
      let raised = 0;
      for (const field of new Set(t.fields)) {
        const p = texts[field] ?? [];
        const text = joinParts(p);
        const hash = text === '' ? null : textHash(text);
        const rows = known.filter((r) => r.field === field);
        const { verdict, reasons } = checkField(field, p);
        const current = verdict === 'ok' ? null : hash;
        gone.push(...rows.filter((r) => !r.supersededAt && r.hash !== current).map((r) => r.id));
        if (current === null) continue;
        const same = rows.find((r) => r.hash === current);
        if (!same) {
          await tx.insert(textAlerts).values({
            userId: t.userId,
            source: t.source,
            entityId: t.entityId,
            field,
            text: snapshot(text),
            textHash: current,
            reasons,
            ...(t.source === 'game' ? await falseAlarmOf(tx, t.userId, field, current) : {}),
          });
          raised++;
        } else if (same.supersededAt) {
          await tx
            .update(textAlerts)
            .set({
              supersededAt: null,
              reasons,
              ...(same.adminState === 'handled'
                ? { adminState: 'open' as const, adminBy: null, adminAt: null }
                : {}),
            })
            .where(eq(textAlerts.id, same.id));
          raised++;
        } else if (reasonsKey(same.reasons) !== reasonsKey(reasons)) {
          await tx.update(textAlerts).set({ reasons }).where(eq(textAlerts.id, same.id));
        }
      }
      if (gone.length) {
        await tx
          .update(textAlerts)
          .set({ supersededAt: now })
          .where(and(inArray(textAlerts.id, gone), isNull(textAlerts.supersededAt)));
      }
      return raised;
    }),
  );
}

/** «Хибна тривога» адміністрації за той самий текст того самого поля в іншій грі автора (копія). */
async function falseAlarmOf(tx: Tx, userId: number, field: TextAlertField, hash: string) {
  const [known] = await tx
    .select({ adminBy: textAlerts.adminBy, adminAt: textAlerts.adminAt })
    .from(textAlerts)
    .where(
      and(
        eq(textAlerts.userId, userId),
        eq(textAlerts.source, 'game'),
        eq(textAlerts.field, field),
        eq(textAlerts.textHash, hash),
        eq(textAlerts.adminState, 'false_alarm'),
      ),
    )
    .limit(1);
  return known ? { ...known, adminState: 'false_alarm' as const } : {};
}

/** Код помилки БД без повідомлення: текст запиту drizzle містить значення (сам текст). */
export function dbErrorCode(err: unknown): string {
  for (let e: unknown = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const { code } = e as { code?: unknown };
    if (typeof code === 'string') return code;
  }
  return err instanceof Error ? err.name : 'unknown';
}

/** `reconcileTextAlerts` після коміту: збій лише в журнал (без текстів), запит не падає. */
export async function syncTextAlerts(deps: Pick<AppDeps, 'db'>, t: AlertTarget): Promise<void> {
  try {
    await reconcileTextAlerts(deps.db, t);
  } catch (err) {
    logger.error(
      { source: t.source, entityId: t.entityId, code: dbErrorCode(err) },
      'text alerts: sync failed',
    );
  }
}

/** Тривоги за ніком автора. */
export const nicknameTarget = (userId: number): AlertTarget => ({
  userId,
  source: 'nickname',
  entityId: userId,
  fields: ['nickname'],
});

/** Тривоги за описом профілю. */
export const profileTarget = (userId: number): AlertTarget => ({
  userId,
  source: 'profile',
  entityId: userId,
  fields: ['bio'],
});

/** Тривоги за текстом запиту «Шукаю гру». */
export const lookingTarget = (userId: number): AlertTarget => ({
  userId,
  source: 'profile',
  entityId: userId,
  fields: ['looking'],
});

/** Тривоги за всіма текстами гри (публікація). */
export const wholeGameTarget = (userId: number, gameId: number): AlertTarget => ({
  userId,
  source: 'game',
  entityId: gameId,
  fields: GAME_TEXT_FIELDS,
});

/** Текст прибрано з публічного модерацією: тривоги сутності — в минуле. */
export async function supersedeTextAlerts(
  db: Db | Tx,
  source: TextAlertSource,
  entityId: number,
): Promise<void> {
  await db
    .update(textAlerts)
    .set({ supersededAt: new Date() })
    .where(
      and(
        eq(textAlerts.source, source),
        eq(textAlerts.entityId, entityId),
        isNull(textAlerts.supersededAt),
      ),
    );
}

const SWEEP_BATCH = 500;

const ANONYMOUS = {
  userId: null,
  entityId: 0,
  text: '',
  reasons: [],
  // Хеш короткого ніка підбирається: замість нього — унікальна заглушка.
  textHash: sql`SHA2(CONCAT('erased:', ${textAlerts.id}), 256)`,
};

/** «Стерти назавжди»: без автора, тексту, причин і посилання на сутність; сам запис лишається. */
export async function anonymiseTextAlerts(tx: Tx, userId: number): Promise<void> {
  await tx.update(textAlerts).set(ANONYMOUS).where(eq(textAlerts.userId, userId));
}

/**
 * Те саме для вже стертих акаунтів (щоденна задача): під час оновлення акаунт міг стерти
 * попередній образ, який про `text_alerts` не знає.
 */
export async function anonymiseErasedAuthors(deps: Pick<AppDeps, 'db'>): Promise<number> {
  const rows = await deps.db
    .select({ id: textAlerts.id })
    .from(textAlerts)
    .innerJoin(users, eq(users.id, textAlerts.userId))
    .where(
      and(eq(users.status, 'deleted'), isNull(users.birthDate), isNull(users.deletedNickname)),
    );
  for (let i = 0; i < rows.length; i += SWEEP_BATCH) {
    const part = rows.slice(i, i + SWEEP_BATCH).map((r) => r.id);
    await retryDeadlock(async () => {
      await deps.db.update(textAlerts).set(ANONYMOUS).where(inArray(textAlerts.id, part));
    });
  }
  return rows.length;
}
