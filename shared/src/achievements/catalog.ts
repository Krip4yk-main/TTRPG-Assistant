/**
 * Ачівки: лише за факти, які сайт може підтвердити (проведені сесії, присутність, різні люди й
 * системи, пройдене навчання, заповнений календар, кидки сервера). Ніколи не за оцінки, гроші, X-Card, межі, скарги, вихід із гри чи вік. Ключі —
 * назавжди: видаляти й перевикористовувати не можна (вони в базі людей).
 */
export type AchievementSide = 'player' | 'gm' | 'community';

export interface AchievementDef {
  key: string;
  side: AchievementSide;
  /** Файл знаку `achievements/<icon>.svg`. */
  icon: string;
  /** Скільки треба (для прогресу); 1 — без прогресу. */
  target: number;
  /** Прихована: до здобуття видно лише «?». */
  hidden?: true;
  /** Відкриває рамку аватара з цим самим ключем. */
  frame?: true;
  /** Ступінь одного бейджа: показується лише найвищий здобутий. */
  group?: 'years';
  /**
   * Лише для перших `places` людей, що здобули `after` (за часом здобуття). Відкликана —
   * звільняє місце; коли місць немає, у прогресі її не видно.
   */
  limited?: { after: string; places: number };
}

/** Скільки перших майстрів і гравців сайту отримують «першу» ачівку. */
export const PIONEER_GM_PLACES = 10;
export const PIONEER_PLAYER_PLACES = 40;

/** Роки за столом: роки від реєстрації, у кожному з яких була хоч одна зарахована сесія. */
export const ACHIEVEMENT_YEARS = [1, 2, 3, 5, 7, 9, 10, 15, 20] as const;

const def = (
  key: string,
  side: AchievementSide,
  target = 1,
  extra: Pick<AchievementDef, 'hidden' | 'frame' | 'limited'> = {},
): AchievementDef => ({ key, side, icon: key, target, ...extra });

const CATALOG = [
  def('first_session', 'player'),
  def('sessions_10', 'player', 10),
  def('sessions_50', 'player', 50),
  def('sessions_150', 'player', 150, { frame: true }),
  def('systems_3', 'player', 3),
  def('systems_8', 'player', 8, { frame: true }),
  def('gms_5', 'player', 5),
  def('campaign_end', 'player'),
  def('campaign_20', 'player', 20, { frame: true }),
  def('kept_word_10', 'player', 10),
  def('both_sides', 'player'),
  def('both_formats', 'player'),
  def('gm_first', 'gm'),
  def('gm_10', 'gm', 10),
  def('gm_50', 'gm', 50),
  def('gm_150', 'gm', 150, { frame: true }),
  def('gm_players_10', 'gm', 10),
  def('gm_players_30', 'gm', 30, { frame: true }),
  def('gm_newcomers_5', 'gm', 5),
  def('gm_campaign_end', 'gm'),
  def('gm_summaries_10', 'gm', 10),
  def('tester', 'community'),
  def('tour_done', 'community'),
  def('full_table', 'community'),
  def('nat_20', 'community', 1, { hidden: true }),
  // План 55: календар.
  def('calendar_week', 'community'),
  def('calendar_ahead', 'community', 3),
  def('calendar_sync', 'community'),
  def('time_votes_5', 'community', 5),
  // План 55: кубики (зараховані кидки — поруч із сесією гри, де є ще хтось).
  def('dice_first', 'community'),
  def('dice_bag', 'community', 7),
  def('dice_100', 'community', 100),
  def('dice_crit', 'community', 1, { hidden: true }),
  def('dice_fail', 'community', 1, { hidden: true }),
  def('dice_odds', 'community', 1, { hidden: true }),
  def('dice_rise', 'community', 1, { hidden: true }),
  def('dice_fall', 'community', 1, { hidden: true }),
  def('dice_streak', 'community', 1, { hidden: true }),
  // Перші на сайті: місць обмаль, роздаються за часом першої зарахованої сесії.
  def('pioneer_gm', 'gm', 1, {
    frame: true,
    limited: { after: 'gm_first', places: PIONEER_GM_PLACES },
  }),
  def('pioneer_player', 'player', 1, {
    frame: true,
    limited: { after: 'first_session', places: PIONEER_PLAYER_PLACES },
  }),
] as const;

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  ...CATALOG,
  ...ACHIEVEMENT_YEARS.map((n): AchievementDef => ({
    key: `years_${n}`,
    side: 'community',
    icon: 'years',
    target: n,
    group: 'years',
  })),
];

const BY_KEY = new Map(ACHIEVEMENTS.map((a) => [a.key, a]));
export const achievementDef = (key: string): AchievementDef | undefined => BY_KEY.get(key);

/** Ачівки з обмеженою кількістю місць. */
export const LIMITED_ACHIEVEMENTS: readonly AchievementDef[] = ACHIEVEMENTS.filter(
  (a) => a.limited,
);

/** Рамки аватара (ключ ачівки, що її відкриває). */
export const ACHIEVEMENT_FRAMES: readonly string[] = ACHIEVEMENTS.filter((a) => a.frame).map(
  (a) => a.key,
);

/** Найбільше ачівок у вітрині профілю. */
export const ACHIEVEMENT_PINS_MAX = 5;

/** Здобуті для показу: невідомі (новіші) ключі відкинуто, з групи — лише найвищий ступінь. */
export function shownAchievements<T extends { key: string }>(earned: readonly T[]): T[] {
  const best = new Map<string, number>();
  for (const e of earned) {
    const d = achievementDef(e.key);
    if (d?.group) best.set(d.group, Math.max(best.get(d.group) ?? 0, d.target));
  }
  return earned.filter((e) => {
    const d = achievementDef(e.key);
    return d !== undefined && (!d.group || best.get(d.group) === d.target);
  });
}
