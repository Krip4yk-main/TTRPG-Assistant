import { TestBed } from '@angular/core/testing';
import { DateAdapter } from '@angular/material/core';
import uk from '../../../assets/i18n/uk.json';
import { formatWindow, provideUkDates, weeklyInZone } from './dates';

describe('UkDateAdapter', () => {
  it('заголовок календаря: дволітерні дні, як на решті сайту; тиждень — з понеділка', () => {
    TestBed.configureTestingModule({ providers: [provideUkDates()] });
    const adapter = TestBed.inject(DateAdapter);
    const names = adapter.getDayOfWeekNames('narrow');
    const site = Object.values(uk.games.weekdays); // від понеділка
    expect([...names.slice(1), names[0]]).toEqual(site);
    expect(new Set(names).size).toBe(7);
    expect(adapter.getFirstDayOfWeek()).toBe(1);
    expect(adapter.getDayOfWeekNames('long')[1]).toBe('понеділок');
  });
});

describe('weeklyInZone', () => {
  // Пн 1 бер. 2027, 19:00 за Києвом (UTC+2) = 17:00 UTC.
  const startsAt = '2027-03-01T17:00:00.000Z';
  const now = new Date(startsAt);

  it('у тому ж поясі — ті самі дні й час', () => {
    expect(weeklyInZone(startsAt, 'Europe/Kyiv', [0, 3], 'Europe/Kyiv', now)).toEqual({
      weekdays: [0, 3],
      time: '19:00',
    });
  });

  it('в іншому поясі — час переведено, день лишається, якщо не перейшов північ', () => {
    expect(weeklyInZone(startsAt, 'Europe/Kyiv', [0, 3], 'Europe/Warsaw', now)).toEqual({
      weekdays: [0, 3],
      time: '18:00',
    });
  });

  it('якщо сесія в поясі глядача переходить північ — дні зсуваються', () => {
    // 19:00 Київ = 02:00 наступного дня в Токіо (UTC+9).
    expect(weeklyInZone(startsAt, 'Europe/Kyiv', [0, 6], 'Asia/Tokyo', now)).toEqual({
      weekdays: [0, 1],
      time: '02:00',
    });
  });

  it('літній час — за поточною датою, а не за першою сесією', () => {
    // Перша сесія взимку (19:00 Київ = 17:00 UTC), а «зараз» — липень: 19:00 Київ = 16:00 UTC
    // = 01:00 наступного дня в Токіо (без літнього часу).
    const july = new Date('2027-07-05T09:00:00.000Z');
    expect(weeklyInZone(startsAt, 'Europe/Kyiv', [0], 'Asia/Tokyo', july)).toEqual({
      weekdays: [1],
      time: '01:00',
    });
  });
});

describe('formatWindow', () => {
  it('без вікна — як formatDateTime; з вікном — проміжок', () => {
    expect(formatWindow('2026-12-05T16:00:00.000Z', null, 'Europe/Kyiv')).toBe(
      '5 груд. 2026 р., 18:00',
    );
    expect(formatWindow('2026-12-05T16:00:00.000Z', 180, 'Europe/Kyiv')).toBe(
      '5 груд. 2026 р., 18:00–21:00',
    );
  });

  it('через північ — обидві дати; кінець — у UTC-мс через перехід на літній час', () => {
    expect(formatWindow('2026-12-05T20:00:00.000Z', 240, 'Europe/Kyiv')).toBe(
      '5 груд. 2026 р., 22:00 – 6 груд. 2026 р., 02:00',
    );
    // 28 бер. 2027, 01:00 за Києвом (EET) + 4 год → 06:00 EEST (03:00 → 04:00).
    expect(formatWindow('2027-03-27T23:00:00.000Z', 240, 'Europe/Kyiv')).toBe(
      '28 бер. 2027 р., 01:00–06:00',
    );
  });
});
