import { and, eq, gt, gte, inArray, lt, or } from 'drizzle-orm';
import {
  CAMPAIGN_PAUSED_REASON,
  expandOccurrences,
  SESSION_WINDOW_DAYS,
  SESSIONS_PAST_DAYS,
} from '@nri/shared';
import type { Db } from '../db/client.js';
import { games, gameSessions, notes } from '../db/schema/index.js';
import type { Tx } from '../applications/applications.rules.js';
import { logEvent } from '../events/events.service.js';
import { AppError } from '../http/errors.js';

type GameRow = typeof games.$inferSelect;
type Exec = Db | Tx;

const DAY_MS = 86_400_000;

/** Сесії матеріалізуються лише для ігор, що набирають або йдуть. */
const isRunning = (g: Pick<GameRow, 'status'>): boolean =>
  g.status === 'recruiting' || g.status === 'started';

function isDeadlock(err: unknown): boolean {
  for (let e: unknown = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const o = e as { code?: string; errno?: number };
    if (o.code === 'ER_LOCK_DEADLOCK' || o.errno === 1213) return true;
  }
  return false;
}

/**
 * Створює відсутні сесії правила (`origin='rule'`) для слотів у `[from, now + вікно)`.
 * Ідемпотентно за `UNIQUE(game_id, rule_starts_at)`: перенесена, скасована чи завершена
 * сесія зберігає свій `rule_starts_at`, тож її слот не створюється заново. Викликати під
 * блокуванням рядка гри (S чи X), щоб правило не змінилось між читанням і вставкою.
 */
export async function materializeForRow(
  exec: Exec,
  game: GameRow,
  now: Date,
  from: Date = new Date(now.getTime() - DAY_MS),
): Promise<number> {
  const startsAt = game.startsAt;
  // Без дати старту (чернетка) правило не розгортається.
  if (!isRunning(game) || startsAt === null) return 0;
  // Єдина сесія ваншота (`none`) створюється одразу, навіть за межами вікна.
  const to = new Date(
    Math.max(
      now.getTime() + SESSION_WINDOW_DAYS * DAY_MS,
      game.recurrence === 'none' ? startsAt.getTime() + 60_000 : 0,
    ),
  );
  const slots = expandOccurrences(
    {
      startsAt: startsAt.toISOString(),
      durationMinutes: game.durationMinutes,
      recurrence: game.recurrence,
      weekdays: game.weekdays,
      timezone: game.timezone,
    },
    from,
    to,
  );
  if (slots.length === 0) return 0;
  // Спершу — які слоти вже є (зазвичай усі): без вставки немає й блокувань індексу.
  const existing = await exec
    .select({ at: gameSessions.ruleStartsAt })
    .from(gameSessions)
    .where(
      and(
        eq(gameSessions.gameId, game.id),
        inArray(
          gameSessions.ruleStartsAt,
          slots.map((s) => s.start),
        ),
      ),
    );
  const have = new Set(existing.map((e) => e.at?.getTime()));
  const missing = slots.filter((s) => !have.has(s.start.getTime()));
  if (missing.length === 0) return 0;
  // IGNORE: паралельна матеріалізація могла вже вставити той самий слот.
  const [res] = await exec
    .insert(gameSessions)
    .ignore()
    .values(
      missing.map((s) => ({
        gameId: game.id,
        startsAt: s.start,
        durationMinutes: game.durationMinutes,
        // Вікно початку — з гри на момент матеріалізації (зміну вікна застосовує
        // `replaceRuleSessions`, як і зміну часу).
        startWindowMinutes: game.startWindowMinutes,
        origin: 'rule' as const,
        ruleStartsAt: s.start,
      })),
    );
  return res.affectedRows;
}

/**
 * Зсуває вікно сесій гри до `now` (старт гри, завершення сесії, перегляд списку).
 * Рядок гри — під спільним блокуванням: зміна правила (X) не перетнеться з матеріалізацією
 * за старим правилом.
 */
export async function materializeSessions(
  deps: { db: Db },
  gameId: number,
  now: Date = new Date(),
): Promise<number> {
  const run = () =>
    deps.db.transaction(async (tx) => {
      const [g] = await tx.select().from(games).where(eq(games.id, gameId)).for('share');
      return g ? materializeForRow(tx, g, now) : 0;
    });
  try {
    return await run();
  } catch (err) {
    // Дві одночасні вставки того самого слоту можуть зустрітись на блокуваннях індексу.
    if (!isDeadlock(err)) throw err;
    return run();
  }
}

