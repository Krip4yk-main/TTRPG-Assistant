/**
 * Перевірка нікнеймів і публічних текстів (План 37): чисті функції без БД.
 *
 * Лише для сервера: словник не має потрапляти в збірку сайту, тому модуль не входить у головний
 * вхід `@nri/shared` і підключається окремо — `@nri/shared/text-guard`.
 */
import { nicknameLanguage, textLanguage, type LanguageResult } from './language.js';
import { nicknameHits } from './nickname.js';
import type { NicknameCategory } from './rules.js';

export type GuardCategory = NicknameCategory | 'russian';
export type GuardVerdict = 'ok' | 'suspect' | 'block';

export interface GuardReason {
  category: GuardCategory;
  /** Фрагмент, що спрацював (для адміністрації; користувачу не показується). */
  match: string;
}

export interface GuardResult {
  verdict: GuardVerdict;
  reasons: GuardReason[];
}

const languageReasons = ({ matches }: LanguageResult): GuardReason[] =>
  matches.map((match) => ({ category: 'russian', match }));

/** Нікнейм: словник заборон і російська. */
export function checkNickname(nick: string): GuardResult {
  const hits = nicknameHits(nick);
  const language = nicknameLanguage(nick);
  const verdict: GuardVerdict =
    language.verdict === 'block' || hits.some(({ level }) => level === 'block')
      ? 'block'
      : hits.length > 0
        ? 'suspect'
        : language.verdict;
  return {
    verdict,
    reasons: [
      ...hits.map(({ category, match }) => ({ category, match })),
      ...languageReasons(language),
    ],
  };
}

/** Публічний текст: лише російська. */
export function checkPublicText(text: string): GuardResult {
  const language = textLanguage(text);
  return { verdict: language.verdict, reasons: languageReasons(language) };
}
