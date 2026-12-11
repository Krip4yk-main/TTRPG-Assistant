import type { PublicGameDto } from '@nri/shared';

/**
 * JSON для `<script type="application/ld+json">`: `<` записано як `<` (у JSON — той самий
 * символ), тож текст від користувача (назва гри, опис) не закриє тег скрипту.
 */
export function jsonLdText(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

/**
 * Кладе розмітку schema.org у `<head>` під своїм `id` (попередню з тим самим `id` прибирає) і
 * повертає функцію, що її прибирає.
 */
export function putJsonLd(doc: Document, id: string, data: unknown): () => void {
  doc.getElementById(id)?.remove();
  const script = doc.createElement('script');
  script.id = id;
  script.type = 'application/ld+json';
  script.textContent = jsonLdText(data);
  doc.head.appendChild(script);
  return () => script.remove();
}

const MINUTE_MS = 60_000;
const DESCRIPTION_MAX = 500;

/**
 * schema.org `Event` для сторінки гри, що набирає гравців, — для розширеної видачі пошуковиків.
 * Найближча сесія — дата події; онлайн — віртуальне місце (сторінка гри), наживо — лише місто
 * (адресу бачать тільки учасники). Ціна — за сесію, безкоштовна — 0. `null` — сесії немає.
 */
export function gameEventLd(g: PublicGameDto, origin: string): Record<string, unknown> | null {
  if (!g.nextSessionAt) return null;
  const url = `${origin}/games/${g.id}`;
  const start = new Date(g.nextSessionAt);
  const end = new Date(start.getTime() + g.durationMinutes * MINUTE_MS);
  const description = g.description?.replace(/\s+/g, ' ').trim().slice(0, DESCRIPTION_MAX);
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: g.title,
    ...(description ? { description } : {}),
    url,
    startDate: start.toISOString(),
    endDate: end.toISOString(),
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode:
      g.format === 'online'
        ? 'https://schema.org/OnlineEventAttendanceMode'
        : 'https://schema.org/OfflineEventAttendanceMode',
    location:
      g.format === 'online'
        ? { '@type': 'VirtualLocation', url }
        : {
            '@type': 'Place',
            name: g.city ?? '',
            address: {
              '@type': 'PostalAddress',
              addressLocality: g.city ?? '',
              addressCountry: 'UA',
            },
          },
    ...(g.coverUrl ? { image: [g.coverUrl] } : {}),
    ...(g.gm.nickname
      ? {
          organizer: {
            '@type': 'Person',
            name: g.gm.nickname,
            url: `${origin}/users/${g.gm.publicId}`,
          },
        }
      : {}),
    offers: {
      '@type': 'Offer',
      url,
      price: g.priceUah ?? 0,
      priceCurrency: 'UAH',
      availability: g.freeSlots > 0 ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut',
    },
  };
}

/** schema.org `WebSite` для головної: назва сайту у видачі пошуковиків. */
export function websiteLd(origin: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'НРІ Асистент',
    alternateName: 'TTRPG Assistant',
    url: `${origin}/`,
    inLanguage: 'uk',
  };
}

/** schema.org `ItemList` сторінки-добірки: посилання на ігри списку в їхньому порядку. */
export function gamesListLd(
  name: string,
  ids: readonly number[],
  origin: string,
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name,
    itemListElement: ids.map((id, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      url: `${origin}/games/${id}`,
    })),
  };
}
