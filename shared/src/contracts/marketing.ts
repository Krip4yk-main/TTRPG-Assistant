/** Дайджест тижня для каналу й соцмереж (`GET /api/admin/digest`). */
export interface WeeklyDigestDto {
  /** Початок і кінець вікна (ISO UTC). */
  from: string;
  to: string;
  /** Скільки ігор у тексті. */
  count: number;
  /** Готовий текст: заголовок, рядок гри й посилання окремим рядком, «Усі ігри». */
  text: string;
  /** Ігри добірки, найближчі першими (для «Гри тижня»). */
  games: { id: number; title: string }[];
}
