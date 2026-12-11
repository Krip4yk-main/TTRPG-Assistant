import { describe, expect, it } from 'vitest';
import type { GameCardDto } from '@nri/shared';
import { digestSvg, gamesWord } from '../../src/marketing/digest-image.js';

const from = new Date('2026-12-11T20:00:00.000Z');
const to = new Date('2026-12-18T20:00:00.000Z');
const card = (id: number, patch: Partial<GameCardDto> = {}): GameCardDto =>
  ({
    id,
    title: `Гра ${id}`,
    system: { id: 1, name: 'D&D 5e' },
    systemOther: null,
    format: 'online',
    city: null,
    timezone: 'Europe/Kyiv',
    nextSessionAt: '2026-12-12T17:00:00.000Z',
    freeSlots: 2,
    priceUah: null,
    ...patch,
  }) as unknown as GameCardDto;

describe('digest image', () => {
  it('Ukrainian plural for the rest', () => {
    expect([1, 2, 4, 5, 11, 12, 21, 22, 25].map(gamesWord)).toEqual([
      'гра',
      'гри',
      'гри',
      'ігор',
      'ігор',
      'ігор',
      'гра',
      'гри',
      'ігор',
    ]);
  });

  it('five notes at most, then «І ще N …»; Kyiv zone is not repeated', () => {
    const cards = Array.from({ length: 7 }, (_, i) => card(i + 1));
    const svg = digestSvg({ from, to, cards, beginners: new Set([1]) }, 'nri.example');
    for (let i = 1; i <= 5; i++) expect(svg).toContain(`>Гра ${i}<`);
    expect(svg).not.toContain('>Гра 6<');
    expect(svg).toContain('І ще 2 гри на сайті');
    expect(svg).toContain('>Новачкам<');
    expect(svg).toContain('сб, 12 грудня, 19:00<');
    expect(svg).not.toContain('Europe/Kyiv');
    expect(svg).toContain('nri.example/games');
  });

  it('escapes game text; an empty week invites to post a game', () => {
    const svg = digestSvg(
      { from, to, cards: [card(1, { title: '<image href="file:///x"/>' })], beginners: new Set() },
      'nri.example',
    );
    expect(svg).not.toContain('<image');
    expect(svg).toContain('&lt;image');
    const empty = digestSvg({ from, to, cards: [], beginners: new Set() }, 'nri.example');
    expect(empty).toContain('Цього тижня дошка порожня');
    expect(empty).not.toContain('І ще');
  });
});
