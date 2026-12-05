import { describe, expect, it } from 'vitest';
import { shiftDays, shiftDelta, shiftWeekSlots } from './shift-availability.js';

describe('shiftAvailability (План 66)', () => {
  it('delta: new minus old, rounded to a 30-min cell', () => {
    expect(shiftDelta(120, 60)).toBe(-60); // Київ → Берлін узимку
    expect(shiftDelta(120, 345)).toBe(240); // Непал (+5:45): 225 → 240
    expect(shiftDelta(120, 120)).toBe(0);
  });

  it('weekly slots keep the real moment; across midnight and the end of the week', () => {
    // Вт 19:00–23:00 за Києвом → вт 18:00–22:00 за Берліном.
    expect(shiftWeekSlots([{ weekday: 1, startMin: 1140, endMin: 1380 }], -60)).toEqual([
      { weekday: 1, startMin: 1080, endMin: 1320 },
    ]);
    // Нд 22:00–24:00, +180 → нд 01:00 нема: пн 01:00–03:00 (через кінець тижня).
    expect(shiftWeekSlots([{ weekday: 6, startMin: 1320, endMin: 1440 }], 180)).toEqual([
      { weekday: 0, startMin: 60, endMin: 180 },
    ]);
    // Пн 00:00–02:00, −60 → нд 23:00–24:00 і пн 00:00–01:00.
    expect(shiftWeekSlots([{ weekday: 0, startMin: 0, endMin: 120 }], -60)).toEqual([
      { weekday: 0, startMin: 0, endMin: 60 },
      { weekday: 6, startMin: 1380, endMin: 1440 },
    ]);
  });

  it('special days: the spill-over makes the neighbouring date special with the shifted template', () => {
    // Типовий тиждень: середа (2) 18:00–20:00. Особливий вівторок 2026-12-08: 22:00–24:00.
    const week = {
      slots: [{ weekday: 2 as const, startMin: 1080, endMin: 1200 }],
      busySlots: [],
    };
    const days = [{ date: '2026-12-08', slots: [{ startMin: 1320, endMin: 1440 }], busySlots: [] }];
    const out = shiftDays(days, week, 120);
    expect(out).toEqual([
      // Вівторок: 22:00 + 2 год — уже середа, тож у вівторку нічого (і з понеділка — теж).
      { date: '2026-12-08', slots: [], busySlots: [] },
      // Середа: перетекле 00:00–02:00 і зсунутий типовий 20:00–22:00.
      {
        date: '2026-12-09',
        slots: [
          { startMin: 0, endMin: 120 },
          { startMin: 1200, endMin: 1320 },
        ],
        busySlots: [],
      },
    ]);
  });

  it('no delta — unchanged', () => {
    const s = [{ weekday: 3 as const, startMin: 600, endMin: 660 }];
    expect(shiftWeekSlots(s, 0)).toEqual(s);
  });
});
