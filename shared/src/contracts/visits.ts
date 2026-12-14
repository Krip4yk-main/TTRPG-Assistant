import { z } from 'zod';
import { TRAFFIC_SOURCES } from '../traffic.js';

/** `POST /api/visits`: відкриття сайту з відомого джерела. */
export const visitInputSchema = z
  .object({ source: z.enum(TRAFFIC_SOURCES).exclude(['none']) })
  .strict();
export type VisitInput = z.infer<typeof visitInputSchema>;
