import type { PublicGameDto } from '@nri/shared';
import { gameEventLd, gamesListLd, jsonLdText, putJsonLd, websiteLd } from './json-ld';

const game = (patch: Partial<PublicGameDto> = {}) =>
  ({
    id: 7,
    title: 'Ніч над Гаванню',
    description: 'Перший\nрядок   опису',
    gm: { publicId: 'gm1', nickname: 'Майстер', avatarUrl: null },
    format: 'online',
    city: null,
    nextSessionAt: '2026-12-20T17:00:00.000Z',
    durationMinutes: 240,
    priceUah: null,
    freeSlots: 2,
    coverUrl: null,
    ...patch,
  }) as unknown as PublicGameDto;

describe('json-ld', () => {
  it('jsonLdText: «<» не закриває тег скрипту, JSON той самий', () => {
    const text = jsonLdText({ name: '</script><b>x' });
    expect(text).not.toContain('<');
    expect(JSON.parse(text)).toEqual({ name: '</script><b>x' });
  });

  it('putJsonLd кладе один скрипт під id і прибирає його', () => {
    putJsonLd(document, 'ld-test', { a: 1 });
    const remove = putJsonLd(document, 'ld-test', { a: 2 });
    const scripts = document.querySelectorAll('#ld-test');
    expect(scripts.length).toBe(1);
    expect(JSON.parse(scripts[0]!.textContent!)).toEqual({ a: 2 });
    remove();
    expect(document.getElementById('ld-test')).toBeNull();
  });

  it('онлайн-гра: дата, тривалість, віртуальне місце, безкоштовно, є місця', () => {
    expect(gameEventLd(game(), 'https://x.example')).toMatchObject({
      '@type': 'Event',
      name: 'Ніч над Гаванню',
      description: 'Перший рядок опису',
      url: 'https://x.example/games/7',
      startDate: '2026-12-20T17:00:00.000Z',
      endDate: '2026-12-20T21:00:00.000Z',
      eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode',
      location: { '@type': 'VirtualLocation', url: 'https://x.example/games/7' },
      organizer: { name: 'Майстер', url: 'https://x.example/users/gm1' },
      offers: { price: 0, priceCurrency: 'UAH', availability: 'https://schema.org/InStock' },
    });
  });

  it('наживо — лише місто, без адреси; ціна; місць немає; обкладинка', () => {
    const ld = gameEventLd(
      game({
        format: 'offline',
        city: 'Львів',
        priceUah: 200,
        freeSlots: 0,
        coverUrl: 'https://img.example/c.jpg',
      }),
      'https://x.example',
    )!;
    expect(ld['location']).toEqual({
      '@type': 'Place',
      name: 'Львів',
      address: { '@type': 'PostalAddress', addressLocality: 'Львів', addressCountry: 'UA' },
    });
    expect(ld['offers']).toMatchObject({ price: 200, availability: 'https://schema.org/SoldOut' });
    expect(ld['image']).toEqual(['https://img.example/c.jpg']);
    expect(JSON.stringify(ld)).not.toContain('address":"');
  });

  it('без найближчої сесії — розмітки немає; майстер без нікнейма — без організатора', () => {
    expect(gameEventLd(game({ nextSessionAt: null }), 'https://x.example')).toBeNull();
    const ld = gameEventLd(
      game({ gm: { publicId: 'g', nickname: null, avatarUrl: null } }),
      'https://x.example',
    )!;
    expect(ld['organizer']).toBeUndefined();
  });

  it('WebSite and ItemList', () => {
    expect(websiteLd('https://x')).toMatchObject({ '@type': 'WebSite', url: 'https://x/' });
    expect(gamesListLd('Онлайн', [5, 9], 'https://x')).toEqual({
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: 'Онлайн',
      itemListElement: [
        { '@type': 'ListItem', position: 1, url: 'https://x/games/5' },
        { '@type': 'ListItem', position: 2, url: 'https://x/games/9' },
      ],
    });
  });
});