/** Причина автоскасування сесії з нотатками, яку замінило нове правило розкладу. */
export const RULE_CHANGED_REASON = 'rule_changed';

/**
 * Прибирає сесії, які замінює нове правило. Сесії з нотатками (`notes.session_id` — CASCADE)
 * не видаляються, а скасовуються (`rule_changed`; уже скасовані зберігають свою причину) і
 * звільняють слот: `rule_starts_at = NULL` (NULL у UNIQUE не конфліктує), тож нове правило
 * може згенерувати той самий слот, а повторна матеріалізація їх не «впізнає». Решта —
 * видаляються. Повертає щойно скасовані (для подій `session.cancelled`).
 */
async function dropReplacedSessions(
  tx: Tx,
  where: ReturnType<typeof and>,
): Promise<CancelledSession[]> {
  const victims = await tx
    .select({ id: gameSessions.id, gameId: gameSessions.gameId, status: gameSessions.status })
    .from(gameSessions)
    .where(where)
    .for('update');
  if (victims.length === 0) return [];
  // Блокуюче читання: бачимо нотатки, закомічені після початку транзакції.
  const noted = await tx
    .selectDistinct({ id: notes.sessionId })
    .from(notes)
    .where(
      inArray(
        notes.sessionId,
        victims.map((v) => v.id),
      ),
    )
    .for('share');
  const keep = new Set(noted.map((n) => n.id));
  const kept = victims.filter((v) => keep.has(v.id));
  const gone = victims.filter((v) => !keep.has(v.id)).map((v) => v.id);
  if (gone.length) await tx.delete(gameSessions).where(inArray(gameSessions.id, gone));
  const toCancel = kept.filter((v) => v.status === 'scheduled');
  const alreadyCancelled = kept.filter((v) => v.status !== 'scheduled').map((v) => v.id);
  if (toCancel.length) {
    await tx
      .update(gameSessions)
      .set({ status: 'cancelled', cancelReason: RULE_CHANGED_REASON, ruleStartsAt: null })
      .where(
        inArray(
          gameSessions.id,
          toCancel.map((v) => v.id),
        ),
      );
  }
  if (alreadyCancelled.length) {
    await tx
      .update(gameSessions)
      .set({ ruleStartsAt: null })
      .where(inArray(gameSessions.id, alreadyCancelled));
  }
  return toCancel.map((v) => ({ id: v.id, gameId: v.gameId }));
}

/**
 * Запланована сесія ваншота вже на часі гри: оновлює лише її тривалість і вікно. `false` —
 * такої немає (час змінився, сесію скасовано чи її ще не створено).
 */
async function keepOneshotSession(tx: Tx, game: GameRow, startsAt: Date): Promise<boolean> {
  const [s] = await tx
    .select({ id: gameSessions.id, startWindowMinutes: gameSessions.startWindowMinutes })
    .from(gameSessions)
    .where(
      and(
        eq(gameSessions.gameId, game.id),
        eq(gameSessions.status, 'scheduled'),
        eq(gameSessions.startsAt, startsAt),
        eq(gameSessions.ruleStartsAt, startsAt),
      ),
    )
    .limit(1)
    .for('update');
  if (!s) return false;
  await tx
    .update(gameSessions)
    .set({
      durationMinutes: game.durationMinutes,
      startWindowMinutes: game.startWindowMinutes,
      // Нове вікно — нове нагадування майстру уточнити час.
      ...(s.startWindowMinutes !== game.startWindowMinutes ? { unpinnedRemindedAt: null } : {}),
    })
    .where(eq(gameSessions.id, s.id));
  return true;
}

/**
 * Нове правило розкладу (викликати в транзакції, що вже змінила рядок гри, тобто тримає
 * його X-блокування): прибирає майбутні сесії правила, які ще не чіпали (`scheduled`,
 * `origin='rule'`, не перенесені), і матеріалізує нові від `now`. Перенесені, скасовані,
 * завершені й ручні сесії лишаються. Сесії з нотатками не видаляються, а скасовуються
 * (`rule_changed`) — див. `dropReplacedSessions`.
 *
 * Ваншот має одну дійсну сесію: новий час замінює її `scheduled`- чи `cancelled`-сесію
 * (навіть перенесену чи минулу), а якщо сесію вже завершено — 409 `SESSION_INVALID_STATE`.
 * Час той самий (змінились лише тривалість чи вікно початку) — сесія лишається з оновленими
 * полями: відповіді учасників і нотатки зберігаються.
 */
