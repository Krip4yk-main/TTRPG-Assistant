import { z } from 'zod';
import type { SanctionAppealStatus } from './moderation.js';

export const APPEAL_MESSAGE_MAX = 2000;

/** Тіло `POST /api/appeals`. */
export const appealInputSchema = z
  .object({
    appealToken: z.string().min(1).max(128),
    message: z.string().trim().min(1).max(APPEAL_MESSAGE_MAX),
  })
  .strict();
export type AppealInput = z.input<typeof appealInputSchema>;

/** Через скільки днів постійного бану дані акаунта стираються назавжди (План 38). */
export const BAN_WIPE_DAYS = 30;
/** Скільки щонайменше днів лишається після рішення за апеляцією. */
export const BAN_WIPE_AFTER_APPEAL_DAYS = 3;

/** Дії з даними на екрані бану: видалити з можливістю відновити чи стерти назавжди. */
export const BAN_DATA_ACTIONS = ['delete', 'erase'] as const;
export type BanDataAction = (typeof BAN_DATA_ACTIONS)[number];

/** Тіло `POST /api/appeals/data` (дозвіл — у httpOnly-куці, виданій із відмовою бану). */
export const banDataInputSchema = z
  .object({ action: z.enum(BAN_DATA_ACTIONS), confirm: z.literal(true) })
  .strict();
export type BanDataInput = z.input<typeof banDataInputSchema>;

/** `GET /api/appeals/data` (немає чинного дозволу — 404). */
export interface BanDataDto {
  permanent: boolean;
  /** Кінець тимчасового бану; `null` — постійний. */
  endsAt: string | null;
  /** Коли дані буде стерто автоматично; `null` — стирання не призначено або призупинено. */
  wipeAt: string | null;
  /** Стирання чекає на рішення за апеляцією. */
  wipePaused: boolean;
  /** Що можна зробити зараз. */
  actions: BanDataAction[];
}

/** `details` помилки `ACCOUNT_BANNED` при вході. */
export interface BannedLoginDetails {
  appealToken: string;
  /** Апеляцію на чинний бан уже подано (`appealStatus` не null). */
  appealSent: boolean;
  /** Статус апеляції на чинний бан; `null` — ще не подано. */
  appealStatus?: SanctionAppealStatus | null;
}
