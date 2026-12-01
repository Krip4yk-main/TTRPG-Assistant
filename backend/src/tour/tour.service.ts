import { eq } from 'drizzle-orm';
import {
  applyTour,
  isTourLeft,
  parseTour,
  tourDto,
  type TourAction,
  type TourDto,
} from '@nri/shared';
import { awardUsers } from '../achievements/award.job.js';
import type { AppDeps } from '../app.js';
import { retryDeadlock } from '../db/errors.js';
import { users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import {
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { remindTour } from './tour-reminder.job.js';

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
  deps: Deps & Partial<Pick<AppDeps, 'env' | 'realtime'>>,
  userId: number,
  action: TourAction,
): Promise<TourDto> {
  const { dto, passed, reminder } = await retryDeadlock(() =>
    deps.db.transaction(async (tx) => {
      const [u] = await tx
        .select({ status: users.status, tour: users.tour })
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      const before = stateOf(u);
      // Час — після блокування: черга паралельних дій не дає старішого строку.
      const now = new Date();
      let after = applyTour(before, action, now);
      if (after !== before) await tx.update(users).set({ tour: after }).where(eq(users.id, userId));
      const passed = !!after?.finishedAt && !before?.finishedAt;
      // Пішли на іншу сторінку, не відповівши, — нагадування одразу.
      let reminder: NotificationRow | null = null;
      if (action.type === 'leave' && deps.env && after && isTourLeft(after)) {
        ({ state: after, row: reminder } = await remindTour({ env: deps.env }, tx, userId, after));
      }
      return { dto: tourDto(after, now), passed, reminder };
    }),
  );
  if (reminder) emitNotificationsNew(deps, [reminder]);
  const { env } = deps;
  if (passed && env) {
    // Ачівка — одразу; збій не валить дію, її додасть щоденний прохід.
    await awardUsers({ ...deps, env }, [userId], new Date()).catch((err: unknown) =>
      logger.error({ err }, 'tour achievement failed'),
    );
  }
  return dto;
}
