import { BAN_WIPE_AFTER_APPEAL_DAYS, BAN_WIPE_DAYS, type SanctionAppealStatus } from '@nri/shared';

const DAY_MS = 86_400_000;

/** Чинна санкція-бан з її апеляцією. */
export interface BanRow {
  startsAt: Date;
  endsAt: Date | null;
  wipeNotifiedAt: Date | null;
  appealStatus: SanctionAppealStatus | null;
  appealDecidedAt: Date | null;
}

/** Кінець строку постійного бану: 30 днів від його початку, але й від попередження. */
export function banWipeAt(b: Pick<BanRow, 'startsAt' | 'wipeNotifiedAt'>): Date | null {
  if (!b.wipeNotifiedAt) return null;
  const from = Math.max(b.startsAt.getTime(), b.wipeNotifiedAt.getTime());
  return new Date(from + BAN_WIPE_DAYS * DAY_MS);
}

/**
 * Стирання за чинними банами людини (`bans` порожній — бан лише прапорцем): `at` — коли; `paused` —
 * апеляція не закрита відмовою; `null` без паузи — не призначено (тимчасовий бан, ще не
 * попереджено, персонал). Кілька постійних банів — найпізніший строк.
 */
export function wipePlan(role: string, bans: BanRow[]): { at: Date | null; paused: boolean } {
  const none = { at: null, paused: false };
  const permanent = bans.filter((b) => b.endsAt === null);
  if (role !== 'user' || permanent.length === 0) return none;
  if (bans.some((b) => b.appealStatus !== null && b.appealStatus !== 'rejected')) {
    return { at: null, paused: true };
  }
  let at = 0;
  for (const b of permanent) {
    const end = banWipeAt(b);
    if (!end) return none;
    const decided = b.appealDecidedAt
      ? b.appealDecidedAt.getTime() + BAN_WIPE_AFTER_APPEAL_DAYS * DAY_MS
      : 0;
    at = Math.max(at, end.getTime(), decided);
  }
  return { at: new Date(at), paused: false };
}
