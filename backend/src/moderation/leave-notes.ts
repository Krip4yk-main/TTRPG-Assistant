import { and, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { AdminLeaveNoteDto } from '@nri/shared';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { gameMembers, games, users } from '../db/schema/index.js';
import { visibleTargetRoles, type StaffViewer } from './complaints.service.js';

/** Скільки останніх пояснень показує картка користувача. */
export const LEAVE_NOTES_LIMIT = 50;

/**
 * Пояснення людини «для адміністрації» при виходах з ігор, новіші першими (порожнє — пояснення
 * для майстра, як обіцяє форма виходу). Межі картки (роль самої людини) перевіряє викликач.
 *
 * Пояснення часто про майстра, тож діє й правило скарг на гру: майстер має бути видимої
 * переглядачу ролі, а персонал, що сам веде цю гру, тексту не бачить (зокрема власник).
 */
export async function leaveNotesOf(
  db: Db | Tx,
  viewer: StaffViewer,
  userId: number,
): Promise<AdminLeaveNoteDto[]> {
  const note = sql<
    string | null
  >`COALESCE(${gameMembers.leaveNoteAdmin}, ${gameMembers.leaveNoteGm})`;
  const rows = await db
    .select({
      id: gameMembers.id,
      gameId: games.id,
      title: games.title,
      leftAt: gameMembers.leftAt,
      note,
    })
    .from(gameMembers)
    .innerJoin(games, eq(games.id, gameMembers.gameId))
    .innerJoin(users, eq(users.id, games.gmUserId))
    .where(
      and(
        eq(gameMembers.userId, userId),
        eq(gameMembers.leftReason, 'left'),
        isNotNull(gameMembers.leftAt),
        isNotNull(note),
        ne(games.gmUserId, viewer.userId),
        inArray(users.role, visibleTargetRoles(viewer.role)),
      ),
    )
    .orderBy(desc(gameMembers.leftAt), desc(gameMembers.id))
    .limit(LEAVE_NOTES_LIMIT);
  return rows.map((r) => ({
    id: r.id,
    game: { id: r.gameId, title: r.title },
    leftAt: r.leftAt!.toISOString(),
    note: r.note!,
  }));
}
