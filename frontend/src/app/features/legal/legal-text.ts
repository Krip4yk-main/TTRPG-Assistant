import type { AcceptedLegalDoc } from '@nri/shared';

/** Абзац, перелік, таблиця (перший рядок — заголовки) або картка «володілець і контакт». */
export type LegalBlock =
  | { p: string; when?: LegalCondition }
  | { ul: readonly string[] }
  | { table: readonly (readonly string[])[] }
  | 'contact';

/** Абзац лише за умови з публічних налаштувань (План 90: є спонсор із блоком на сайті). */
export type LegalCondition = 'sponsorBlock' | 'tables' | 'gameExchange';

export interface LegalSection {
  /** Якір (`#id`): на нього посилаються зміст і інші сторінки. */
  id: string;
  title: string;
  blocks: readonly LegalBlock[];
}

/** Текст документа. `version` — редакція, якій він відповідає (збіг із `LEGAL_DOCS` — у тесті). */
export interface LegalText {
  doc: AcceptedLegalDoc;
  version: string;
  title: string;
  intro: string;
  sections: readonly LegalSection[];
}

/** Володілець даних — дослівно. */
export const LEGAL_OWNER = 'ФОП Михальченко Вячеслав / PE Mykhalchenko Viacheslav';

/** Шматок рядка: звичайний текст, виділений початок або внутрішнє посилання. */
export interface LegalSpan {
  text: string;
  strong?: true;
  path?: string;
  fragment?: string;
}

const MARK = /\*\*([^*]+)\*\*|\[([^\]]+)\]\((\/[a-z0-9/-]*)(?:#([a-z-]+))?\)/g;

/** Розбирає `**виділене**` й внутрішні посилання `[текст](/шлях#якір)`; решта — текст як є. */
export function legalSpans(line: string): LegalSpan[] {
  const out: LegalSpan[] = [];
  let at = 0;
  for (const m of line.matchAll(MARK)) {
    if (m.index > at) out.push({ text: line.slice(at, m.index) });
    out.push(
      m[1]
        ? { text: m[1], strong: true }
        : { text: m[2]!, path: m[3]!, ...(m[4] ? { fragment: m[4] } : {}) },
    );
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push({ text: line.slice(at) });
  return out;
}
