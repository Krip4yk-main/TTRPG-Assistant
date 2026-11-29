import { and, asc, count, eq } from 'drizzle-orm';
import {
  SAVED_SEARCHES_MAX,
  savedFiltersSchema,
  savedSearchInputSchema,
  savedSearchPatchSchema,
  type SavedSearchesDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import { notificationPrefs, savedSearches, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { getPrefs } from '../notifications/notifications.service.js';

export async function listSavedSearches(deps: AppDeps, userId: number): Promise<SavedSearchesDto> {
  const rows = await deps.db
    .select()
    .from(savedSearches)
    .where(eq(savedSearches.userId, userId))
    .orderBy(asc(savedSearches.id));
  const prefs = await getPrefs(deps, userId);
  return {
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      filters: savedFiltersSchema.safeParse(r.filters).data ?? null,
      notify: r.notify,
      createdAt: r.createdAt.toISOString(),
    })),
    max: SAVED_SEARCHES_MAX,
    discovery: { site: prefs.site.discovery, telegram: prefs.telegram.discovery },
  };
}

/** X рядка користувача: межа кількості без гонок; неактивний (зокрема видалений) → 401. */
async function lockUser(tx: Tx, userId: number): Promise<void> {
  const [u] = await tx
    .select({ status: users.status })
    .from(users)
    .where(eq(users.id, userId))
    .for('update');
  if (u?.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED');
}

/**
 * Категорія «Нові ігри» вимкнена за замовчуванням: увімкнення зведення вмикає її на сайті й у
 * Telegram. Увімкненої на сайті не чіпаємо — вимкнений окремо Telegram лишається вимкненим.
 */
async function enableDiscovery(tx: Tx, userId: number): Promise<void> {
  const prefs = await getPrefs({ db: tx }, userId);
  if (prefs.site.discovery) return;
  const set = {
    site: { ...prefs.site, discovery: true },
    telegram: { ...prefs.telegram, discovery: true },
  };
  await tx
    .insert(notificationPrefs)
    .values({ userId, ...set, reminderOffsets: prefs.reminderOffsets })
    .onDuplicateKeyUpdate({ set });
}

export async function createSavedSearch(
  deps: AppDeps,
  userId: number,
  body: unknown,
): Promise<SavedSearchesDto> {
  const input = savedSearchInputSchema.parse(body);
  await deps.db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const [c] = await tx
      .select({ n: count() })
      .from(savedSearches)
      .where(eq(savedSearches.userId, userId));
    if ((c?.n ?? 0) >= SAVED_SEARCHES_MAX) throw new AppError(409, 'SAVED_SEARCH_LIMIT');
    await tx.insert(savedSearches).values({ userId, ...input, seenUntil: new Date() });
    if (input.notify) await enableDiscovery(tx, userId);
  });
  return listSavedSearches(deps, userId);
}

const own = (userId: number, id: number) =>
  and(eq(savedSearches.id, id), eq(savedSearches.userId, userId));

export async function updateSavedSearch(
  deps: AppDeps,
  userId: number,
  id: number,
  body: unknown,
): Promise<SavedSearchesDto> {
  const patch = savedSearchPatchSchema.parse(body);
  await deps.db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const [row] = await tx.select().from(savedSearches).where(own(userId, id)).for('update');
    if (!row) throw new AppError(404, 'NOT_FOUND');
    const set = {
      name: patch.name ?? row.name,
      filters: patch.filters ?? row.filters,
      notify: patch.notify ?? row.notify,
      // Зведення — лише про ігри, опубліковані після ввімкнення.
      seenUntil: patch.notify && !row.notify ? new Date() : row.seenUntil,
    };
    await tx.update(savedSearches).set(set).where(own(userId, id));
    if (patch.notify) await enableDiscovery(tx, userId);
  });
  return listSavedSearches(deps, userId);
}

/** Чужий чи неіснуючий → 404. */
export async function deleteSavedSearch(
  deps: AppDeps,
  userId: number,
  id: number,
): Promise<SavedSearchesDto> {
  const [res] = await deps.db.delete(savedSearches).where(own(userId, id));
  if (res.affectedRows === 0) throw new AppError(404, 'NOT_FOUND');
  return listSavedSearches(deps, userId);
}