export async function replaceRuleSessions(
  tx: Tx,
  game: GameRow,
  now: Date,
): Promise<CancelledSession[]> {
  if (game.kind === 'oneshot') {
    const [done] = await tx
      .select({ id: gameSessions.id })
      .from(gameSessions)
      .where(and(eq(gameSessions.gameId, game.id), eq(gameSessions.status, 'done')))
      .limit(1);
    if (done) throw new AppError(409, 'SESSION_INVALID_STATE');
    if (game.startsAt && (await keepOneshotSession(tx, game, game.startsAt))) return [];
    // Скасовані теж: інакше скасована сесія зі старим `rule_starts_at` блокувала б (UNIQUE)
    // нову, якщо час повернули рівно на той самий слот, — і гра лишилась би без сесії.
    const cancelled = await dropReplacedSessions(
      tx,
      and(
        eq(gameSessions.gameId, game.id),
        inArray(gameSessions.status, ['scheduled', 'cancelled']),
      ),
    );
    await materializeForRow(tx, game, now, game.startsAt ?? undefined);
    return cancelled;
  }
  const cancelled = await dropReplacedSessions(
    tx,
    and(
      eq(gameSessions.gameId, game.id),
      eq(gameSessions.status, 'scheduled'),
      eq(gameSessions.origin, 'rule'),
      eq(gameSessions.rescheduled, false),
      gt(gameSessions.startsAt, now),
    ),
  );
  await materializeForRow(tx, game, now, now);
  return cancelled;
}

/**
 * Відновлення кампейну після паузи (викликати в транзакції, що вже змінила рядок гри на
 * `started` з новим `startsAt`): правило перезапускається від нового `startsAt`.
 * - майбутні сесії, скасовані паузою (`campaign_paused`), без нотаток видаляються — зокрема
 *   ручні й перенесені (вони були `scheduled` на момент паузи); їх замінює новий розклад.
 *   З нотатками — лишаються скасованими й звільняють слот (`rule_starts_at = NULL`);
 * - сесії, які майстер скасував сам до паузи, лишаються скасованими зі своїм слотом: новий
 *   розклад їх не «воскрешає». Виняток — скасована сесія рівно на новому `startsAt`: її слот
 *   звільняється, інакше перша сесія після паузи не створилась би (UNIQUE);
 * - матеріалізуються сесії нового правила від `now`.
 */
export async function restartRuleAfterPause(tx: Tx, game: GameRow, now: Date): Promise<void> {
  const future = and(
    eq(gameSessions.gameId, game.id),
    eq(gameSessions.status, 'cancelled'),
    gt(gameSessions.startsAt, now),
  );
  const paused = await tx
    .select({ id: gameSessions.id })
    .from(gameSessions)
    .where(and(future, eq(gameSessions.cancelReason, CAMPAIGN_PAUSED_REASON)))
    .for('update');
  if (paused.length) {
    const noted = await tx
      .selectDistinct({ id: notes.sessionId })
      .from(notes)
      .where(
        inArray(
          notes.sessionId,
          paused.map((p) => p.id),
        ),
      )
      .for('share');
    const keep = new Set(noted.map((n) => n.id));
    const gone = paused.map((p) => p.id).filter((id) => !keep.has(id));
    if (gone.length) await tx.delete(gameSessions).where(inArray(gameSessions.id, gone));
  }
  await tx
    .update(gameSessions)
    .set({ ruleStartsAt: null })
    .where(
      and(
        future,
        or(
          eq(gameSessions.cancelReason, CAMPAIGN_PAUSED_REASON),
          game.startsAt === null ? undefined : eq(gameSessions.ruleStartsAt, game.startsAt),
        ),
      ),
    );
  await materializeForRow(tx, game, now, now);
}

/** Скасована сесія — для подій `session.cancelled` після коміту. */
export interface CancelledSession {
  id: number;
  gameId: number;
}

/** Сесія, скасована разом із грою: для ваншота її час іде в `game.cancelled`. */
export interface EndedSession extends CancelledSession {
  kind: GameRow['kind'];
  startsAt: Date;
  startWindowMinutes: number | null;
}

