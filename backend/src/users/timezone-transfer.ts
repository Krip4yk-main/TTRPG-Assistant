import { and, eq, gt, gte, inArray, ne, or } from 'drizzle-orm';
import {
  isSeriesKind,
  localDate,
  shiftDays,
  shiftDelta,
  shiftWeekSlots,
  timezoneOffsetMinutes,
  toZoned,
  type Weekday,
  zonedToUtc,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import {
  availabilityBusySlots,
  availabilityDays,
  availabilitySlots,
  games,
  gameSessions,
} from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import { logger } from '../lib/logger.js';
import {
  RULE_CHANGED_REASON,
  logSessionsCancelled,
  replaceRuleSessions,
} from '../sessions/materialize.js';

type GameRow = typeof games.$inferSelect;
type Slot = { weekday: Weekday; startMin: number; endMin: number };

/**
 * Позначки календаря — на ті самі реальні моменти в новому поясі (План 66; типово, якщо людина не
 * вибрала «Зберегти мій час для календаря»): тижневі вільні й
 * зайняті інтервали та особливі дні (сьогоднішні й майбутні) зсуваються на різницю зміщень UTC
 * (на сьогодні, округлено до 30 хв). Разові зайняті дати — цілі дні, лишаються. Повертає
 * зміщення в хвилинах (0 — нічого не змінилось). Викликати в транзакції зміни поясу.
 */
export async function moveCalendarMarks(
  tx: Tx,
  userId: number,
  fromTz: string,
  toTz: string,
  now: Date,
): Promise<number> {
  const from = timezoneOffsetMinutes(fromTz, now);
  const to = timezoneOffsetMinutes(toTz, now);
  if (from === null || to === null) return 0;
  const delta = shiftDelta(from, to);
  if (delta === 0) return 0;
  const toSlot = (r: { weekday: number; startMin: number; endMin: number }): Slot => ({
    weekday: r.weekday as Weekday,
    startMin: r.startMin,
    endMin: r.endMin,
  });
  const free = (
    await tx.select().from(availabilitySlots).where(eq(availabilitySlots.userId, userId))
  ).map(toSlot);
  const busy = (
    await tx.select().from(availabilityBusySlots).where(eq(availabilityBusySlots.userId, userId))
  ).map(toSlot);
  const today = localDate(now, fromTz);
  const days = await tx
    .select()
    .from(availabilityDays)
    .where(and(eq(availabilityDays.userId, userId), gte(availabilityDays.date, today)));
  const newDays = shiftDays(days, { slots: free, busySlots: busy }, delta).filter(
    (d) => d.date >= localDate(now, toTz),
  );
  const newFree = shiftWeekSlots(free, delta);
  const newBusy = shiftWeekSlots(busy, delta);

  await tx.delete(availabilitySlots).where(eq(availabilitySlots.userId, userId));
  await tx.delete(availabilityBusySlots).where(eq(availabilityBusySlots.userId, userId));
  await tx.delete(availabilityDays).where(eq(availabilityDays.userId, userId));
  if (newFree.length) {
    await tx.insert(availabilitySlots).values(newFree.map((s) => ({ userId, ...s })));
  }
  if (newBusy.length) {
    await tx.insert(availabilityBusySlots).values(newBusy.map((s) => ({ userId, ...s })));
  }
  if (newDays.length) {
    await tx.insert(availabilityDays).values(newDays.map((d) => ({ userId, ...d })));
  }
  return delta;
}

/** Той самий час за годинником у новому поясі: `19:00 за Києвом` → `19:00 за Берліном`. */
export function sameWallClock(at: Date, fromTz: string, toTz: string): Date {
  const z = toZoned(at, fromTz);
  return zonedToUtc(
    { year: z.year, month: z.month, day: z.day, hour: z.hour, minute: z.minute },
    toTz,
  );
}

/**
 * «Зберегти мій час для сесій» (План 66): ігри майстра в старому поясі, ще не завершені (чернетка,
 * набір, триває, пауза), переходять у новий пояс, перша сесія правила й майбутні сесії — о тій
 * самій годині за годинником. Майбутні сесії правила перебудовуються (як «Змінити розклад»,
 * учасники отримують `game.rule_changed`), ручні й перенесені — переносяться (`session.rescheduled`).
 * Кожна гра — окремою транзакцією: збій однієї (лог) не зупиняє решту. Повертає кількість ігор.
 */
export async function moveGmSessions(
  deps: AppDeps,
  userId: number,
  fromTz: string,
  toTz: string,
  now: Date,
): Promise<number> {
  if (fromTz === toTz) return 0;
  const owned = await deps.db
    .select({ id: games.id })
    .from(games)
    .where(
      and(
        eq(games.gmUserId, userId),
        eq(games.timezone, fromTz),
        inArray(games.status, ['draft', 'recruiting', 'started', 'paused']),
      ),
    );
  let changed = 0;
  for (const { id } of owned) {
    try {
      if (await moveGameWallClock(deps, userId, id, fromTz, toTz, now)) changed++;
    } catch (err) {
      logger.error({ err, gameId: id }, 'timezone transfer: game failed');
    }
  }
  return changed;
}

async function lockGame(tx: Tx, id: number, fromTz: string): Promise<GameRow | null> {
  const [row] = await tx.select().from(games).where(eq(games.id, id)).for('update');
  return row && row.timezone === fromTz ? row : null;
}

async function moveGameWallClock(
  deps: AppDeps,
  userId: number,
  id: number,
  fromTz: string,
  toTz: string,
  now: Date,
): Promise<boolean> {
  const result = await deps.db.transaction(async (tx) => {
    const row = await lockGame(tx, id, fromTz);
    if (!row) return null;
    const startsAt = row.startsAt ? sameWallClock(row.startsAt, fromTz, toTz) : null;
    await tx.update(games).set({ timezone: toTz, startsAt }).where(eq(games.id, id));
    const live = row.status === 'recruiting' || row.status === 'started';
    if (!live || !startsAt) return { cancelled: [], moved: [], ruleChanged: false, row };
    // Ручні й перенесені майбутні сесії — та сама година за годинником.
    const manual = await tx
      .select()
      .from(gameSessions)
      .where(
        and(
          eq(gameSessions.gameId, id),
          eq(gameSessions.status, 'scheduled'),
          gt(gameSessions.startsAt, now),
          or(ne(gameSessions.origin, 'rule'), eq(gameSessions.rescheduled, true)),
        ),
      )
      .for('update');
    const moved: { id: number; from: Date; to: Date; s: (typeof manual)[number] }[] = [];
    for (const s of manual) {
      const to = sameWallClock(s.startsAt, fromTz, toTz);
      if (to.getTime() === s.startsAt.getTime()) continue;
      await tx.update(gameSessions).set({ startsAt: to }).where(eq(gameSessions.id, s.id));
      moved.push({ id: s.id, from: s.startsAt, to, s });
    }
    // Ваншот, що вже минув чи завершений, правилом не перебудовуємо.
    let cancelled: Awaited<ReturnType<typeof replaceRuleSessions>> = [];
    let ruleChanged = false;
    if (isSeriesKind(row.kind) || startsAt > now) {
      try {
        cancelled = await replaceRuleSessions(tx, { ...row, timezone: toTz, startsAt }, now);
        ruleChanged = true;
      } catch (err) {
        logger.warn({ err, gameId: id }, 'timezone transfer: rule sessions kept');
      }
    }
    return { cancelled, moved, ruleChanged, row };
  });
  if (!result) return false;
  // Після коміту — події (сповіщення учасникам).
  if (result.ruleChanged) {
    await logEvent(deps.db, {
      type: 'game.rule_changed',
      userId,
      entityType: 'game',
      entityId: id,
      payload: { reason: 'timezone', from: { timezone: fromTz }, to: { timezone: toTz } },
    });
  }
  await logSessionsCancelled(deps.db, userId, result.cancelled, RULE_CHANGED_REASON);
  for (const m of result.moved) {
    await logEvent(deps.db, {
      type: 'session.rescheduled',
      userId,
      entityType: 'session',
      entityId: m.id,
      payload: {
        gameId: id,
        from: m.from.toISOString(),
        to: m.to.toISOString(),
        durationMinutes: m.s.durationMinutes,
        fromWindowMinutes: m.s.startWindowMinutes,
        startWindowMinutes: m.s.startWindowMinutes,
      },
    });
  }
  return true;
}
