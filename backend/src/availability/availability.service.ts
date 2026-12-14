import { and, asc, eq, gte, lt } from 'drizzle-orm';
import {
  AVAILABILITY_DAYS_MAX,
  localDate,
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
  availabilityDays,
  availabilityBusySlots,
  availabilitySlots,
  userSettings,
  users,
} from '../db/schema/index.js';
import { awardNow } from '../achievements/award.job.js';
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
  const today = localDate(new Date(), u.tz);
  const [slots, busySlots, busy, days, imported] = await Promise.all([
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
    db
      .select()
      .from(availabilityDays)
      .where(and(eq(availabilityDays.userId, userId), gte(availabilityDays.date, today)))
      .orderBy(asc(availabilityDays.date)),
    hasLiveImport(db, userId),
  ]);
  return {
    timezone: u.tz,
    slots: slots.map(toSlot),
    busySlots: subtractSlots(busySlots.map(toSlot), slots.map(toSlot)),
    busyDates: busy.map((b) => b.date),
    days: days.map((d) => ({ date: d.date, slots: d.slots, busySlots: d.busySlots })),
    imported,
  };
}

const DAY_MS = 86_400_000;

/**
 * Особливі дні для збереження: минулі (раніше вчора в поясі акаунта) тихо відкидаються —
 * клієнт міг відкрити сторінку вчора; далі за `AVAILABILITY_DAYS_MAX` днів наперед — 400.
 */
function storableDays(
  days: NonNullable<AvailabilityUpdate['days']>,
  tz: string,
  now = new Date(),
): NonNullable<AvailabilityUpdate['days']> {
  const yesterday = localDate(new Date(now.getTime() - DAY_MS), tz);
  const last = localDate(new Date(now.getTime() + AVAILABILITY_DAYS_MAX * DAY_MS), tz);
  if (days.some((d) => d.date > last)) {
    throw new AppError(400, 'VALIDATION', { reason: 'AVAILABILITY_DAY_RANGE' });
  }
  return days.filter((d) => d.date >= yesterday);
}

/** Щоденна задача: особливі дні, що минули (із запасом на пояси). */
export async function purgePastAvailabilityDays(
  deps: Pick<AppDeps, 'db'>,
  now = new Date(),
): Promise<number> {
  const before = new Date(now.getTime() - 2 * DAY_MS).toISOString().slice(0, 10);
  const [res] = await deps.db.delete(availabilityDays).where(lt(availabilityDays.date, before));
  return res.affectedRows;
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
    const [u] = await tx
      .select({ id: users.id, tz: users.timezone })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    await assertLiveUser(tx, userId);
    const days = input.days && u ? storableDays(input.days, u.tz) : undefined;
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
    if (days) {
      await tx.delete(availabilityDays).where(eq(availabilityDays.userId, userId));
      if (days.length) {
        await tx.insert(availabilityDays).values(days.map((d) => ({ userId, ...d })));
      }
    }
  });
  await logEvent(db, {
    type: 'availability.updated',
    userId,
    entityType: 'user',
    entityId: userId,
    payload: {
      slots: input.slots.length,
      busyDates: input.busyDates.length,
      ...(input.days ? { days: input.days.length } : {}),
    },
  });
  await awardNow(deps, userId, 'availability');
  return getAvailability(deps, userId);
}

// ---------- налаштування календаря ----------

/** Налаштування користувача; рядка може не бути — тоді діють значення за замовчуванням. */
export async function getCalendarSettings(
  deps: AppDeps,
  userId: number,
): Promise<CalendarSettingsDto> {
  const [row] = await deps.db
    .select({
      calendarAutoBusy: userSettings.calendarAutoBusy,
      gameAutoProgress: userSettings.gameAutoProgress,
    })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  return {
    calendarAutoBusy: row?.calendarAutoBusy ?? true,
    gameAutoProgress: row?.gameAutoProgress ?? true,
  };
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
      .values({ userId, ...patch })
      .onDuplicateKeyUpdate({ set: patch });
  });
  return getCalendarSettings(deps, userId);
}
