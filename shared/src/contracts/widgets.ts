import { z } from 'zod';
import type { PosterItemDto } from './poster.js';

/**
 * Віджет розкладу на сайті партнера (План 89): партнер вставляє один рядок коду, скрипт
 * показує найближчі ігротеки клубу й події його афіші з посиланнями на наш сайт. Публічні дані
 * за ключем (`GET /api/widget/:key`), без cookie; покази — лише число за день.
 */
/** Віджет — у дизайнах сайту для гостей: «Дошка оголошень» і «Нічне місто». */
export const WIDGET_THEMES = ['quest-board', 'night-city'] as const;
export type WidgetTheme = (typeof WIDGET_THEMES)[number];
/** Скільки пунктів показує віджет і на скільки днів наперед. */
export const WIDGET_ITEMS_MAX = 20;
export const WIDGET_DAYS = 28;
export const WIDGET_KEY_RE = /^[0-9a-f]{32}$/;

/** `PUT /api/clubs/:id/widget` (власник): вигляд; ключ з'являється з першим збереженням. */
export const widgetSettingsSchema = z
  .object({
    theme: z.enum(WIDGET_THEMES),
    /** Колір посилань — лише для старих віджетів; у дизайнах сайту — свій. */
    accent: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .transform((v) => v.toLowerCase())
      .optional(),
  })
  .strict();
export type WidgetSettingsInput = z.input<typeof widgetSettingsSchema>;

/** `GET /api/clubs/:id/widget` (власник). */
export interface OwnerWidgetDto {
  /** Діє співпраця «Віджет». */
  live: boolean;
  widget: { key: string; theme: WidgetTheme; accent: string } | null;
  /** Покази за 7 і 30 днів (зведені, без ідентифікаторів). */
  views: { last7: number; last30: number };
}

/** `GET /api/widget/:key` (публічно, з будь-якого сайту). */
export interface WidgetDto {
  partner: { name: string };
  theme: WidgetTheme;
  accent: string;
  items: PosterItemDto[];
  /** Адреса нашого сайту для посилань. */
  siteUrl: string;
}
