import { describe, expect, it } from 'vitest';
import { clubEventCreateSchema, clubEventDates } from './club-events.js';

const weekly = {
  repeat: 'weekly' as const,
  weekdays: [5], // субота
  intervalWeeks: 1,
  startsOn: '2026-12-01', // вівторок
  endsOn: null,
};

describe('club events', () => {
  it('once: one date inside the window, unless skipped', () => {
    const once = { ...weekly, repeat: 'once' as const, startsOn: '2026-12-20' };
    expect(clubEventDates(once, '2026-12-16', '2027-01-12')).toEqual(['2026-12-20']);
    expect(clubEventDates(once, '2026-12-21', '2027-01-12')).toEqual([]);
    expect(clubEventDates(once, '2026-12-16', '2027-01-12', ['2026-12-20'])).toEqual([]);
  });

  it('weekly: chosen weekdays, Monday = 0, ends and skips respected', () => {
    expect(clubEventDates(weekly, '2026-12-16', '2027-01-05')).toEqual([
      '2026-12-19',
      '2026-12-26',
      '2027-01-02',
    ]);
    expect(clubEventDates({ ...weekly, endsOn: '2026-12-26' }, '2026-12-16', '2027-01-05')).toEqual(
      ['2026-12-19', '2026-12-26'],
    );
    expect(clubEventDates(weekly, '2026-12-16', '2027-01-05', ['2026-12-26'])).toEqual([
      '2026-12-19',
      '2027-01-02',
    ]);
  });

  it('every second week counts from the week of the start date', () => {
    expect(clubEventDates({ ...weekly, intervalWeeks: 2 }, '2026-12-01', '2027-01-05')).toEqual([
      '2026-12-05',
      '2026-12-19',
      '2027-01-02',
    ]);
  });

  it('validation: weekly needs weekdays, end not before start, time HH:MM', () => {
    const ok = {
      title: 'Субота',
      startTime: '18:00',
      durationMinutes: 240,
      repeat: 'weekly',
      weekdays: [5, 5],
      startsOn: '2026-12-01',
    };
    expect(clubEventCreateSchema.parse(ok).weekdays).toEqual([5]);
    for (const bad of [
      { ...ok, weekdays: [] },
      { ...ok, endsOn: '2026-11-01' },
      { ...ok, startTime: '25:00' },
      { ...ok, durationMinutes: 10 },
    ]) {
      expect(clubEventCreateSchema.safeParse(bad).success).toBe(false);
    }
  });
});
