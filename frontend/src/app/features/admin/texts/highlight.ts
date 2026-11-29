import type { TextAlertReason } from '@nri/shared';

export interface TextPart {
  text: string;
  hit: boolean;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Ділить знімок на шматки, позначаючи фрагменти, що спрацювали (без HTML — шаблон виводить текст).
 * Слово мови — лише ціле; фрагмент ніка — будь-де. Чого в тексті дослівно немає, не позначається.
 */
export function highlight(text: string, reasons: readonly TextAlertReason[]): TextPart[] {
  const options = [...reasons]
    .filter((r) => r.match !== '')
    .sort((a, b) => b.match.length - a.match.length)
    .map(({ category, match }) =>
      category === 'russian' ? `(?<![\\p{L}'’ʼ])${escape(match)}(?![\\p{L}'’ʼ])` : escape(match),
    );
  if (options.length === 0) return [{ text, hit: false }];
  const parts: TextPart[] = [];
  let end = 0;
  for (const { 0: found, index } of text.matchAll(new RegExp(options.join('|'), 'giu'))) {
    if (index > end) parts.push({ text: text.slice(end, index), hit: false });
    parts.push({ text: found, hit: true });
    end = index + found.length;
  }
  if (end < text.length) parts.push({ text: text.slice(end), hit: false });
  return parts;
}
