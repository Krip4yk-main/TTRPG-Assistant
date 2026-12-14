import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { and, asc, count, eq, lt } from 'drizzle-orm';
import {
  dayNumber,
  fromDayNumber,
  localDate,
  timePollAnswerSchema,
  timePollCreateSchema,
  timePollKeySchema,
  TIME_POLL_AHEAD_DAYS,
  TIME_POLL_ANSWERS_MAX,
  TIME_POLL_KEEP_DAYS,
  zonedToUtc,
  type TimePollAnswerCreatedDto,
  type TimePollCreatedDto,
  type TimePollDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { countAction } from '../marketing/traffic.js';
import { timePollAnswers, timePolls } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { assertNickname, assertPublicText } from '../text-guard/texts.js';

type Deps = Pick<AppDeps, 'db'>;
const DAY_MS = 86_400_000;
const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const newKey = () => randomBytes(24).toString('base64url');
/** 16 символів base64url (96 біт) — посилання не вгадати. */
const newToken = () => randomBytes(12).toString('base64url');

function sameHash(key: string | undefined, stored: string): boolean {
  if (!key) return false;
  const a = Buffer.from(hash(key));
  const b = Buffer.from(stored);
  return a.length === b.length && timingSafeEqual(a, b);
}

const dayOf = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return dayNumber(y, m, d);
};

/** `POST /api/time-polls`: перший день — від сьогодні (у поясі творця) до +60 днів. */
export async function createTimePoll(
  { db }: Deps,
  body: unknown,
  now = new Date(),
): Promise<TimePollCreatedDto> {
  const input = timePollCreateSchema.parse(body);
  const today = dayOf(localDate(now, input.timezone));
  const first = dayOf(input.startDate);
  if (first < today || first > today + TIME_POLL_AHEAD_DAYS) {
    throw new AppError(400, 'VALIDATION', { reason: 'TIME_POLL_DATES' });
  }
  assertPublicText('title', input.title);
  const last = fromDayNumber(first + input.days);
  const end = zonedToUtc({ ...last, hour: 0, minute: 0 }, input.timezone);
  const token = newToken();
  const adminKey = newKey();
  await db.insert(timePolls).values({
    token,
    adminHash: hash(adminKey),
    title: input.title,
    timezone: input.timezone,
    startDate: input.startDate,
    days: input.days,
    fromHour: input.fromHour,
    toHour: input.toHour,
    expiresAt: new Date(end.getTime() + TIME_POLL_KEEP_DAYS * DAY_MS),
  });
  return { token, adminKey };
}

async function pollByToken({ db }: Deps, token: string, now: Date) {
  const [p] = /^[A-Za-z0-9_-]{16}$/.test(token)
    ? await db.select().from(timePolls).where(eq(timePolls.token, token))
    : [];
  if (!p || p.expiresAt <= now) throw new AppError(404, 'NOT_FOUND');
  return p;
}

/** `GET /api/time-polls/:token`. */
export async function getTimePoll(
  deps: Deps,
  token: string,
  now = new Date(),
): Promise<TimePollDto> {
  const p = await pollByToken(deps, token, now);
  const answers = await deps.db
    .select({ id: timePollAnswers.id, name: timePollAnswers.name, cells: timePollAnswers.cells })
    .from(timePollAnswers)
    .where(eq(timePollAnswers.pollId, p.id))
    .orderBy(asc(timePollAnswers.id));
  return {
    token: p.token,
    title: p.title,
    timezone: p.timezone,
    startDate: p.startDate,
    days: p.days,
    fromHour: p.fromHour,
    toHour: p.toHour,
    answers,
    expiresAt: p.expiresAt.toISOString(),
  };
}

/** Ім'я перевіряється як нік; клітинки — лише в межах опитування, без повторів. */
function cleanAnswer(p: typeof timePolls.$inferSelect, body: unknown) {
  const input = timePollAnswerSchema.parse(body);
  const total = p.days * (p.toHour - p.fromHour);
  if (input.cells.some((c) => c >= total)) {
    throw new AppError(400, 'VALIDATION', { reason: 'TIME_POLL_CELLS' });
  }
  assertNickname(input.name);
  return { ...input, cells: [...new Set(input.cells)].sort((a, b) => a - b) };
}

