import { Router } from 'express';
import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import {
  guestReportInputSchema,
  guestReportProcessSchema,
  guestReportsQuerySchema,
  stripReportUrlSecrets,
  URGENT_COMPLAINT_REASONS,
  type AdminPageDto,
  type ComplaintReason,
  type GuestReportDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import { requireAuth } from '../auth/session.middleware.js';
import { guestReports, users } from '../db/schema/index.js';
import { gameId as numericId } from '../games/games.routes.js';
import { AppError } from '../http/errors.js';
import {
  createNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { writeLog } from './log.js';
import { assertCan, requireStaff, type Role } from './permissions.js';
import { actorRole } from './sanctions.service.js';

const STAFF: Role[] = ['moderator', 'admin', 'owner'];

/** Сповіщає персонал із такими ролями (активний, незабанений). */
export async function notifyStaff(
  deps: Pick<AppDeps, 'env'>,
  tx: Tx,
  roles: Role[],
  input: Pick<Parameters<typeof createNotification>[2], 'type' | 'params'>,
): Promise<NotificationRow[]> {
  if (roles.length === 0) return [];
  const staff = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.role, roles), eq(users.status, 'active'), eq(users.isBanned, false)))
    .orderBy(users.id);
  const rows: NotificationRow[] = [];
  for (const s of staff) {
    const row = await createNotification(deps, tx, {
      userId: s.id,
      ...input,
      category: 'moderation',
      entityType: null,
      entityId: null,
    });
    if (row) rows.push(row);
  }
  return rows;
}

/** `POST /api/reports` (без входу; ліміт з IP). Заповнена приманка — мовчки нічого не зберігає. */
export async function submitGuestReport(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  body: unknown,
): Promise<void> {
  const { website, ...input } = guestReportInputSchema.parse(body);
  if (website) return;
  const urgent = (URGENT_COMPLAINT_REASONS as string[]).includes(input.reason);
  const rows = await deps.db.transaction(async (tx) => {
    await tx
      .insert(guestReports)
      .values({ ...input, pageUrl: stripReportUrlSecrets(input.pageUrl).slice(0, 512) });
    return notifyStaff(
      deps,
      tx,
      STAFF,
      urgent
        ? {
            type: 'complaint.urgent',
            params: { guest: true, complaintReason: input.reason as ComplaintReason },
          }
        : { type: 'report.guest', params: {} },
    );
  });
  emitNotificationsNew(deps, rows);
}

const processorU = alias(users, 'guest_report_processor');

function baseQuery(db: AppDeps['db']) {
  return db
    .select({
      r: guestReports,
      processor: {
        publicId: processorU.publicId,
        nickname: processorU.nickname,
        role: processorU.role,
      },
    })
    .from(guestReports)
    .leftJoin(processorU, eq(processorU.id, guestReports.processedBy));
}

function toDto({
  r,
  processor,
}: Awaited<ReturnType<ReturnType<typeof baseQuery>['execute']>>[number]): GuestReportDto {
  return {
    id: r.id,
    reason: r.reason,
    pageUrl: r.pageUrl,
    message: r.message,
    contact: r.contact,
    status: r.status,
    processedBy: r.processedBy !== null && processor ? processor : null,
    processedAt: r.processedAt?.toISOString() ?? null,
    note: r.note,
    createdAt: r.createdAt.toISOString(),
  };
}

/** `GET /api/admin/reports?status=&cursor=&limit=` — новіші першими. */
export async function listGuestReports(
  deps: Pick<AppDeps, 'db'>,
  query: unknown,
): Promise<AdminPageDto<GuestReportDto>> {
  const { status, cursor, limit } = guestReportsQuerySchema.parse(query);
  const rows = await baseQuery(deps.db)
    .where(
      and(
        status ? eq(guestReports.status, status) : undefined,
        cursor !== undefined ? lt(guestReports.id, cursor) : undefined,
      ),
    )
    .orderBy(desc(guestReports.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    items: page.map(toDto),
    nextCursor: rows.length > limit ? page.at(-1)!.r.id : null,
  };
}

/** `POST /api/admin/reports/:id/process`: розглянуто (вже розглянуте — 409). */
export async function processGuestReport(
  deps: Pick<AppDeps, 'db'>,
  actorId: number,
  id: number,
  body: unknown,
): Promise<GuestReportDto> {
  const { note } = guestReportProcessSchema.parse(body ?? {});
  await deps.db.transaction(async (tx) => {
    assertCan(await actorRole(tx, actorId), 'complaints.review');
    const [r] = await tx.select().from(guestReports).where(eq(guestReports.id, id)).for('update');
    if (!r) throw new AppError(404, 'NOT_FOUND');
    if (r.status !== 'new') throw new AppError(409, 'COMPLAINT_RESOLVED');
    await tx
      .update(guestReports)
      .set({
        status: 'processed',
        processedBy: actorId,
        processedAt: new Date(),
        note: note || null,
      })
      .where(eq(guestReports.id, id));
    await writeLog(tx, {
      actorId,
      action: 'guest_report_process',
      targetType: 'guest_report',
      targetId: id,
      reason: note || null,
    });
  });
  const [row] = await baseQuery(deps.db).where(eq(guestReports.id, id));
  return toDto(row!);
}

/** Монтується на `/api/reports`. */
export function guestReportsRouter(deps: AppDeps): Router {
  const router = Router();
  router.post('/', async (req, res) => {
    await submitGuestReport(deps, req.body);
    res.status(201).json({ ok: true });
  });
  return router;
}

/** Монтується на `/api/admin/reports` (модератор+). */
export function adminGuestReportsRouter(deps: AppDeps): Router {
  const router = Router();
  router.use(requireAuth(deps), requireStaff('moderator'));
  router.get('/', async (req, res) => {
    res.json(await listGuestReports(deps, req.query));
  });
  router.post('/:id/process', async (req, res) => {
    const id = numericId((req.params as { id?: string }).id);
    res.json(await processGuestReport(deps, req.user!.userId, id, req.body));
  });
  return router;
}
