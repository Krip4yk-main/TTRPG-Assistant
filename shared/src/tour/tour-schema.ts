import { z } from 'zod';
import { TOUR_ROLE_CHOICES, TOUR_ROLES } from './tour.js';

/** Тіло `POST /api/me/tour` → `TourDto`. Ключ кроку — будь-який: невідомий нічого не змінює. */
export const tourActionSchema = z
  .object({
    action: z.discriminatedUnion('type', [
      z.object({ type: z.literal('start'), role: z.enum(TOUR_ROLE_CHOICES) }).strict(),
      z.object({ type: z.literal('see'), key: z.string().min(1).max(64) }).strict(),
      z.object({ type: z.literal('postpone') }).strict(),
      z.object({ type: z.literal('leave'), tab: z.literal(true).optional() }).strict(),
      z.object({ type: z.literal('decline') }).strict(),
      z.object({ type: z.literal('finish') }).strict(),
      z.object({ type: z.literal('reset') }).strict(),
      z.object({ type: z.literal('resume') }).strict(),
      z.object({ type: z.literal('startNew') }).strict(),
      z.object({ type: z.literal('startRole'), role: z.enum(TOUR_ROLES) }).strict(),
      z.object({ type: z.literal('dismissRoleOffer') }).strict(),
    ]),
  })
  .strict();
export type TourActionInput = z.infer<typeof tourActionSchema>;
