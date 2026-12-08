/**
 * «Покликати на заміну» (План 74). Майстер (чи співмайстер) кличе людей, які дали згоду
 * (категорія сповіщень `replacements`) і вільні в цей час за календарем, на сесію, що скоро.
 */

/** Кнопка з'являється, коли до сесії лишилось не більше, ніж стільки годин. */
export const REPLACEMENT_WINDOW_HOURS = 48;
/** Скільки людей щонайбільше запрошує один виклик. */
export const REPLACEMENT_BATCH = 10;

/**
 * Чому кликати зараз не можна: `not_soon` — до сесії ще понад `REPLACEMENT_WINDOW_HOURS`;
 * `past` — сесія вже почалась чи скасована; `no_gap` — ніхто не відмовився й вільних місць немає;
 * `called` — для цієї сесії вже кликали; `closed` — гра на паузі, завершена чи ваншот почався.
 */
export const REPLACEMENT_BLOCKS = ['not_soon', 'past', 'no_gap', 'called', 'closed'] as const;
export type ReplacementBlock = (typeof REPLACEMENT_BLOCKS)[number];

/** `GET /api/sessions/:id/replacement` (майстер, співмайстер). */
export interface ReplacementStatusDto {
  /** Можна кликати; інакше — `block`. */
  available: boolean;
  block: ReplacementBlock | null;
  /** Уже кликали: коли й скільки людей запрошено. */
  call: { at: string; invited: number } | null;
}

/** `POST /api/sessions/:id/replacement`: скільки людей запрошено (0 — нікого не знайшлося, можна ще раз пізніше). */
export interface ReplacementCallResultDto {
  invited: number;
  status: ReplacementStatusDto;
}
