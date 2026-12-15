import { existsSync } from 'node:fs';

/**
 * Паралельні тести бекенду: кожен воркер vitest (`VITEST_POOL_ID` = 1…TEST_WORKERS) має власну
 * MySQL-БД (`<база>_<id>`), власну Redis-базу й власний ключ адаптера Socket.IO, тож файли
 * тестів не заважають один одному.
 */
// vitest.config читає TEST_WORKERS раніше за setup-файли, тож локальний backend/.env — і тут
// (уже задані змінні середовища не перезаписуються).
if (!process.env.TEST_WORKERS && existsSync('.env')) process.loadEnvFile('.env');

/**
 * Скільки воркерів: `TEST_WORKERS` (1…12; Redis-бази 15…4), за замовчуванням 4 (CI). Локально з
 * MySQL у пам'яті (`mysql-test` у docker-compose.yml) швидше 8: повний прогін ~2 хв замість ~8.
 */
export const TEST_WORKERS = Number(process.env.TEST_WORKERS || '4');
if (!Number.isInteger(TEST_WORKERS) || TEST_WORKERS < 1 || TEST_WORKERS > 12) {
  throw new Error(`TEST_WORKERS must be 1…12, got ${process.env.TEST_WORKERS}`);
}

/** `mysql://u:p@h:3306/nri_test?x` → `mysql://u:p@h:3306/nri_test_<id>?x`. */
export function workerDbUrl(baseUrl: string, workerId: number): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, '')}_${workerId}`;
  return url.toString();
}

/** Redis-бази 15, 14, 13, … — нижчі номери лишаються для dev. */
export const workerRedisDb = (workerId: number): number => 16 - workerId;

export function currentWorkerId(): number {
  const id = Number(process.env.VITEST_POOL_ID ?? '1');
  if (!Number.isInteger(id) || id < 1 || id > TEST_WORKERS) {
    throw new Error(`Unexpected VITEST_POOL_ID=${process.env.VITEST_POOL_ID}`);
  }
  return id;
}
