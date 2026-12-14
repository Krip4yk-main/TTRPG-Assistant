import { date, int, mysqlEnum, mysqlTable, primaryKey } from 'drizzle-orm/mysql-core';
import type { TrafficMetric, TrafficSource } from '@nri/shared';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const SOURCES = [
  'tg',
  'tg_inline',
  'bot',
  'ig',
  'threads',
  'tiktok',
  'yt',
  'fb',
  'x',
  'search',
  'digest',
  'announce',
  'other',
  'none',
] as const satisfies TrafficSource[];
const METRICS = [
  'visit',
  'signup',
  'application',
  'game',
  'poll',
] as const satisfies TrafficMetric[];

/**
 * Звідки прийшли люди (План 79): лічильник на день (за Києвом), джерело й подію. Жодних даних про
 * людину — ні користувача, ні IP, ні браузера.
 */
export const trafficStats = mysqlTable(
  'traffic_stats',
  {
    day: date('day', { mode: 'string' }).notNull(),
    source: mysqlEnum('source', SOURCES).notNull(),
    metric: mysqlEnum('metric', METRICS).notNull(),
    n: int('n', { unsigned: true }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.source, t.metric] })],
);