/**
 * Час скасованого ваншота (початок і вікно його сесії) для payload `game.cancelled`: учасники
 * бачать, коли гра мала бути, а сповіщення може бути терміновим. Кампейн — без часу.
 */
export function cancelledGameTime(
  gameId: number,
  rows: EndedSession[],
): { startsAt?: string; startWindowMinutes?: number } {
  const s = rows
    .filter((r) => r.gameId === gameId && r.kind === 'oneshot')
    .sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())[0];
  if (!s) return {};
  return {
    startsAt: s.startsAt.toISOString(),
    ...(s.startWindowMinutes !== null ? { startWindowMinutes: s.startWindowMinutes } : {}),
  };
}

/** Причини автоскасування майбутніх сесій разом зі зміною статусу гри. */
export type AutoCancelReason = 'game_finished' | 'game_cancelled' | typeof CAMPAIGN_PAUSED_REASON;

/**
 * Завершення, скасування чи пауза гри (викликати в транзакції, що тримає X-блокування гри):
 * майбутні `scheduled` сесії → `cancelled` з причиною `game_finished`/`game_cancelled`/
 * `campaign_paused`. Минулі `scheduled` лишаються як є (на паузі їх ще можна завершити; після
 * завершення чи скасування гри — ні). Скасування (`game_cancelled`) ваншота скасовує його
 * `scheduled`-сесію незалежно від часу: її вікно чи точний початок уже могли настати.
 */
export async function cancelFutureSessions(
  tx: Tx,
  gameIds: number[],
  now: Date,
  reason: AutoCancelReason,
): Promise<EndedSession[]> {
  if (gameIds.length === 0) return [];
  const rows = await tx
    .select({
      id: gameSessions.id,
      gameId: gameSessions.gameId,
      kind: games.kind,
      startsAt: gameSessions.startsAt,
      startWindowMinutes: gameSessions.startWindowMinutes,
    })
    .from(gameSessions)
    .innerJoin(games, eq(games.id, gameSessions.gameId))
    .where(
      and(
        inArray(gameSessions.gameId, gameIds),
        eq(gameSessions.status, 'scheduled'),
        reason === 'game_cancelled'
          ? or(gt(gameSessions.startsAt, now), eq(games.kind, 'oneshot'))
          : gt(gameSessions.startsAt, now),
      ),
    )
    .for('update');
  if (rows.length === 0) return [];
  await tx
    .update(gameSessions)
    .set({ status: 'cancelled', cancelReason: reason })
    .where(
      and(
        inArray(
          gameSessions.id,
          rows.map((r) => r.id),
        ),
        eq(gameSessions.status, 'scheduled'),
      ),
    );
  return rows;
}

/** Події `session.cancelled` для автоскасованих сесій (після коміту). */
export async function logSessionsCancelled(
  db: Db,
  /** `null` — без автора (гру закрила адміністрація). */
  userId: number | null,
  rows: CancelledSession[],
  reason: AutoCancelReason | typeof RULE_CHANGED_REASON,
): Promise<void> {
  for (const r of rows) {
    await logEvent(db, {
      type: 'session.cancelled',
      userId,
      entityType: 'session',
      entityId: r.id,
      // auto: скасовано разом із грою/правилом — окремого сповіщення немає (є про гру).
      payload: { gameId: r.gameId, reason, auto: true },
    });
  }
}

/** Початок вікна списку сесій: раніші — лише незавершені або сторінками. */
export const sessionsCutoff = (now: Date): Date =>
  new Date(now.getTime() - SESSIONS_PAST_DAYS * DAY_MS);

/** Сесії гри для списку: минулі `SESSIONS_PAST_DAYS` діб і всі майбутні (з перенесеними). */
export function sessionsWindow(gameId: number, now: Date) {
  return and(eq(gameSessions.gameId, gameId), gte(gameSessions.startsAt, sessionsCutoff(now)));
}

/** Старші за вікно списку, але не завершені (`scheduled`) — список показує найновіші з них. */
export function oldUnfinished(gameId: number, now: Date) {
  return and(
    eq(gameSessions.gameId, gameId),
    lt(gameSessions.startsAt, sessionsCutoff(now)),
    eq(gameSessions.status, 'scheduled'),
  );
}
