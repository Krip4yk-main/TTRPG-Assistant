import { eq } from 'drizzle-orm';
import { applyTour, parseTour, tourDto, type TourAction, type TourDto } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { retryDeadlock } from '../db/errors.js';
import { users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';

type Deps = Pick<AppDeps, 'db'>;
type Row = { status: string; tour: unknown };

function stateOf(u: Row | undefined) {
  if (u?.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED');
  return parseTour(u.tour);
}

/** `GET /api/me/tour`. */
export async function getTour({ db }: Deps, userId: number): Promise<TourDto> {
  const [u] = await db
    .select({ status: users.status, tour: users.tour })
    .from(users)
    .where(eq(users.id, userId));
  return tourDto(stateOf(u), new Date());
}

/** `POST /api/me/tour`: дія під блокуванням рядка — паралельні вкладки не гублять кроків. */
export async function changeTour(
  { db }: Deps,
  userId: number,
  action: TourAction,
): Promise<TourDto> {
  return retryDeadlock(() =>
    db.transaction(async (tx) => {
      const [u] = await tx
        .select({ status: users.status, tour: users.tour })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      const before = stateOf(u);
      // Час — після блокування: черга паралельних дій не дає старішого строку.
      const now = new Date();
      const after = applyTour(before, action, now);
      if (after !== before) await tx.update(users).set({ tour: after }).where(eq(users.id, userId));
      return tourDto(after, now);
    }),
  );
}
