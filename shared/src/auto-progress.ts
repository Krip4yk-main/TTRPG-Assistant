import type { NotificationType } from './contracts/notifications.js';

/**
 * Автопочаток і автозавершення гри (План 80). Гра з увімкненою автоматикою починається в час
 * першої сесії; кожна сесія стає проведеною через `AUTO_FINISH_DELAY_MS` після запланованого
 * кінця, а ваншот разом із нею й завершується. Модуль і кампанію закриває лише майстер.
 * Майстер може продовжити сесію, що йде (`POST /api/sessions/:id/extend`), — тоді й автозавершення
 * зсувається.
 */
export const AUTO_FINISH_DELAY_MS = 30 * 60_000;

/** Коли автоматика позначить сесію проведеною: запланований кінець + `AUTO_FINISH_DELAY_MS`. */
export const autoFinishTime = (startsAt: Date | string, durationMinutes: number): Date =>
  new Date(new Date(startsAt).getTime() + durationMinutes * 60_000 + AUTO_FINISH_DELAY_MS);
/** Давніші сесії автоматика не чіпає (сервер довго не працював): їх відмічає майстер. */
export const AUTO_PROGRESS_LATE_MS = 7 * 86_400_000;
/**
 * Ачівки за сесію, яку провела автоматика й не підтвердив майстер, чекають стільки: він ще може
 * сказати, що її не було. Самі підтвердження, правка й «Не відбулася» строку не мають.
 */
export const AUTO_SETTLE_MS = 7 * 86_400_000;
/** Стільки останніх сесій серії, проведених самою автоматикою без жодного «Буду», — гру покинуто. */
export const AUTO_UNATTENDED_MAX = 3;

/** Код причини скасування сесії, яка насправді не відбулася. */
export const NOT_HELD_REASON = 'not_held';

/**
 * Сповіщення майстру, які не вимикаються (рішення власника): на сайті й у Telegram завжди; у тихі
 * години Telegram — одразу, але без звуку.
 */
export const UNMUTABLE_TYPES: readonly NotificationType[] = [
  'game.auto_started',
  'game.auto_finished',
  'session.auto_done',
  'game.auto_off',
];
export const isUnmutable = (type: string): boolean =>
  (UNMUTABLE_TYPES as readonly string[]).includes(type);
