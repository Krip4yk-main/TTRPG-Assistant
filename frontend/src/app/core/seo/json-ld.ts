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

// Чисті функції розмітки — у спільному пакеті (ними ж користуються сторінки пошукових ботів).
export { gameEventLd, gamesListLd, websiteLd } from '@nri/shared';
