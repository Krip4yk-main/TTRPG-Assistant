import type { GameCardDto, GameGmDto, RestrictedGameDto } from './games.js';
import type { SessionDto } from './sessions.js';

/** Найбільше найближчих сесій у `PlayerGamesDto.upcoming`. */
export const PLAYER_UPCOMING_MAX = 20;

/** Найближча сесія гри, де глядач — активний учасник. */
export interface PlayerSessionDto {
  /** Та сама сесія, що в `GET /api/games/:id/sessions` (зокрема `myRsvp` і вікно початку). */
  session: SessionDto;
  game: Pick<
    GameCardDto,
    'id' | 'title' | 'coverUrl' | 'format' | 'city' | 'kind' | 'timezone' | 'ageRating'
  > & { gm: GameGmDto };
}

/** Гра з минулого гравця: завершена, скасована або та, де він уже не учасник. */
export interface PlayerArchiveGameDto {
  /** Те саме, що показує історія власного профілю (недоступна за віком — лише назва). */
  game: GameCardDto | RestrictedGameDto;
  /** Вийшов, виключений чи забанений до кінця гри (причина не розкривається). */
  former: boolean;
  /** Коли гра скінчилась для гравця: його вихід, інакше завершення чи скасування гри. */
  endedAt: string;
}

/** `GET /api/me/player-games/archive?cursor=&limit=`: новіші першими; `nextCursor: null` — кінець. */
export interface PlayerArchiveDto {
  items: PlayerArchiveGameDto[];
  nextCursor: string | null;
}

/**
 * `GET /api/me/player-games` — ігри, де людина гравець (не майстер).
 * - `upcoming` — до `PLAYER_UPCOMING_MAX` найближчих `scheduled` сесій, що ще не скінчились, ігор,
 *   які набирають чи йдуть; без ігор, недоступних за віком. RSVP приймається до `startsAt`;
 * - `current` — ігри з активною участю: набір, йде, пауза; за найближчою сесією, без неї — у кінці;
 * - `archive` — перша сторінка `GET /api/me/player-games/archive`.
 */
export interface PlayerGamesDto {
  upcoming: PlayerSessionDto[];
  current: (GameCardDto | RestrictedGameDto)[];
  archive: PlayerArchiveDto;
}
