import { sql } from 'drizzle-orm';
import {
  bigint,
  date,
  datetime,
  int,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { WidgetTheme } from '@nri/shared';
import { partners } from './partners.js';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const THEMES = ['quest-board', 'night-city'] as const satisfies WidgetTheme[];

/** Віджет розкладу партнера (План 89): ключ для вставки на сайт і вигляд. */
export const partnerWidgets = mysqlTable(
  'partner_widgets',
  {
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .primaryKey()
      .references(() => partners.id, { onDelete: 'cascade' }),
    widgetKey: varchar('widget_key', { length: 32 }).notNull(),
    theme: mysqlEnum('theme', THEMES).notNull().default('quest-board'),
    accent: varchar('accent', { length: 7 }).notNull().default('#7a4b2a'),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex('partner_widgets_key_uq').on(t.widgetKey)],
);

/** Покази віджета за днями (за Києвом) — лише число, без жодних ідентифікаторів. */
export const partnerWidgetViews = mysqlTable(
  'partner_widget_views',
  {
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    views: int('views', { unsigned: true }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.partnerId, t.day] })],
);
