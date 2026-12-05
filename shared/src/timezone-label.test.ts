import { describe, expect, it } from 'vitest';
import {
  sortTimezonesByOffset,
  timezoneCity,
  timezoneLabel,
  timezoneOffset,
  timezoneOffsetMinutes,
} from './timezone-label.js';

const CITY: Record<string, string> = {
  'Europe/Kyiv': 'Київ',
  'Europe/Berlin': 'Берлін',
  'America/Toronto': 'Торонто',
};
const uk = (tz: string): string | undefined => CITY[tz];

describe('timezoneLabel', () => {
  const winter = new Date('2026-01-15T12:00:00Z');
  const summer = new Date('2026-07-15T12:00:00Z');

  it('Ukrainian city and offset, daylight time included', () => {
    expect(timezoneLabel('Europe/Kyiv', uk, winter)).toBe('Київ (UTC+2)');
    expect(timezoneLabel('Europe/Kyiv', uk, summer)).toBe('Київ (UTC+3)');
    expect(timezoneLabel('Europe/Berlin', uk, winter)).toBe('Берлін (UTC+1)');
    expect(timezoneLabel('America/Toronto', uk, winter)).toBe('Торонто (UTC−5)');
  });

  it('half-hour offsets and UTC', () => {
    expect(timezoneOffset('Asia/Kolkata', winter)).toBe('UTC+5:30');
    expect(timezoneOffset('Europe/London', winter)).toBe('UTC+0');
    expect(timezoneLabel('UTC', uk, winter)).toBe('UTC');
  });

  it('no translation — city from the IANA name; unknown zone — as is', () => {
    expect(timezoneLabel('Europe/Berlin', undefined, winter)).toBe('Berlin (UTC+1)');
    expect(timezoneCity('America/Argentina/Cordoba')).toBe('Cordoba');
    expect(timezoneCity('Pacific/Port_Moresby')).toBe('Port Moresby');
    expect(timezoneLabel('Nowhere/Land', uk, winter)).toBe('Nowhere/Land');
  });
});

describe('sortTimezonesByOffset', () => {
  const winter = new Date('2026-01-15T12:00:00Z');
  it('from minus to plus, same offset — by name', () => {
    expect(timezoneOffsetMinutes('America/Toronto', winter)).toBe(-300);
    expect(timezoneOffsetMinutes('Asia/Kolkata', winter)).toBe(330);
    expect(timezoneOffsetMinutes('UTC', winter)).toBe(0);
    const zones = [
      'Europe/Kyiv',
      'Asia/Kolkata',
      'America/Toronto',
      'Europe/Berlin',
      'Europe/Warsaw',
      'UTC',
    ];
    expect(sortTimezonesByOffset(zones, (tz) => timezoneLabel(tz, uk, winter), winter)).toEqual([
      'America/Toronto',
      'UTC',
      'Europe/Berlin',
      'Europe/Warsaw',
      'Europe/Kyiv',
      'Asia/Kolkata',
    ]);
  });
});
