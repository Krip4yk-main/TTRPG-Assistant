import { describe, expect, it } from 'vitest';
import { SITE_CARD_TEXT, SITE_CARDS, siteCardSvg } from '../../src/seo/site-card.js';
import { gameStorySvg } from '../../src/seo/story-card.js';

describe('site cards', () => {
  it('every page has its title, text and the site address', () => {
    for (const kind of SITE_CARDS) {
      const svg = siteCardSvg(kind, 'nri.example');
      for (const line of SITE_CARD_TEXT[kind].head) expect(svg).toContain(line);
      expect(svg).toContain('nri.example');
    }
    expect(siteCardSvg('time', 'x')).toContain('Без реєстрації');
  });
});

describe('story card', () => {
  it('escapes game text and shows the game address', () => {
    const svg = gameStorySvg(
      { title: ['<image href="file:///x"/>'], facts: ['Онлайн'], chips: ['Безкоштовно'] },
      'nri.example',
      '/games/7',
    );
    expect(svg).not.toContain('<image');
    expect(svg).toContain('&lt;image');
    expect(svg).toContain('nri.example/games/7');
    expect(svg).toContain('Шукаю гравців');
  });
});
