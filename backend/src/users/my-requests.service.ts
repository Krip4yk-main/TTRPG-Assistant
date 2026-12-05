import { count, desc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import type { MyComplaintDto, MyRequestsDto, MyTesterReportDto } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { complaints, games, sanctionAppeals, testerReports, users } from '../db/schema/index.js';

/** Скільки звернень показуємо (новіші першими) — вистачає з запасом. */
export const MY_REQUESTS_LIMIT = 200;

const target = alias(users, 'request_target');

/**
 * «Мої звернення» (План 63, `GET /api/me/requests`): свої скарги й відгуки про сайт, новіші
 * першими. Приватність: лише статус рішення (без санкції, її виду й строку) і без того, хто
 * розглядав чи відповідав; ціль скарги — як її бачить будь-хто (видалений акаунт — без ніка).
 */
export async function myRequests(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
): Promise<MyRequestsDto> {
  const cs = await deps.db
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
    .where(eq(complaints.reporterId, userId))
    .orderBy(desc(complaints.id))
    .limit(MY_REQUESTS_LIMIT);
  const trs = await deps.db
    .select()
    .from(testerReports)
    .where(eq(testerReports.reporterId, userId))
    .orderBy(desc(testerReports.id))
    .limit(MY_REQUESTS_LIMIT);
  const [appeals] = await deps.db
    .select({ n: count() })
    .from(sanctionAppeals)
    .where(eq(sanctionAppeals.userId, userId));
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return {
    complaints: cs.map((r): MyComplaintDto => ({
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
    testerReports: trs.map((t): MyTesterReportDto => ({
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
    appealsCount: appeals?.n ?? 0,
  };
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
