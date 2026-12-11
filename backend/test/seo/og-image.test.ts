import { describe, expect, it } from 'vitest';
import type { PublicGameDto } from '@nri/shared';
import {
  escapeXml,
  fitLines,
  type Font,
  gameCard,
  gameCardSvg,
  renderPng,
  textWidth,
} from '../../src/seo/og-image.js';

const F: Font = { family: 'Fixel Text', weight: 400, size: 30 };

const game = (patch: Partial<PublicGameDto> = {}): PublicGameDto =>
  ({
    title: 'Прокляття Страда',
    system: { id: 1, name: 'D&D 5e' },
    systemOther: null,
    format: 'offline',
    city: 'Київ',
    recurrence: 'none',
    weekdays: [],
    startsAt: '2026-12-19T17:00:00.000Z',
    startWindowMinutes: null,
    timezone: 'Europe/Kyiv',
    kind: 'oneshot',
    nextSessionAt: '2026-12-19T17:00:00.000Z',
    nextSessionWindowMinutes: null,
    freeSlots: 2,
    maxPlayers: 5,
    experience: 'any',
    priceUah: null,
    ...patch,
  }) as unknown as PublicGameDto;

describe('og image: text', () => {
  it('measures text with the real font', () => {
    expect(textWidth('', F)).toBe(0);
    const one = textWidth('Безкоштовно', F);
    expect(one).toBeGreaterThan(100);
    expect(textWidth('Безкоштовно Безкоштовно', F)).toBeGreaterThan(one * 2);
    expect(textWidth('Безкоштовно', { ...F, size: 60 })).toBeGreaterThan(one * 1.8);
  });

  it('wraps by words to the width; a cut text ends with an ellipsis; every line fits', () => {
    const max = textWidth('один два', F);
    expect(fitLines('один два три', max, F, 3)).toEqual(['один два', 'три']);
    const cut = fitLines('один два три чотири пʼять шість', max, F, 2);
    expect(cut).toHaveLength(2);
    expect(cut[1]!.endsWith('…')).toBe(true);
    const long = fitLines('Найдовшаназвабезпробілівщобперевіритиперенесення', 300, F, 4);
    expect(long.length).toBeGreaterThan(1);
    for (const l of cut) expect(textWidth(l, F)).toBeLessThanOrEqual(max);
    for (const l of long) expect(textWidth(l, F)).toBeLessThanOrEqual(300);
    expect(long.join('').replace('…', '')).toMatch(/^Найдовшаназва/);
  });

  it('never loops on a width it cannot fit', () => {
    expect(fitLines('слово', 0, F, 3)).toEqual(['слово']);
    expect(fitLines('слово', -5, F, 3)).toEqual(['слово']);
  });

  it('strips characters XML forbids', () => {
    expect(escapeXml('a\uFFFFb\uFFFE\u0001c')).toBe('abc');
    expect(fitLines('а\uFFFFб', 1000, F, 1)).toEqual(['аб']);
  });

  it('drops control and bidi characters', () => {
    expect(fitLines('а\u202Eб\u0007в', 1000, F, 1)).toEqual(['аб в']);
  });

  it('escapes markup so game text cannot become SVG elements', () => {
    expect(escapeXml('<image href="file:///etc/passwd"/>&')).toBe(
      '&lt;image href=&quot;file:///etc/passwd&quot;/&gt;&amp;',
    );
    const svg = gameCardSvg(
      gameCard(game({ title: '<image href="file:///x"/>', city: '</text><a>' })),
      'nri.example',
    );
    expect(svg).not.toContain('<image');
    expect(svg).not.toContain('<a>');
    expect(svg).toContain('&lt;image');
  });

  it('card shows system, place, time, seats, beginners and price', () => {
    const c = gameCard(game({ experience: 'beginner', priceUah: 150 }));
    expect(c.title).toBe('Прокляття Страда');
    expect(c.facts[0]).toBe('Система: D&D 5e');
    expect(c.facts[1]).toBe('Наживо, Київ');
    expect(c.facts[2]).toMatch(/^Коли: .*19:00/);
    expect(c.chips).toEqual(['Вільних місць: 2 з 5', 'Новачкам', '150 грн за сесію']);
    const online = gameCard(
      game({ format: 'online', freeSlots: 0, system: null, systemOther: 'Своя' }),
    );
    expect(online.facts.slice(0, 2)).toEqual(['Система: Своя', 'Онлайн']);
    expect(online.chips).toEqual(['Місць немає', 'Безкоштовно']);
  });
});

describe('og image: png', () => {
  it('renders a 1200×630 PNG with the bundled font only', () => {
    const png = renderPng(gameCardSvg(gameCard(game()), 'nri.example'));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });
});
