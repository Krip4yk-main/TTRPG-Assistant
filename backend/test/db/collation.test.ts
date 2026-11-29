import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { isDuplicateKey } from '../../src/db/errors.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

const deps = await testDeps();
const { db } = deps;

beforeEach(() => resetDb(db));
afterAll(async () => {
  await closeDeps(deps);
});

describe('users.nickname collation', () => {
  it('is explicitly utf8mb4_0900_ai_ci (the reserved nickname too)', async () => {
    const [rows] = (await db.execute(
      sql`SHOW FULL COLUMNS FROM users WHERE Field IN ('nickname', 'deleted_nickname')`,
    )) as unknown as [{ Collation: string }[]];
    expect(rows.map((r) => r.Collation)).toEqual(['utf8mb4_0900_ai_ci', 'utf8mb4_0900_ai_ci']);
  });

  it('treats nicknames case-insensitively as duplicates', async () => {
    await createUser(db, { nickname: 'Saruman' });
    const err = await createUser(db, { nickname: 'saruman' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    expect(isDuplicateKey(err)).toBe(true);
  });
});
