import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { GAME_TEXT_FIELDS, type TextAlertField, type TextAlertSource } from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { retryDeadlock } from '../db/errors.js';
import { games, ratings, textAlerts, userProfiles, users } from '../db/schema/index.js';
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

type Texts = Partial<Record<TextAlertField, Parts>>;

/** Публічні тексти сутності, які зараз у БД; `null` — її (або такої для автора) немає. */
async function currentTexts(tx: Tx, t: AlertTarget): Promise<Texts | null> {
  const one = (s: string | null | undefined): Parts => (s ? [s] : []);
  switch (t.source) {
    case 'nickname': {
      const [u] = await tx
        .select({ nickname: users.nickname })
        .from(users)
        .where(eq(users.id, t.entityId));
      return u ? { nickname: one(u.nickname) } : null;
    }
    case 'profile': {
      const [p] = await tx
        .select({ bio: userProfiles.bio, privacy: userProfiles.privacy })
        .from(userProfiles)
        .where(eq(userProfiles.userId, t.entityId));
      return { bio: one(p ? publicBio(p) : null) };
    }
    case 'game': {
      const [g] = await tx
        .select()
        .from(games)
        .where(and(eq(games.id, t.entityId), eq(games.gmUserId, t.userId)));
      return g ? gameTexts(g) : null;
    }
    case 'rating': {
      const [r] = await tx
        .select({ comment: ratings.comment, moderated: ratings.moderated })
        .from(ratings)
        .where(and(eq(ratings.id, t.entityId), eq(ratings.raterId, t.userId)));
      return r ? { comment: one(r.moderated === 'none' ? r.comment : null) } : null;
    }
  }
}

/**
 * Приводить тривоги зазначених полів до тексту, який ЗАРАЗ у БД (а не в запиті: паралельні
 * збереження сходяться до останнього). Інші тексти поля — `superseded_at`; підозрілий — нова
 * тривога (чи та сама, якщо текст повернувся: позначки автора й «хибна тривога» діють далі, а
 * «розглянуто» відкривається знову). Не `ok` — тривога, зокрема `block` у чернетці. Рядок
 * автора під X-блокуванням: записи одного автора йдуть по черзі, а видалений чи стертий автор
 * нічого не пише. Повертає, скільки тривог створено чи відкрито знову.
 */
export async function reconcileTextAlerts(db: Db, t: AlertTarget): Promise<number> {
  if (t.fields.length === 0) return 0;
  return retryDeadlock(() =>
    db.transaction(async (tx) => {
      const [u] = await tx
        .select({ status: users.status })
        .from(users)
        .where(eq(users.id, t.userId))
        .for('update');
      if (u?.status !== 'active') return 0;
      const texts = await currentTexts(tx, t);
      if (!texts) return 0;
      const known = await tx
        .select({
          id: textAlerts.id,
          field: textAlerts.field,
          hash: textAlerts.textHash,
          supersededAt: textAlerts.supersededAt,
          adminState: textAlerts.adminState,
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
        gone.push(...rows.filter((r) => !r.supersededAt && r.hash !== hash).map((r) => r.id));
        if (hash === null) continue;
        const { verdict, reasons } = checkField(field, p);
        if (verdict === 'ok') continue;
        const same = rows.find((r) => r.hash === hash);
        if (!same) {
          await tx.insert(textAlerts).values({
            userId: t.userId,
            source: t.source,
            entityId: t.entityId,
            field,
            text: snapshot(text),
            textHash: hash,
            reasons,
          });
          raised++;
        } else if (same.supersededAt) {
          await tx
            .update(textAlerts)
            .set({
              supersededAt: null,
              ...(same.adminState === 'handled'
                ? { adminState: 'open' as const, adminBy: null, adminAt: null }
                : {}),
            })
            .where(eq(textAlerts.id, same.id));
          raised++;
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

/** Тривоги за всіма текстами гри (публікація). */
export const wholeGameTarget = (userId: number, gameId: number): AlertTarget => ({
  userId,
  source: 'game',
  entityId: gameId,
  fields: GAME_TEXT_FIELDS,
});

/** Текст прибрано з публічного не автором (модерація, похідний нік): тривоги сутності — в минуле. */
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
  const erased = deps.db
    .select({ id: users.id })
    .from(users)
    .where(
      and(eq(users.status, 'deleted'), isNull(users.birthDate), isNull(users.deletedNickname)),
    );
  const [res] = await deps.db
    .update(textAlerts)
    .set(ANONYMOUS)
    .where(and(ne(textAlerts.entityId, 0), inArray(textAlerts.userId, erased)));
  return res.affectedRows;
}
