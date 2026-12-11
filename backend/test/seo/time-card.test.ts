import { describe, expect, it } from 'vitest';
import type { TimePollDto } from '@nri/shared';
import { answersWord, timeCard, timeCardSvg } from '../../src/seo/time-card.js';

const poll = (patch: Partial<TimePollDto> = {}): TimePollDto =>
  ({
    token: 'x'.repeat(16),
    title: 'Сесія 5',
    timezone: 'Europe/Kyiv',
    startDate: '2026-12-12',
    days: 7,
    fromHour: 16,
    toHour: 23,
    answers: [],
    expiresAt: '2027-01-30T00:00:00.000Z',
    ...patch,
  }) as TimePollDto;

describe('time poll card', () => {
  it('days and hours; no answers — an invitation', () => {
    const c = timeCard(poll());
    expect(c.facts[0]).toMatch(/^сб, 12 груд\. — пт, 18 груд\., 16:00–23:00$/);
    expect(c.facts[1]).toBe('Поки ніхто не відповів — будьте першими');
    expect(timeCard(poll({ days: 1, fromHour: 20, toHour: 24 })).facts[0]).toBe(
      'сб, 12 груд., 20:00–24:00',
    );
  });

  it('answers and the best time so far, without names', () => {
    const c = timeCard(
      poll({
        answers: [
          { id: 1, name: 'Оля', cells: [3, 10] },
          { id: 2, name: 'Тарас', cells: [10] },
        ],
      }),
    );
    expect(c.facts[1]).toBe('Уже 2 відповіді');
    expect(c.facts[2]).toBe('Найкраще поки: нд, 13 груд., 19:00 — 2 з 2');
    expect(JSON.stringify(c)).not.toContain('Оля');
  });

  it('Ukrainian plural and escaping', () => {
    expect([1, 2, 5, 11, 21, 22].map(answersWord)).toEqual([
      'відповідь',
      'відповіді',
      'відповідей',
      'відповідей',
      'відповідь',
      'відповіді',
    ]);
    const svg = timeCardSvg(timeCard(poll({ title: '<image href="x"/>' })), 'nri.example');
    expect(svg).not.toContain('<image');
  });
});
