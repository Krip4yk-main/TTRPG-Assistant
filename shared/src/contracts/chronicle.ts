import type { GameGmDto, GameSystemRefDto } from './games.js';

/** Роль людини за тим столом. */
export type ChronicleRole = 'player' | 'gm';

/** Сесія, де людина справді була. */
export interface ChronicleSessionDto {
  id: number;
  gameId: number;
  title: string;
  /** ISO UTC. */
  startsAt: string;
  /** Скільки тривала, хв (майстер міг завершити раніше). */
  minutes: number;
  role: ChronicleRole;
  system: GameSystemRefDto | null;
  systemOther: string | null;
  format: 'online' | 'offline';
  /** Гравцю — майстер; видалений — нік `null`. */
  gm: GameGmDto | null;
  /** Скільки було гравців. */
  players: number;
  /** Початок підсумку — лише майстру й чинному учаснику. */
  summary: string | null;
  /** Ачівки, здобуті цією сесією (ключі каталогу). */
  achievements: string[];
}

/** Рік у числах (у поясі людини). Порівнянь з іншими немає. */
export interface YearRecapDto {
  year: number;
  played: number;
  led: number;
  minutes: number;
  games: number;
  /** Різні люди за спільним столом. */
  people: number;
  /** За спаданням; назва або «інша» система. */
  systems: { name: string; sessions: number }[];
  /** Гра, де сесій найбільше. */
  topGame: { gameId: number; title: string; sessions: number } | null;
  /** Сесій за місяцями, січень — перший. */
  months: number[];
  achievements: string[];
}

/** `GET /api/me/chronicle?year=`: без року — останній, де щось було. */
export interface ChronicleDto {
  /** Роки, де є сесії, за спаданням. */
  years: number[];
  year: number | null;
  recap: YearRecapDto | null;
  /** Новіші першими. */
  sessions: ChronicleSessionDto[];
}

/** `GET|PUT|DELETE /api/games/:id/play-again` (лише завершена гра). */
export interface PlayAgainDto {
  /** Людина грала в ній і може просити ще. */
  canWish: boolean;
  wished: boolean;
  /** Лише майстру: хто хоче ще. */
  wishers?: GameGmDto[];
}
