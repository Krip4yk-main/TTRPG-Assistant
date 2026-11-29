import {
  and,
  count,
  desc,
  eq,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  inArray,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import {
  textAlertActionSchema,
  textAlertsQuerySchema,
  textCheckSchema,
  type AdminPageDto,
  type AdminTextAlertDto,
  type MyTextAlertDto,
  type TextAlertAction,
  type TextAlertState,
  type TextCheckDto,
} from '@nri/shared';
import { checkPublicText } from '@nri/shared/text-guard';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { retryDeadlock } from '../db/errors.js';
import { games, ratings, textAlerts, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { visibleTargetRoles, type StaffViewer } from '../moderation/complaints.service.js';
import { writeLog } from '../moderation/log.js';
import { assertCan, hasRole, type Role } from '../moderation/permissions.js';
import { actorRole } from '../moderation/sanctions.service.js';

type DbLike = Db | Tx;

/** Найбільше попереджень у відповіді автору. */
const MY_LIMIT = 100;

const authorU = alias(users, 'text_alert_author');
const adminU = alias(users, 'text_alert_admin');

/** Гра тривоги: сама гра або гра відгуку (запит має приєднати `ratings` раніше). */
const alertGame = or(
  and(eq(textAlerts.source, 'game'), eq(games.id, textAlerts.entityId)),
  eq(games.id, ratings.gameId),
);
const alertRating = and(eq(textAlerts.source, 'rating'), eq(ratings.id, textAlerts.entityId));

// ---------- автор ----------

/** Чинні попередження автора: текст на місці, не «хибна тривога» ні для нього, ні для адміністрації. */
export async function listMyTextAlerts(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
): Promise<{ items: MyTextAlertDto[] }> {
  const rows = await deps.db
    .select({ a: textAlerts, game: { id: games.id, title: games.title } })
    .from(textAlerts)
    .leftJoin(ratings, alertRating)
    .leftJoin(games, alertGame)
    .where(
      and(
        eq(textAlerts.userId, userId),
        isNull(textAlerts.supersededAt),
        isNull(textAlerts.userFalseAt),
        ne(textAlerts.adminState, 'false_alarm'),
      ),
    )
    .orderBy(desc(textAlerts.id))
    .limit(MY_LIMIT);
  return {
    items: rows.map(({ a, game }) => ({
      id: a.id,
      source: a.source,
      field: a.field,
      cause: a.reasons.some((r) => r.category !== 'russian') ? 'rules' : 'language',
      game,
      text: a.text,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}

/** «Хибна тривога» автора: лише його позначка, у черзі адміністрації тривога лишається. */
export async function markMyFalseAlarm(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  id: number,
): Promise<void> {
  const own = and(eq(textAlerts.id, id), eq(textAlerts.userId, userId));
  const [a] = await deps.db.select({ id: textAlerts.id }).from(textAlerts).where(own);
  if (!a) throw new AppError(404, 'NOT_FOUND');
  await deps.db
    .update(textAlerts)
    .set({ userFalseAt: new Date() })
    .where(and(own, isNull(textAlerts.userFalseAt)));
}

/** Перевірка особистого тексту: нічого не зберігає й не пише в журнал. */
export function checkPrivateText(body: unknown): TextCheckDto {
  const { text } = textCheckSchema.parse(body);
  return { suspect: checkPublicText(text).verdict !== 'ok' };
}

// ---------- персонал ----------

/**
 * Відкрита для переглядача: текст на місці, автор активний (видалений повернеться разом із
 * тривогою) і не він сам. Решта — історія. Запит має приєднати `authorU`.
 */
const openWhere = (viewer: StaffViewer) =>
  and(
    eq(textAlerts.adminState, 'open'),
    ne(textAlerts.entityId, 0),
    isNull(textAlerts.supersededAt),
    eq(sql`COALESCE(${authorU.status}, 'deleted')`, 'active'),
    ne(sql`COALESCE(${textAlerts.userId}, 0)`, viewer.userId),
  );

/**
 * Видимість — як у скарг: за роллю автора (стертий чи видалений — як користувач); тривоги про
 * відгук на самого переглядача приховано (анонімність оцінювача), як і будь-що про неопубліковану
 * гру. Запит має приєднати `authorU`, `ratings` і `games`.
 */
function visibleWhere(viewer: StaffViewer): SQL | undefined {
  const roles = visibleTargetRoles(viewer.role);
  if (roles.length === 0) return sql`FALSE`;
  return and(
    inArray(sql`COALESCE(${authorU.role}, 'user')`, roles),
    or(isNull(ratings.id), ne(ratings.rateeId, viewer.userId)),
    or(isNull(games.id), isNotNull(games.publishedAt)),
  );
}

function baseQuery(db: DbLike) {
  return db
    .select({
      a: textAlerts,
      author: { publicId: authorU.publicId, nickname: authorU.nickname, role: authorU.role },
      admin: { publicId: adminU.publicId, nickname: adminU.nickname, role: adminU.role },
      game: { id: games.id, title: games.title },
      moderated: ratings.moderated,
    })
    .from(textAlerts)
    .leftJoin(authorU, eq(authorU.id, textAlerts.userId))
    .leftJoin(adminU, eq(adminU.id, textAlerts.adminBy))
    .leftJoin(ratings, alertRating)
    .leftJoin(games, alertGame);
}

type Row = Awaited<ReturnType<ReturnType<typeof baseQuery>['execute']>>[number];

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function toDto({ a, author, admin, game, moderated }: Row, viewer: StaffViewer): AdminTextAlertDto {
  // Прихований модерацією текст відгуку бачать лише адмін+ (як у журналі).
  const hidden = moderated !== null && moderated !== 'none' && !hasRole(viewer.role, 'admin');
  return {
    id: a.id,
    source: a.source,
    field: a.field,
    author,
    game,
    text: hidden ? '' : a.text,
    reasons: hidden ? [] : a.reasons,
    erased: a.entityId === 0,
    own: a.userId === viewer.userId,
    userFalseAt: iso(a.userFalseAt),
    state: a.adminState,
    decidedBy: admin,
    decidedAt: iso(a.adminAt),
    supersededAt: iso(a.supersededAt),
    createdAt: a.createdAt.toISOString(),
  };
}

/** `GET /api/admin/text-alerts?state=open|history&cursor=&limit=` — новіші першими. */
export async function listTextAlerts(
  deps: Pick<AppDeps, 'db'>,
  viewer: StaffViewer,
  query: unknown,
): Promise<AdminPageDto<AdminTextAlertDto>> {
  assertCan(viewer.role, 'texts.review');
  const { state, cursor, limit } = textAlertsQuerySchema.parse(query);
  const rows = await baseQuery(deps.db)
    .where(
      and(
        visibleWhere(viewer),
        state === 'open' ? openWhere(viewer) : sql`NOT (${openWhere(viewer)})`,
        cursor !== undefined ? lt(textAlerts.id, cursor) : undefined,
      ),
    )
    .orderBy(desc(textAlerts.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => toDto(r, viewer)),
    nextCursor: rows.length > limit ? page[page.length - 1]!.a.id : null,
  };
}

/** Відкриті тривоги, які переглядач може розглянути (щоденне зведення). */
export async function countOpenTextAlerts(db: DbLike, viewer: StaffViewer): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(textAlerts)
    .leftJoin(authorU, eq(authorU.id, textAlerts.userId))
    .leftJoin(ratings, alertRating)
    .leftJoin(games, alertGame)
    .where(and(openWhere(viewer), visibleWhere(viewer)));
  return r?.n ?? 0;
}

const NEXT: Record<TextAlertAction, { from: readonly TextAlertState[]; to: TextAlertState }> = {
  false_alarm: { from: ['open'], to: 'false_alarm' },
  handled: { from: ['open'], to: 'handled' },
  reopen: { from: ['false_alarm', 'handled'], to: 'open' },
};

/**
 * `POST /api/admin/text-alerts/:id {action}`. Невидима для ролі, стерта чи відсутня → 404; своя →
 * 403; стан уже інший (хтось випередив) або текст змінено → 409 `TEXT_ALERT_RESOLVED`. Журнал — без тексту.
 */
export async function decideTextAlert(
  deps: Pick<AppDeps, 'db'>,
  viewer: StaffViewer,
  id: number,
  body: unknown,
): Promise<AdminTextAlertDto> {
  assertCan(viewer.role, 'texts.review');
  const { action } = textAlertActionSchema.parse(body);
  return retryDeadlock(() =>
    deps.db.transaction(async (tx) => {
      const [a] = await tx.select().from(textAlerts).where(eq(textAlerts.id, id)).for('update');
      if (!a || a.entityId === 0) throw new AppError(404, 'NOT_FOUND');
      // Роль діяча — з БД (кеш сесії живе до 5 хв після зміни ролі).
      const role: Role = await actorRole(tx, viewer.userId);
      assertCan(role, 'texts.review');
      const actor = { userId: viewer.userId, role };
      const [seen] = await baseQuery(tx).where(and(eq(textAlerts.id, id), visibleWhere(actor)));
      if (!seen) throw new AppError(404, 'NOT_FOUND');
      if (a.userId === viewer.userId) throw new AppError(403, 'MODERATION_FORBIDDEN');
      const { from, to } = NEXT[action];
      if (a.supersededAt || !from.includes(a.adminState))
        throw new AppError(409, 'TEXT_ALERT_RESOLVED');
      const reopen = action === 'reopen';
      await tx
        .update(textAlerts)
        .set({
          adminState: to,
          adminBy: reopen ? null : viewer.userId,
          adminAt: reopen ? null : new Date(),
        })
        .where(eq(textAlerts.id, id));
      await writeLog(tx, {
        actorId: viewer.userId,
        action: `text_alert.${action}`,
        targetType: 'text_alert',
        targetId: id,
        meta: { source: a.source, field: a.field },
      });
      const [fresh] = await baseQuery(tx).where(eq(textAlerts.id, id));
      return toDto(fresh!, actor);
    }),
  );
}
