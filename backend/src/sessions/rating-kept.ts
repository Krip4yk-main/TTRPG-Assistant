import { and, eq, gt, isNull, lte, or } from 'drizzle-orm';
import type { Tx } from '../applications/applications.rules.js';
import { gameMembers, games, sessionAttendance } from '../db/schema/index.js';

export interface AttendanceRow {
  userId: number;
  present: boolean;
}

/**
 * Нові позначки присутності проведеної сесії з правом на оцінку: хто був присутній (позначкою, а
 * у ваншота без позначок — бувши учасником на момент завершення, як у `loadFacts`) і тепер
 * позначений «не був», зберігає право оцінити (`ratingKept`). Без цього майстер міг би зняти
 * позначку з гравця, що ще не оцінив, і той уже не зміг би. Уже збережене право не зникає.
 *
 * `ids` — усі, чиї позначки переписуються (їхні старі рядки буде видалено); `rows` — що записати.
 * Повертає рядки для вставки: `rows` з `ratingKept`, плюс «не був» для тих із `ids`, кого в `rows`
 * немає, але право лишається. Сесію-історію (`history_only`, оцінок немає) не чіпає.
 */
export async function withKeptRatings(
  tx: Tx,
  session: {
    id: number;
    gameId: number;
    doneAt: Date | null;
    startsAt: Date;
    historyOnly: boolean;
  },
  ids: number[],
  rows: AttendanceRow[],
): Promise<(AttendanceRow & { ratingKept: boolean })[]> {
  const plain = rows.map((r) => ({ ...r, ratingKept: false }));
  if (session.historyOnly || ids.length === 0) return plain;
  const old = await tx
    .select({
      userId: sessionAttendance.userId,
      present: sessionAttendance.present,
      ratingKept: sessionAttendance.ratingKept,
    })
    .from(sessionAttendance)
    .where(eq(sessionAttendance.sessionId, session.id));
  const kept = new Set<number>();
  if (old.length) {
    for (const o of old) if (o.present || o.ratingKept) kept.add(o.userId);
  } else {
    const [game] = await tx
      .select({ kind: games.kind })
      .from(games)
      .where(eq(games.id, session.gameId));
    if (game?.kind === 'oneshot') {
      const doneAt = session.doneAt ?? session.startsAt;
      const members = await tx
        .select({ userId: gameMembers.userId })
        .from(gameMembers)
        .where(
          and(
            eq(gameMembers.gameId, session.gameId),
            lte(gameMembers.joinedAt, doneAt),
            or(isNull(gameMembers.leftAt), gt(gameMembers.leftAt, doneAt)),
          ),
        );
      for (const m of members) kept.add(m.userId);
    }
  }
  const out = plain.map((r) => ({ ...r, ratingKept: !r.present && kept.has(r.userId) }));
  const written = new Set(rows.map((r) => r.userId));
  for (const userId of ids) {
    if (!written.has(userId) && kept.has(userId)) {
      out.push({ userId, present: false, ratingKept: true });
    }
  }
  return out;
}
