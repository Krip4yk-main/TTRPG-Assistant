import type { MeDto } from './me.js';

/** Сторінка «Відновити акаунт?»: сюди веде вхід через OAuth у видалений акаунт. */
export const ACCOUNT_RESTORE_PATH = '/account/restore';

/**
 * `details` помилки 409 `ACCOUNT_DELETED` (вхід через Telegram і dev-вхід): сесії немає, у куці —
 * одноразовий дозвіл; сайт веде на `ACCOUNT_RESTORE_PATH`.
 */
export interface AccountDeletedDetails {
  restore: true;
}

/** `GET /api/auth/restore` (немає чинного дозволу — 404). */
export interface RestorableAccountDto {
  /** `null` — нік не зберігся (рідкісний збіг під час оновлення): відновлення видасть новий. */
  nickname: string | null;
  deletedAt: string;
  /** Коли дані зітруться самі; старий бекенд ключа не знає. */
  eraseAt?: string;
}

/** `POST /api/auth/restore`: сесію створено. */
export interface AccountRestoredDto {
  user: MeDto;
  /** Куди повернутися (шлях усередині сайту; без нього — `/`). */
  returnTo: string;
  /** Старий нік виявився зайнятим — видано інший, його можна змінити в налаштуваннях. */
  nicknameChanged: boolean;
}
