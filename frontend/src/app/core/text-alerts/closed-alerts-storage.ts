/** Закриті в смузі попередження про тексти: `nri.textAlerts.closed.<userId>` → id тривог. */
const key = (userId: number): string => `nri.textAlerts.closed.${userId}`;

export function readClosedAlerts(userId: number): number[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key(userId)) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is number => typeof id === 'number') : [];
  } catch {
    return [];
  }
}

export function writeClosedAlerts(userId: number, ids: readonly number[]): void {
  try {
    localStorage.setItem(key(userId), JSON.stringify(ids));
  } catch {
    // Сховище недоступне (приватний режим, квота) — закрито до перезавантаження.
  }
}
