import type { AcceptedLegalDoc } from '@nri/shared';

/** Абзац, перелік, таблиця (перший рядок — заголовки) або картка «володілець і контакт». */
export type LegalBlock =
  { p: string } | { ul: readonly string[] } | { table: readonly (readonly string[])[] } | 'contact';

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

/** Шматок рядка: звичайний текст або внутрішнє посилання. */
export interface LegalSpan {
  text: string;
  path?: string;
  fragment?: string;
}

const LINK = /\[([^\]]+)\]\((\/[a-z/]*)(?:#([a-z-]+))?\)/g;

/** Розбирає внутрішні посилання `[текст](/шлях#якір)`; решта — текст як є. */
export function legalSpans(line: string): LegalSpan[] {
  const out: LegalSpan[] = [];
  let at = 0;
  for (const m of line.matchAll(LINK)) {
    if (m.index > at) out.push({ text: line.slice(at, m.index) });
    out.push({ text: m[1]!, path: m[2]!, ...(m[3] ? { fragment: m[3] } : {}) });
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push({ text: line.slice(at) });
  return out;
}