/** `POST /api/time-polls/:token/answers`: до 30 відповідей на опитування. */
export async function addTimePollAnswer(
  deps: Deps,
  token: string,
  body: unknown,
  now = new Date(),
): Promise<TimePollAnswerCreatedDto> {
  const p = await pollByToken(deps, token, now);
  const { name, cells } = cleanAnswer(p, body);
  const key = newKey();
  const id = await deps.db.transaction(async (tx) => {
    // Рядок опитування під X: паралельні відповіді не перевищать ліміт.
    await tx
      .select({ id: timePolls.id })
      .from(timePolls)
      .where(eq(timePolls.id, p.id))
      .for('update');
    const [n] = await tx
      .select({ n: count() })
      .from(timePollAnswers)
      .where(eq(timePollAnswers.pollId, p.id));
    if ((n?.n ?? 0) >= TIME_POLL_ANSWERS_MAX) throw new AppError(409, 'TIME_POLL_FULL');
    const [res] = await tx
      .insert(timePollAnswers)
      .values({ pollId: p.id, name, cells, editHash: hash(key) })
      .$returningId();
    return res!.id;
  });
  return { id, key };
}

async function answerOf(deps: Deps, pollId: number, id: number) {
  const [a] = await deps.db
    .select()
    .from(timePollAnswers)
    .where(and(eq(timePollAnswers.id, id), eq(timePollAnswers.pollId, pollId)));
  if (!a) throw new AppError(404, 'NOT_FOUND');
  return a;
}

/** `PUT /api/time-polls/:token/answers/:id`: лише з ключем правки цієї відповіді. */
export async function updateTimePollAnswer(
  deps: Deps,
  token: string,
  id: number,
  body: unknown,
  now = new Date(),
): Promise<void> {
  const p = await pollByToken(deps, token, now);
  const a = await answerOf(deps, p.id, id);
  const { name, cells, key } = cleanAnswer(p, body);
  if (!sameHash(key, a.editHash)) throw new AppError(403, 'FORBIDDEN');
  await deps.db.update(timePollAnswers).set({ name, cells }).where(eq(timePollAnswers.id, id));
}

/** `DELETE /api/time-polls/:token/answers/:id`: ключ правки або ключ керування творця. */
export async function deleteTimePollAnswer(
  deps: Deps,
  token: string,
  id: number,
  body: unknown,
  now = new Date(),
): Promise<void> {
  const { key } = timePollKeySchema.parse(body);
  const p = await pollByToken(deps, token, now);
  const a = await answerOf(deps, p.id, id);
  if (!sameHash(key, a.editHash) && !sameHash(key, p.adminHash)) {
    throw new AppError(403, 'FORBIDDEN');
  }
  await deps.db.delete(timePollAnswers).where(eq(timePollAnswers.id, id));
}

/** `DELETE /api/time-polls/:token`: лише творець. */
export async function deleteTimePoll(
  deps: Deps,
  token: string,
  body: unknown,
  now = new Date(),
): Promise<void> {
  const { key } = timePollKeySchema.parse(body);
  const p = await pollByToken(deps, token, now);
  if (!sameHash(key, p.adminHash)) throw new AppError(403, 'FORBIDDEN');
  await deps.db.delete(timePolls).where(eq(timePolls.id, p.id));
}

/** Щоденна задача: прострочені опитування (відповіді — каскадом). */
export async function purgeTimePolls({ db }: Deps, now = new Date()): Promise<number> {
  const [res] = await db.delete(timePolls).where(lt(timePolls.expiresAt, now));
  return res.affectedRows;
}

const answerId = (raw: unknown): number => {
  const n = Number(raw);
  if (!/^\d{1,15}$/.test(String(raw)) || !Number.isSafeInteger(n)) {
    throw new AppError(404, 'NOT_FOUND');
  }
  return n;
};

/** Монтується на `/api/time-polls`; без входу. Ліміти з IP — у `app.ts`. */
export function timePollsRouter(deps: AppDeps): Router {
  const router = Router();
  router.post('/', async (req, res) => {
    const poll = await createTimePoll(deps, req.body);
    await countAction(deps, req, 'poll');
    res.status(201).json(poll);
  });
  router.get('/:token', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await getTimePoll(deps, req.params.token));
  });
  router.delete('/:token', async (req, res) => {
    await deleteTimePoll(deps, req.params.token, req.body);
    res.status(204).end();
  });
  router.post('/:token/answers', async (req, res) => {
    res.status(201).json(await addTimePollAnswer(deps, req.params.token, req.body));
  });
  router.put('/:token/answers/:id', async (req, res) => {
    await updateTimePollAnswer(deps, req.params.token, answerId(req.params.id), req.body);
    res.status(204).end();
  });
  router.delete('/:token/answers/:id', async (req, res) => {
    await deleteTimePollAnswer(deps, req.params.token, answerId(req.params.id), req.body);
    res.status(204).end();
  });
  return router;
}
