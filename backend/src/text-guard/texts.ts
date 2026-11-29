import { createHash } from 'node:crypto';
import { checkNickname, checkPublicText, type GuardResult } from '@nri/shared/text-guard';
import {
  GAME_TEXT_FIELDS,
  TEXT_ALERT_TEXT_MAX,
  type GameTextField,
  type TextAlertField,
  type TextLanguageDetails,
} from '@nri/shared';
import type { games } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';

/** Частини тексту поля: один текст або пункти списку (порожні відкинуто). */
export type Parts = readonly string[];
type PublicField = TextLanguageDetails['field'];

const parts = (...xs: (string | null | undefined)[]): Parts =>
  xs.map((x) => x?.trim() ?? '').filter((x) => x !== '');

/** Увесь текст поля: для порівняння, хешу й знімка. */
export const joinParts = (p: Parts): string => p.join('\n');

export const textHash = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Знімок для тривоги: за кодовими точками, без обірваних сурогатів. */
export const snapshot = (text: string): string =>
  Array.from(text).slice(0, TEXT_ALERT_TEXT_MAX).join('');

const RANK = { ok: 0, suspect: 1, block: 2 } as const;

/** Найгірший вердикт пунктів списку й списку цілком; причини без повторів. */
function worst(results: GuardResult[]): GuardResult {
  const out: GuardResult = { verdict: 'ok', reasons: [] };
  const seen = new Set<string>();
  for (const r of results) {
    if (RANK[r.verdict] > RANK[out.verdict]) out.verdict = r.verdict;
    for (const reason of r.reasons) {
      const key = `${reason.category}:${reason.match}`;
      if (!seen.has(key)) out.reasons.push(reason);
      seen.add(key);
    }
  }
  return out;
}

/** Перевірка поля: нік — словником і мовою, решта — лише мовою. */
export function checkField(field: TextAlertField, p: Parts): GuardResult {
  const text = joinParts(p);
  if (field === 'nickname') return checkNickname(text);
  const texts = p.length > 1 ? [...p, text] : [text];
  return worst(texts.map(checkPublicText));
}

/** 422 `NICKNAME_NOT_ALLOWED`; підозрілий нік проходить (тривога — після коміту). */
export function assertNickname(nickname: string): void {
  if (checkField('nickname', [nickname]).verdict === 'block') {
    throw new AppError(422, 'NICKNAME_NOT_ALLOWED');
  }
}

/** 422 `TEXT_LANGUAGE` з назвою поля; `before` — той самий текст пропускається без перевірки. */
export function assertPublicText(
  field: PublicField,
  text: string | null | undefined,
  before?: string | null,
): void {
  assertParts(field, parts(text), parts(before));
}

function assertParts(field: PublicField, after: Parts, before: Parts): void {
  if (joinParts(after) === joinParts(before)) return;
  if (checkField(field, after).verdict === 'block') {
    throw new AppError(422, 'TEXT_LANGUAGE', { field } satisfies TextLanguageDetails);
  }
}

type GameTexts = Record<GameTextField, Parts>;
type GameRow = Pick<
  typeof games.$inferSelect,
  | 'title'
  | 'description'
  | 'requirements'
  | 'applicationQuestions'
  | 'customWarnings'
  | 'linesCustom'
  | 'veilsCustom'
>;

/** Публічні тексти гри (решта полів гри — лише учасникам або короткі довідкові назви). */
export const gameTexts = (g: GameRow): GameTexts => ({
  title: parts(g.title),
  description: parts(g.description),
  requirements: parts(g.requirements),
  applicationQuestions: parts(...g.applicationQuestions),
  customWarnings: parts(...g.customWarnings),
  lines: parts(...g.linesCustom),
  veils: parts(...g.veilsCustom),
});

const NO_TEXTS = Object.fromEntries(GAME_TEXT_FIELDS.map((f) => [f, []])) as unknown as GameTexts;

/** Поля гри, текст яких змінився (нова гра — усі непорожні). */
export function changedGameFields(after: GameRow, before?: GameRow): GameTextField[] {
  const a = gameTexts(after);
  const b = before ? gameTexts(before) : NO_TEXTS;
  return GAME_TEXT_FIELDS.filter((f) => joinParts(a[f]) !== joinParts(b[f]));
}

/** 422 `TEXT_LANGUAGE` за змінені тексти гри; без `before` (публікація) — за всі. */
export function assertGameTexts(after: GameRow, before?: GameRow): void {
  const a = gameTexts(after);
  const b = before ? gameTexts(before) : NO_TEXTS;
  for (const f of GAME_TEXT_FIELDS) assertParts(f, a[f], b[f]);
}
