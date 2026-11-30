import { asc, eq } from 'drizzle-orm';
import {
  subtractSlots,
  type AvailabilityDto,
  type AvailabilityUpdate,
  type CalendarSettingsDto,
  type CalendarSettingsPatch,
  type Weekday,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import {
  availabilityBusyDates,
  availabilityBusySlots,
  availabilitySlots,
  userSettings,
  users,
} from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import { hasLiveImport } from '../scheduling/ical/calendar-import.service.js';
import { assertLiveUser } from '../users/live-account.js';
import { AppError } from '../http/errors.js';

const toSlot = (s: typeof availabilitySlots.$inferSelect) => ({
  weekday: s.weekday as Weekday,
  startMin: s.startMin,
  endMin: s.endMin,
});

/**
 * Власний календар. Вільне перемагає зайняте й при читанні: стара версія сервера (під час
 * оновлення) замінює вільні інтервали, не знаючи про зайняті.
 */
export async function getAvailability(deps: AppDeps, userId: number): Promise<AvailabilityDto> {
  const { db } = deps;
  const [u] = await db.select({ tz: users.timezone }).from(users).where(eq(users.id, userId));
  if (!u) throw new AppError(401, 'UNAUTHENTICATED');
  const [slots, busySlots, busy, imported] = await Promise.all([
    db
      .select()
      .from(availabilitySlots)
      .where(eq(availabilitySlots.userId, userId))
      .orderBy(asc(availabilitySlots.weekday), asc(availabilitySlots.startMin)),
    db
      .select()
      .from(availabilityBusySlots)
      .where(eq(availabilityBusySlots.userId, userId))
      .orderBy(asc(availabilityBusySlots.weekday), asc(availabilityBusySlots.startMin)),
    db
      .select()
      .from(availabilityBusyDates)
      .where(eq(availabilityBusyDates.userId, userId))
      .orderBy(asc(availabilityBusyDates.date)),
    hasLiveImport(db, userId),
  ]);
  return {
    timezone: u.tz,
    slots: slots.map(toSlot),
    busySlots: subtractSlots(busySlots.map(toSlot), slots.map(toSlot)),
    busyDates: busy.map((b) => b.date),
    imported,
  };
}

/**
 * Атомарно замінює весь календар (без `busySlots` — старий клієнт — зайняте лишається, окрім
 * накритого новим вільним). Одночасні збереження — по черзі, набори не змішуються. Пояс — завжди пояс акаунта (`users.timezone`): календар
 * його не змінює (R5), це робить лише `PATCH /api/me/timezone`.
 */
export async function replaceAvailability(
  deps: AppDeps,
  userId: number,
  input: AvailabilityUpdate,
): Promise<AvailabilityDto> {
  const { db } = deps;
  await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
    await assertLiveUser(tx, userId);
    const busySlots =
      input.busySlots ??
      subtractSlots(
        (
          await tx
            .select()
            .from(availabilityBusySlots)
            .where(eq(availabilityBusySlots.userId, userId))
        ).map(toSlot),
        input.slots,
      );
    await tx.delete(availabilitySlots).where(eq(availabilitySlots.userId, userId));
    await tx.delete(availabilityBusySlots).where(eq(availabilityBusySlots.userId, userId));
    await tx.delete(availabilityBusyDates).where(eq(availabilityBusyDates.userId, userId));
    if (input.slots.length) {
      await tx.insert(availabilitySlots).values(input.slots.map((s) => ({ userId, ...s })));
    }
    if (busySlots.length) {
      await tx.insert(availabilityBusySlots).values(busySlots.map((s) => ({ userId, ...s })));
    }
    if (input.busyDates.length) {
      await tx
        .insert(availabilityBusyDates)
        .values(input.busyDates.map((date) => ({ userId, date })));
    }
  });
  await logEvent(db, {
    type: 'availability.updated',
    userId,
    entityType: 'user',
    entityId: userId,
    payload: { slots: input.slots.length, busyDates: input.busyDates.length },
  });
  return getAvailability(deps, userId);
}

// ---------- налаштування календаря ----------

/** Налаштування користувача; рядка може не бути — тоді діють значення за замовчуванням. */
export async function getCalendarSettings(
  deps: AppDeps,
  userId: number,
): Promise<CalendarSettingsDto> {
  const [row] = await deps.db
    .select({ calendarAutoBusy: userSettings.calendarAutoBusy })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  return { calendarAutoBusy: row?.calendarAutoBusy ?? true };
}

export async function updateCalendarSettings(
  deps: AppDeps,
  userId: number,
  patch: CalendarSettingsPatch,
): Promise<CalendarSettingsDto> {
  await deps.db.transaction(async (tx) => {
    await assertLiveUser(tx, userId);
    await tx
      .insert(userSettings)
      .values({ userId, calendarAutoBusy: patch.calendarAutoBusy })
      .onDuplicateKeyUpdate({ set: { calendarAutoBusy: patch.calendarAutoBusy } });
  });
  return getCalendarSettings(deps, userId);
}
