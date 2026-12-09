import { and, count, desc, eq, lt } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import {
  MY_REQUESTS_PAGE,
  myRequestsPageQuerySchema,
  type MyComplaintDto,
  type MyRequestsDto,
  type MyRequestsPageDto,
  type MyTesterReportDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { complaints, games, sanctionAppeals, testerReports, users } from '../db/schema/index.js';

type Deps = Pick<AppDeps, 'db'>;

const target = alias(users, 'request_target');
const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Сторінка: на один запис більше — щоб знати, чи є далі. */
function page<T extends { id: number }>(rows: T[]): { rows: T[]; next: number | null } {
  const more = rows.length > MY_REQUESTS_PAGE;
  if (more) rows.pop();
  return { rows, next: more ? rows.at(-1)!.id : null };
}

async function complaintsPage(deps: Deps, userId: number, before?: number) {
  const rows = await deps.db
    .select({
      c: complaints,
      targetPublicId: target.publicId,
      targetNickname: target.nickname,
      targetStatus: target.status,
      gameTitle: games.title,
    })
    .from(complaints)
    .leftJoin(target, eq(target.id, complaints.targetUserId))
    .leftJoin(games, eq(games.id, complaints.targetGameId))
    .where(
      and(
        eq(complaints.reporterId, userId),
        before === undefined ? undefined : lt(complaints.id, before),
      ),
    )
    .orderBy(desc(complaints.id))
    .limit(MY_REQUESTS_PAGE + 1);
  const { rows: kept, next } = page(rows.map((r) => ({ ...r, id: r.c.id })));
  return {
    next,
    items: kept.map((r): MyComplaintDto => ({
      id: r.c.id,
      reason: r.c.reason,
      message: r.c.message,
      status: r.c.status,
      targetUser:
        r.c.targetUserId !== null && r.targetPublicId
          ? {
              publicId: r.targetPublicId,
              nickname: r.targetStatus === 'deleted' ? null : r.targetNickname,
            }
          : null,
      targetGame:
        r.c.targetGameId !== null ? { id: r.c.targetGameId, title: r.gameTitle ?? null } : null,
      reply: r.c.reply,
      repliedAt: iso(r.c.repliedAt),
      resolvedAt: iso(r.c.resolvedAt),
      createdAt: r.c.createdAt.toISOString(),
    })),
  };
}

async function testerReportsPage(deps: Deps, userId: number, before?: number) {
  const rows = await deps.db
    .select()
    .from(testerReports)
    .where(
      and(
        eq(testerReports.reporterId, userId),
        before === undefined ? undefined : lt(testerReports.id, before),
      ),
    )
    .orderBy(desc(testerReports.id))
    .limit(MY_REQUESTS_PAGE + 1);
  const { rows: kept, next } = page(rows);
  return {
    next,
    items: kept.map((t): MyTesterReportDto => ({
      id: t.id,
      kind: t.kind,
      text: t.text,
      pageUrl: t.pageUrl,
      status: t.status,
      reply: t.reply,
      repliedAt: iso(t.repliedAt),
      processedAt: iso(t.processedAt),
      createdAt: t.createdAt.toISOString(),
    })),
  };
}

/**
 * «Мої звернення» (План 63, `GET /api/me/requests`): свої скарги й відгуки про сайт, новіші
 * першими — перша сторінка кожного виду, далі довантаження (План 77). Приватність: лише статус
 * рішення (без санкції, її виду й строку) і без того, хто розглядав чи відповідав; ціль скарги —
 * як її бачить будь-хто (видалений акаунт — без ніка).
 */
export async function myRequests(deps: Deps, userId: number): Promise<MyRequestsDto> {
  const [cs, trs, [cTotal], [tTotal], [appeals]] = await Promise.all([
    complaintsPage(deps, userId),
    testerReportsPage(deps, userId),
    deps.db.select({ n: count() }).from(complaints).where(eq(complaints.reporterId, userId)),
    deps.db.select({ n: count() }).from(testerReports).where(eq(testerReports.reporterId, userId)),
    deps.db.select({ n: count() }).from(sanctionAppeals).where(eq(sanctionAppeals.userId, userId)),
  ]);
  return {
    complaints: cs.items,
    ...(cs.next !== null ? { complaintsMore: cs.next } : {}),
    complaintsTotal: cTotal?.n ?? 0,
    testerReports: trs.items,
    ...(trs.next !== null ? { testerReportsMore: trs.next } : {}),
    testerReportsTotal: tTotal?.n ?? 0,
    appealsCount: appeals?.n ?? 0,
  };
}

/** Наступна сторінка власних скарг — старіші за `before`. */
export async function myComplaintsPage(
  deps: Deps,
  userId: number,
  query: unknown,
): Promise<MyRequestsPageDto<MyComplaintDto>> {
  const { before } = myRequestsPageQuerySchema.parse(query);
  const { items, next } = await complaintsPage(deps, userId, before);
  return { items, nextCursor: next };
}

/** Наступна сторінка власних відгуків про сайт — старіші за `before`. */
export async function myTesterReportsPage(
  deps: Deps,
  userId: number,
  query: unknown,
): Promise<MyRequestsPageDto<MyTesterReportDto>> {
  const { before } = myRequestsPageQuerySchema.parse(query);
  const { items, next } = await testerReportsPage(deps, userId, before);
  return { items, nextCursor: next };
}

/** Чи людина хоч раз подавала скаргу чи відгук про сайт (пункт меню «Мої звернення»). */
export async function hasRequests(db: AppDeps['db'], userId: number): Promise<boolean> {
  const [c] = await db
    .select({ id: complaints.id })
    .from(complaints)
    .where(eq(complaints.reporterId, userId))
    .limit(1);
  if (c) return true;
  const [t] = await db
    .select({ id: testerReports.id })
    .from(testerReports)
    .where(eq(testerReports.reporterId, userId))
    .limit(1);
  return !!t;
}
