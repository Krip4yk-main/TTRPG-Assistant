import { and, asc, count, eq, gt, inArray, isNotNull, like, type SQL } from 'drizzle-orm';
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
import {
  BATCH,
  gmOverallSql,
  MAX_SCAN,
  notBlockedGm,
  searchConditions,
  selectableGm,
  type SlotRow,
} from './games.search.js';

/** Курсор — нік останнього переглянутого майстра (унікальний і публічний), base64url. */
const encodeCursor = (nickname: string) => Buffer.from(nickname, 'utf8').toString('base64url');

function decodeCursor(raw: string): string {
  const nickname = Buffer.from(raw, 'base64url').toString('utf8');
  if (!nickname || encodeCursor(nickname) !== raw) {
    throw new AppError(400, 'VALIDATION', { reason: 'INVALID_CURSOR' });
  }
  return nickname;
}

const toDto = (
  g: {
    publicId: string;
    nickname: string;
    avatarUrl: string | null;
    overall: number | null;
    regulars: boolean | null;
  },
  games: number,
): SearchGmDto => ({
  publicId: g.publicId,
  nickname: g.nickname,
  avatarUrl: g.avatarUrl,
  rating: g.overall === null ? null : round1(Number(g.overall)),
  ...(g.overall !== null && g.regulars ? { regulars: true as const } : {}),
  games,
});

/** Вибрані майстри незалежно від ігор: усі, кого глядач ще може вибрати. */
async function withoutGames(deps: AppDeps, userId: number | undefined, person: SQL[]) {
  const rows = await deps.db
    .select({
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      overall: gmOverallSql,
      regulars: publishedRatings.regulars,
    })
    .from(users)
    .leftJoin(
      publishedRatings,
      and(eq(publishedRatings.userId, users.id), eq(publishedRatings.role, 'gm')),
    )
    .where(and(...person, userId === undefined ? undefined : notBlockedGm(deps, userId, users.id)))
    .orderBy(asc(users.nickname));
  return rows.map((r) => ({ ...r, nickname: r.nickname! }));
}

/**
 * Майстри, чиї ігри цей глядач знайде пошуком за рештою фільтрів (умови — ті самі,
 * `searchConditions`), за ніком. Гра, недоступна глядачеві за віком, майстра не відкриває; видалені
 * й забанені майстри не показуються.
 *
 * Фільтри в пам'яті (дати, календар): за запит — до `BATCH` майстрів-кандидатів, разом не більше
 * `MAX_SCAN` їхніх ігор (у майстра з більшою кількістю рахуються перші `MAX_SCAN`). Майстри
 * перевіряються по черзі, доки сторінка не повна, а ігри кожного — всі разом, тож `games` — точна
 * кількість; сторінка може бути коротшою (навіть порожньою) з курсором — продовжуйте з ним.
 *
 * `publicIds` (підписи вибраних) — одна сторінка, зокрема й майстри без ігор (`withoutGames`).
 */
export async function searchGms(
  deps: AppDeps,
  user: SessionUser | undefined,
  body: unknown,
): Promise<SearchGmsDto> {
  const input = searchGmsInputSchema.parse(body);
  const { publicIds } = input;
  const after = input.cursor === undefined || publicIds ? null : decodeCursor(input.cursor);
  // Майстрів фільтра (і виключених) показуємо далі — щоб їх можна було перемкнути.
  const filters = { ...input.filters, gmPublicIds: undefined, excludeGmPublicIds: undefined };
  const { base, filter } = await searchConditions(deps, user?.userId, filters, true);
  if (publicIds?.length === 0) return { items: [], nextCursor: null };
  const person: SQL[] = [selectableGm, isNotNull(users.nickname)];
  if (publicIds) person.push(inArray(users.publicId, publicIds));
  if (input.q) person.push(like(users.nickname, `%${escapeLike(input.q)}%`));
  const batch = filter ? BATCH : SEARCH_GMS_PAGE;
  const found = await deps.db
    .select({
      userId: users.id,
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      overall: gmOverallSql,
      regulars: publishedRatings.regulars,
      n: count(),
    })
    .from(games)
    .innerJoin(users, eq(users.id, games.gmUserId))
    .leftJoin(
      publishedRatings,
      and(eq(publishedRatings.userId, games.gmUserId), eq(publishedRatings.role, 'gm')),
    )
    .where(and(...base, ...person, after === null ? undefined : gt(users.nickname, after)))
    .groupBy(
      users.id,
      users.publicId,
      users.nickname,
      users.avatarUrl,
      publishedRatings.units,
      publishedRatings.overall,
      publishedRatings.regulars,
    )
    .orderBy(asc(users.nickname))
    .limit(batch + 1);

  let more = found.length > batch;
  let gms = found.slice(0, batch).map((g) => ({ ...g, nickname: g.nickname! }));
  const rowsOf = new Map<number, SlotRow[]>();
  if (filter && gms.length) {
    let total = 0;
    const fits = gms.findIndex((g, i) => (total += g.n) > MAX_SCAN && i > 0);
    // Вибраних — до 10: усі разом (межа — лише на кількість ігор).
    if (fits !== -1 && !publicIds) {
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
    for (const r of rows) {
      const own = rowsOf.get(r.gmUserId);
      if (own) own.push(r);
      else rowsOf.set(r.gmUserId, [r]);
    }
  }

  const items: SearchGmDto[] = [];
  let last: string | null = null;
  for (const g of gms) {
    const own = rowsOf.get(g.userId) ?? [];
    if (items.length === SEARCH_GMS_PAGE) {
      // Досить знати, чи є ще хтось: до першої придатної гри.
      if (!filter || own.some((r) => filter(r).pass)) {
        more = true;
        break;
      }
      last = g.nickname;
      continue;
    }
    last = g.nickname;
    const n = filter ? own.filter((r) => filter(r).pass).length : g.n;
    if (n > 0) items.push(toDto(g, n));
  }
  if (publicIds) {
    const listed = new Set(items.map((i) => i.publicId));
    const rest = (await withoutGames(deps, user?.userId, person)).filter(
      (g) => !listed.has(g.publicId),
    );
    items.push(...rest.map((g) => toDto(g, 0)));
    return { items, nextCursor: null };
  }
  return { items, nextCursor: more && last !== null ? encodeCursor(last) : null };
}
