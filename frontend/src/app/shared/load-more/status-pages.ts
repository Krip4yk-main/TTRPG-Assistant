/**
 * Список, згрупований за статусом, де частина груп (історія: завершене, відхилене…) приходить
 * із сервера сторінками, а решта — одразу вся (План 77). Курсор групи — id останнього запису.
 */
export type StatusCursors<S extends string> = Partial<Record<S, number>>;

export function withCursor<S extends string>(
  m: StatusCursors<S>,
  s: S,
  next: number | null,
): StatusCursors<S> {
  const copy = { ...m };
  if (next === null) delete copy[s];
  else copy[s] = next;
  return copy;
}

/**
 * Свіжий огляд замість старого списку, але вже довантажені старіші сторінки груп `paged`
 * лишаються (разом зі своїм курсором) — оновлення не скидає прокручене.
 */
export function mergeOverview<T extends { id: number }, S extends string>(
  prev: readonly T[] | null,
  prevCursors: StatusCursors<S>,
  fresh: { items: T[]; more: StatusCursors<S> },
  paged: readonly S[],
  statusOf: (item: T) => string,
): { items: T[]; cursors: StatusCursors<S> } {
  const items = [...fresh.items];
  let cursors = { ...fresh.more };
  const ids = new Set(items.map((a) => a.id));
  for (const s of paged) {
    const page = fresh.items.filter((a) => statusOf(a) === s);
    if (!page.length || fresh.more[s] === undefined) continue;
    const oldest = Math.min(...page.map((a) => a.id));
    const below = (prev ?? []).filter((a) => statusOf(a) === s && a.id < oldest && !ids.has(a.id));
    if (!below.length) continue;
    items.push(...below);
    cursors = withCursor(cursors, s, prevCursors[s] ?? null);
  }
  return { items, cursors };
}
