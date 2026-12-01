import { and, eq, sql } from 'drizzle-orm';
import {
  ACCEPTED_LEGAL_DOCS,
  LEGAL_DOCS,
  type AcceptedLegal,
  type AcceptedLegalDoc,
  type AcceptLegalInput,
  type LegalDoc,
  type MeDto,
  type UserRole,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { legalAcceptances } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { assertLiveUser } from './live-account.js';

type DbLike = Db | Tx;

/** Записує прийняття чинної редакції; повтор лишає першу дату. */
export async function recordAcceptance(q: DbLike, userId: number, doc: LegalDoc): Promise<void> {
  await q
    .insert(legalAcceptances)
    .values({ userId, doc, version: LEGAL_DOCS[doc], acceptedAt: new Date() })
    .onDuplicateKeyUpdate({ set: { userId: sql`${legalAcceptances.userId}` } });
}

/**
 * Прийняте при реєстрації: лише чинні редакції. Решту (старий сайт без поля, інша редакція)
 * попросить плашка — реєстрації це не заважає. Повертає записане.
 */
export async function recordRegistration(
  tx: Tx,
  userId: number,
  accepted: AcceptedLegal | undefined,
): Promise<AcceptedLegalDoc[]> {
  const docs = ACCEPTED_LEGAL_DOCS.filter((d) => accepted?.[d] === LEGAL_DOCS[d]);
  for (const d of docs) await recordAcceptance(tx, userId, d);
  return docs;
}

/** Документи, чию чинну редакцію людина прийняла. */
async function currentAcceptances(q: DbLike, userId: number): Promise<Set<LegalDoc>> {
  const rows = await q
    .select({ doc: legalAcceptances.doc, version: legalAcceptances.version })
    .from(legalAcceptances)
    .where(eq(legalAcceptances.userId, userId));
  return new Set(rows.filter((r) => r.version === LEGAL_DOCS[r.doc]).map((r) => r.doc));
}

/** Правова частина `MeDto`. */
export async function legalState(
  q: DbLike,
  userId: number,
  role: UserRole,
): Promise<Required<Pick<MeDto, 'legalPending' | 'limitsConsent' | 'staffPending'>>> {
  const accepted = await currentAcceptances(q, userId);
  return {
    legalPending: ACCEPTED_LEGAL_DOCS.filter((d) => !accepted.has(d)),
    limitsConsent: accepted.has('limits'),
    staffPending: role !== 'user' && !accepted.has('staff'),
  };
}

/** `POST /api/me/legal`: лише чинна редакція (іншої людина не бачила) — інакше 400. */
export async function acceptLegal(
  { db }: Pick<AppDeps, 'db'>,
  userId: number,
  { doc, version }: AcceptLegalInput,
): Promise<void> {
  if (version !== LEGAL_DOCS[doc]) {
    throw new AppError(400, 'VALIDATION', { reason: 'LEGAL_VERSION', version: LEGAL_DOCS[doc] });
  }
  await db.transaction(async (tx) => {
    await assertLiveUser(tx, userId);
    await recordAcceptance(tx, userId, doc);
  });
}

/**
 * Згода на «Мої межі» під час їх збереження (рядок користувача під X): порожні — відкликають усі
 * редакції, непорожні — з щойно даною (`consent`) або чинною згодою, інакше 422.
 */
export async function applyLimitsConsent(
  tx: Tx,
  userId: number,
  limits: string[],
  consent: string | undefined,
): Promise<void> {
  if (limits.length === 0) {
    await tx
      .delete(legalAcceptances)
      .where(and(eq(legalAcceptances.userId, userId), eq(legalAcceptances.doc, 'limits')));
    return;
  }
  if (consent === LEGAL_DOCS.limits) return recordAcceptance(tx, userId, 'limits');
  if (consent === undefined && (await currentAcceptances(tx, userId)).has('limits')) return;
  throw new AppError(422, 'LIMITS_CONSENT_REQUIRED', { version: LEGAL_DOCS.limits });
}
