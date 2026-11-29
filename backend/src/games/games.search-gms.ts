import { and, asc, count, eq, gt, inArray, isNotNull, like } from 'drizzle-orm';
import {
  SEARCH_GMS_PAGE,
  searchGmsInputSchema,
  type SearchGmDto,
  type SearchGmsDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { SessionUser } from '../auth/session.service.js';
import { games, publishedRatings, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { round1 } from '../ratings/ratings.aggregate.js';
import { escapeLike } from '../db/like.js';
import { BATCH, gmOverallSql, MAX_SCAN, searchConditions, selectableGm } from './games.search.js';

/** Курсор — нік останнього переглянутого майстра (унікальний і публічний), base64url. */
const encodeCursor = (nickname: string) => Buffer.from(nickname, 'utf8').toString('base64url');

function decodeCursor(raw: string): string {
  const nickname = Buffer.from(raw, 'base64url').toString('utf8');
  if (!nickname || encodeCursor(nickname) !== raw) {
    throw new AppError(400, 'VALIDATION', { reason: 'INVALID_CURSOR' });
  }
  return nickname;
}

/**
 * Майстри, чиї ігри цей глядач знайде пошуком за рештою фільтрів (умови — ті самі,
 * `searchConditions`), за ніком. Гра, недоступна глядачеві за віком, майстра не відкриває; видалені
 * й забанені майстри не показуються.
 *
 * Фільтри в пам'яті (дати, календар): за запит — до `BATCH` майстрів-кандидатів, разом не більше
 * `MAX_SCAN` їхніх ігор (у майстра з більшою кількістю рахуються перші `MAX_SCAN`). Ігри майстра
 * переглядаються всі разом, тож `games` — точна кількість; сторінка може бути коротшою (навіть
 * порожньою) з курсором — продовжуйте з ним.
 */
export async function searchGms(
  deps: AppDeps,
  user: SessionUser | undefined,
  body: unknown,
): Promise<SearchGmsDto> {
  const input = searchGmsInputSchema.parse(body);
  const after = input.cursor === undefined ? null : decodeCursor(input.cursor);
  const filters = { ...input.filters, gmPublicIds: undefined };
  const { base, filter } = await searchConditions(deps, user?.userId, filters, true);
  if (input.publicIds) {
    if (input.publicIds.length === 0) return { items: [], nextCursor: null };
    base.push(inArray(users.publicId, input.publicIds));
  }
  if (input.q) base.push(like(users.nickname, `%${escapeLike(input.q)}%`));
  const batch = filter ? BATCH : SEARCH_GMS_PAGE;
  const found = await deps.db
    .select({
      userId: users.id,
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      overall: gmOverallSql,
      n: count(),
    })
    .from(games)
    .innerJoin(users, eq(users.id, games.gmUserId))
    .leftJoin(
      publishedRatings,
      and(eq(publishedRatings.userId, games.gmUserId), eq(publishedRatings.role, 'gm')),
    )
    .where(
      and(
        ...base,
        selectableGm,
        isNotNull(users.nickname),
        after === null ? undefined : gt(users.nickname, after),
      ),
    )
    .groupBy(
      users.id,
      users.publicId,
      users.nickname,
      users.avatarUrl,
      publishedRatings.units,
      publishedRatings.overall,
    )
    .orderBy(asc(users.nickname))
    .limit(batch + 1);

  let more = found.length > batch;
  let gms = found.slice(0, batch).map((g) => ({ ...g, nickname: g.nickname! }));
  let passed = new Map(gms.map((g) => [g.userId, g.n]));
  if (filter && gms.length) {
    let total = 0;
    const fits = gms.findIndex((g, i) => (total += g.n) > MAX_SCAN && i > 0);
    if (fits !== -1) {
      gms = gms.slice(0, fits);
      more = true;
    }
    const rows = await deps.db
      .select({
        gmUserId: games.gmUserId,
        id: games.id,
        startsAt: games.startsAt,
        durationMinutes: games.durationMinutes,
        recurrence: games.recurrence,
        weekdays: games.weekdays,
        timezone: games.timezone,
      })
      .from(games)
      .innerJoin(users, eq(users.id, games.gmUserId))
      .where(
        and(
          ...base,
          inArray(
            games.gmUserId,
            gms.map((g) => g.userId),
          ),
        ),
      )
      .orderBy(asc(games.id))
      .limit(MAX_SCAN);
    passed = new Map();
    for (const r of rows) {
      if (filter(r).pass) passed.set(r.gmUserId, (passed.get(r.gmUserId) ?? 0) + 1);
    }
  }

  const items: SearchGmDto[] = [];
  let last: string | null = null;
  for (const g of gms) {
    const n = passed.get(g.userId) ?? 0;
    if (n > 0 && items.length === SEARCH_GMS_PAGE) {
      more = true;
      break;
    }
    last = g.nickname;
    if (n === 0) continue;
    items.push({
      publicId: g.publicId,
      nickname: g.nickname,
      avatarUrl: g.avatarUrl,
      rating: g.overall === null ? null : round1(Number(g.overall)),
      games: n,
    });
  }
  return { items, nextCursor: more && last !== null ? encodeCursor(last) : null };
}
