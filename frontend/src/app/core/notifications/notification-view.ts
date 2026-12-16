import {
  GAME_TERM_FIELDS,
  isUnmutable,
  NOT_HELD_REASON,
  NOTIFICATION_TYPES,
  REMINDER_OFFSETS,
  type NotificationCategory,
  type NotificationDto,
  type NotificationType,
  shownAchievements,
} from '@nri/shared';
import { achievementText } from '../achievements/achievement-view';
import { formatDateTime, formatWindow } from '../i18n/dates';

/** Коди причин (а не текст майстра), які бекенд кладе в `params.reason`. */
export const NOTIFICATION_REASON_CODES = ['account_deleted'] as const;

/** Типи з окремим текстом для `reason = account_deleted` (`notifications.<type>_account_deleted`). */
export const ACCOUNT_DELETED_VARIANTS: readonly NotificationType[] = [
  'application.withdrawn',
  'member.left',
  'game.cancelled',
];

/**
 * Типи, у тексті яких є `{{actor}}`: без автора (система чи видалений акаунт) — окремий текст
 * без «від Хтось» (`notifications.<type>_anonymous`).
 */
export const ANONYMOUS_VARIANTS: readonly NotificationType[] = [
  'game.invited',
  'application.created',
  'application.withdrawn',
  'application.pending_reminder',
  'member.left',
  'session.rsvp_declined',
  'game.new_member_briefing',
  'session.replacement_call',
  'club.gm_invited',
  'club.gm_answered',
  'club.gm_requested',
  'venue.table_requested',
  'venue.table_released',
];

/** Жанри з власною подякою після завершення гри (`notifications.thanks.<slug>`). */
export const THANKS_GENRES = [
  'fantasy',
  'dark-fantasy',
  'horror',
  'cyberpunk',
  'scifi',
  'postapoc',
  'steampunk',
  'noir',
  'historical',
  'superhero',
  'comedy',
] as const;

const CATEGORY_ICONS: Record<NotificationCategory, string> = {
  applications: 'assignment',
  members: 'group',
  sessions: 'event',
  reminders: 'alarm',
  games: 'casino',
  ratings: 'star',
  moderation: 'shield',
  schedule: 'how_to_vote',
  discovery: 'travel_explore',
  achievements: 'military_tech',
  replacements: 'person_search',
};

const isType = (t: string): t is NotificationType =>
  (NOTIFICATION_TYPES as readonly string[]).includes(t);
const isReasonCode = (r: string): boolean =>
  (NOTIFICATION_REASON_CODES as readonly string[]).includes(r);

/** Ключ i18n із параметрами. */
export interface Translatable {
  key: string;
  params?: Record<string, string | number>;
}

/**
 * Дані для показу сповіщення: ключ тексту й значення параметрів. `game`/`actor` = `null` —
 * шаблон підставляє перекладені «без назви» / «Хтось» (видалений акаунт або система).
 */
export interface NotificationView {
  key: string;
  game: string | null;
  actor: string | null;
  /** Початок сесії; з вікном початку — проміжок «5 груд. 2026 р., 18:00–21:00». */
  when: string | null;
  /**
   * `when` — приблизний час (вікно): у тексті — з позначкою «час уточнюється»
   * (`notifications.approxTime`).
   */
  whenApprox: boolean;
  /**
   * Скасований ваншот (`game.cancelled` з часом): коли гра мала бути — окремий рядок; інакше `null`.
   */
  gameWas: string | null;
  /** Старий час перенесеної сесії; з вікном — проміжок, як `when`. */
  from: string | null;
  /** Ключ фрази «за годину» тощо (лише для нагадувань). */
  offset: Translatable | null;
  /**
   * Додатковий рядок «Причина: …»: перекладений код (`notifications.reasons.<code>`) або текст
   * майстра як є; обидва — «код — текст» (пауза кампейну: причина зі списку й пояснення).
   */
  reason: { code: string | null; text: string | null } | null;
  /** Подяка після завершення гри. */
  thanksKey: string | null;
  /** Кого запрошують оцінити (`rating.member_left`); `null` — «Хтось». */
  ratee: string | null;
  /** Строк оцінювання (`rating.*` з `closesAt`) — рядок «Оцінити можна до …». */
  closes: string | null;
  /** Скільки ще відсутніх, крім першого (`session.rsvp_declined`); інакше 0. */
  count: number;
  /** «3 нові скарги» (`moderation.digest`); немає — `null`. */
  complaints: Translatable | null;
  /** «1 нова апеляція» (`moderation.digest`); немає (зокрема у старих зведеннях) — `null`. */
  appeals: Translatable | null;
  /** «2 підозрілі тексти» (`moderation.digest`, План 37); немає — `null`. */
  texts: Translatable | null;
  /** Ключ назви типу санкції (`sanction.*`, `notifications.sanction.types.<type>`); інакше null. */
  sanction: string | null;
  /** Кінець санкції (`sanction.imposed`); безстрокова — окремий текст `_permanent`. */
  until: string | null;
  /** Що змінилось в умовах гри (`game.terms_changed`): ключі назв полів — окремим рядком. */
  changed: string[];
  /** Здобуті ачівки (`achievement.earned`): ключі назв — окремим рядком. */
  achievements: string[];
  /** Нові ігри (`search.digest`): одна — назвою в рядку, кілька — посиланнями під ним. */
  games: { id: number; title: string }[];
  /** Нових ігор більше, ніж у `games`. */
  moreGames: boolean;
  /** Початок підсумку сесії (`session.summary`) — окремим рядком, як є. */
  excerpt: string | null;
  /**
   * Швидкі дії під сповіщенням — посилання на сторінку гри з `?action=…` (нагадування про
   * довгу паузу: відновити, оголосити донабір, завершити); інакше порожньо.
   */
  actions: NotificationActionView[];
  icon: string;
}

export interface NotificationActionView {
  labelKey: string;
  /** Значення `?action=` на сторінці гри. */
  action: string;
}

/** Дії нагадування про довгу паузу — ті самі, що на панелі паузи сторінки гри. */
const LONG_PAUSE_ACTIONS: readonly NotificationActionView[] = [
  { labelKey: 'games.actions.resume', action: 'resume' },
  { labelKey: 'games.actions.recruit', action: 'recruit' },
  { labelKey: 'games.pause.panel.finish', action: 'finish' },
];

const plural = new Intl.PluralRules('uk-UA');

/** Короткі назви ключів зведення для набору частин; решта — самі частини через `_`. */
const DIGEST_KEYS: Record<string, string> = {
  complaints_appeals: 'both',
  complaints_appeals_texts: 'all',
};

/** Кількість із правильною формою множини; 0 чи немає — `null`. */
function digestUnit(
  kind: 'complaints' | 'appeals' | 'texts',
  n: number | undefined,
): Translatable | null {
  if (!n) return null;
  return { key: `notifications.moderation.units.${kind}.${plural.select(n)}`, params: { n } };
}

/** Текст сповіщення з типу й знімка параметрів; дати — у поясі `timeZone` глядача. */
export function notificationView(n: NotificationDto, timeZone: string): NotificationView {
  const p = n.params ?? {};
  const reason = p.reason ?? null;
  const view: NotificationView = {
    key: 'notifications.generic',
    game: p.gameTitle || null,
    actor: p.actor?.nickname || null,
    when: p.startsAt ? formatWindow(p.startsAt, p.startWindowMinutes, timeZone) : null,
    whenApprox: !!p.startsAt && !!p.startWindowMinutes,
    gameWas: null,
    from: p.from ? formatWindow(p.from, p.fromWindowMinutes, timeZone) : null,
    offset: null,
    reason: null,
    thanksKey: null,
    ratee: p.ratee?.nickname || null,
    closes: null,
    count: p.count ?? 0,
    complaints: null,
    appeals: null,
    texts: null,
    sanction: null,
    until: null,
    changed: [],
    achievements: [],
    games: p.games ?? [],
    moreGames: p.more === true,
    excerpt: null,
    actions: [],
    icon: CATEGORY_ICONS[n.category] ?? 'notifications',
  };
  if (!isType(n.type)) return view;

  view.key = `notifications.${n.type}`;
  if (reason && isReasonCode(reason)) {
    if (reason === 'account_deleted' && ACCOUNT_DELETED_VARIANTS.includes(n.type)) {
      view.key = `notifications.${n.type}_${reason}`;
    } else {
      view.reason = { code: reason, text: null };
    }
  } else if (reason === NOT_HELD_REASON) {
    // Сесію скасовано заднім числом: насправді не відбулася (План 80).
    view.key = 'notifications.session.not_held';
  } else if (reason && n.type === 'session.cancelled') {
    // Текст майстра (його й так бачать учасники в сесії) — показується як є.
    view.reason = { code: null, text: reason };
  }
  if (
    view.key === `notifications.${n.type}` &&
    !view.actor &&
    ANONYMOUS_VARIANTS.includes(n.type)
  ) {
    view.key = `notifications.${n.type}_anonymous`;
  }

  if (n.type === 'session.reminder' && p.offsetMin !== undefined) {
    view.offset = (REMINDER_OFFSETS as readonly number[]).includes(p.offsetMin)
      ? { key: `notifications.offset.${p.offsetMin}` }
      : { key: 'notifications.offset.other', params: { n: p.offsetMin } };
  }

  // Пауза кампейну: причина зі списку й пояснення майстра (їх бачать учасники гри).
  if (n.type === 'game.paused' && (p.pauseReason || p.note)) {
    view.reason = {
      code: p.pauseReason ? `pause.${p.pauseReason}` : null,
      text: p.note || null,
    };
  }
  // Нагадування про календар тому, хто підключив лише імпорт iCal (як у боті).
  if (n.type === 'calendar.empty' && p.hasImport === true) {
    view.key = 'notifications.calendar.empty_imported';
  }
  // «Не буду» кількох учасників одним сповіщенням — «X та ще N» (як у боті).
  if (n.type === 'session.rsvp_declined' && (p.count ?? 0) > 0) {
    view.key = 'notifications.session.rsvp_declined_many';
  }
  // Закриття голосування — за переможцем і причиною (як у боті).
  if (n.type === 'poll.closed') {
    if (!p.startsAt) view.key = 'notifications.poll.closed_nowinner';
    else if (p.closeReason === 'all_voted' || p.closeReason === 'deadline') {
      view.key = `notifications.poll.closed_${p.closeReason}`;
    }
  }
  // Зведення модерації: лише ненульові частини (як у боті).
  if (n.type === 'moderation.digest') {
    view.complaints = digestUnit('complaints', p.count);
    view.appeals = digestUnit('appeals', p.appeals);
    view.texts = digestUnit('texts', p.texts);
    const part = [view.complaints && 'complaints', view.appeals && 'appeals', view.texts && 'texts']
      .filter(Boolean)
      .join('_');
    if (part) view.key = `notifications.moderation.digest_${DIGEST_KEYS[part] ?? part}`;
  }
  // Ачівки: назви (невідомі — від новішого сервера — пропускаються) окремим рядком.
  if (n.type === 'achievement.earned') {
    const keys = shownAchievements((p.achievements ?? []).map((key) => ({ key })));
    if (p.firstAchievements && keys.length > 1) {
      // Перший підрахунок за все зігране: скільки, а не довгий перелік назв.
      view.key = 'notifications.achievement.first';
      view.count = keys.length;
    } else {
      if (keys.length > 1) view.key = 'notifications.achievement.earned_many';
      view.achievements = keys.map((k) => achievementText(k.key).nameKey);
    }
  }
  if (n.type === 'year.recap') {
    view.count = p.year ?? 0;
    view.icon = 'menu_book';
  }
  // Розклад: календарні нагадування й «не буду» — власні значки замість загального.
  if (n.type === 'calendar.empty' || n.type === 'calendar.import_broken') {
    view.icon = n.type === 'calendar.empty' ? 'edit_calendar' : 'sync_problem';
  } else if (n.type === 'session.rsvp_declined') {
    view.icon = 'event_busy';
  } else if (n.type === 'staff.telegram_required') {
    // Персоналу без Telegram — до налаштувань акаунта (прив'язка способів входу).
    view.icon = 'link';
  } else if (n.type === 'tour.reminder') {
    view.icon = 'school';
  } else if (n.type === 'account.erase_soon') {
    view.until = p.eraseAt ? formatDateTime(p.eraseAt, timeZone) : null;
    view.icon = 'person_off';
  } else if (n.type === 'complaint.urgent') {
    view.key = `notifications.complaint.urgent${p.guest ? '_guest' : ''}`;
    view.icon = 'priority_high';
  } else if (n.type === 'partnership.ending') {
    // Партнери (План 82): назва партнера — у місці назви гри, дата кінця — у `until` (ДД.ММ.РРРР).
    view.game = p.partnerName || null;
    view.until = p.endsOn ? p.endsOn.split('-').reverse().join('.') : null;
    view.icon = 'handshake';
  } else if (n.type.startsWith('venue.')) {
    // Заклади (План 86): назва закладу — у `until`, гра — як завжди.
    view.until = p.partnerName || null;
    if (n.type === 'venue.table_answered' && p.accepted !== undefined) {
      view.key = `notifications.venue.table_answered_${p.accepted ? 'accepted' : 'declined'}`;
    }
    // Причина відмови закладу — окремим рядком «Причина: …».
    if (n.type === 'venue.table_answered' && p.accepted === false && p.reason) {
      view.reason = { code: null, text: p.reason };
    }
    view.icon = 'storefront';
  } else if (n.type === 'partner.profile_updated') {
    // Кабінет партнера (План 92): назва партнера — у місці назви гри.
    view.game = p.partnerName || null;
    view.icon = 'storefront';
  } else if (n.type === 'convention.promoted' || n.type === 'convention.cancelled') {
    // Конвенти (План 91): слот — у місці назви гри, назва конвенту — у `until`.
    view.until = p.partnerName || null;
    view.icon = n.type === 'convention.cancelled' ? 'event_busy' : 'event_seat';
  } else if (n.type === 'event.promoted' || n.type === 'event.cancelled') {
    // Ігротека (План 85): стіл — у місці назви гри, назва ігротеки — у `until`.
    view.until = p.partnerName || null;
    view.icon = n.type === 'event.cancelled' ? 'event_busy' : 'event_seat';
  } else if (n.type.startsWith('club.')) {
    // Клуби (План 84): назва клубу — у місці назви гри.
    view.game = p.partnerName || null;
    if (n.type === 'club.gm_answered' && p.accepted !== undefined && p.actor?.nickname) {
      view.key = `notifications.club.gm_answered_${p.accepted ? 'accepted' : 'declined'}`;
    }
    if (n.type === 'club.request_answered' && p.accepted !== undefined) {
      view.key = `notifications.club.request_answered_${p.accepted ? 'accepted' : 'declined'}`;
    }
    view.icon = 'groups';
  } else if (n.type === 'report.guest') {
    view.icon = 'flag';
  } else if (n.type === 'game.dice_suspicious') {
    // Лише адміністрації: пояснення, що саме підозріле.
    view.key = `notifications.game.dice_suspicious_${p.diceReason === 'off_session' ? 'off_session' : 'roll_spam'}`;
    view.icon = 'casino';
  } else if (n.type === 'game.content_removed' || n.type === 'game.content_restored') {
    if (p.part) view.key = `notifications.${n.type}_${p.part}`;
    if (reason) view.reason = { code: null, text: reason };
    view.icon = n.type === 'game.content_removed' ? 'hide_source' : 'restore_page';
  } else if (n.type === 'game.converted_to_campaign' && p.gameKind === 'module') {
    // Ваншот став модулем, а не кампанією.
    view.key = 'notifications.game.converted_to_campaign_module';
  } else if (n.type === 'session.first_rsvp' && p.noTime === true) {
    // Прийняли, але часу першої сесії ще немає — «нагадайте майстру».
    view.key = 'notifications.session.first_rsvp_notime';
  } else if (n.type === 'complaint.resolved' && p.replied === true) {
    // Розглянуто з поясненням адміністрації (текст — на «Моїх зверненнях»).
    view.key = 'notifications.complaint.resolved_replied';
  } else if (n.type === 'complaint.replied' || n.type === 'tester.replied') {
    view.icon = 'forum';
  } else if (n.type === 'tester.report') {
    // Звіт тестувальника (dev-сервер) — веде до «Звітів тестерів» в адмінці.
    view.icon = 'bug_report';
  }
  // Зміна умов гри: назви полів (невідомі — від новішого сервера — пропускаються).
  if (n.type === 'game.terms_changed') {
    if (p.applicant === true) view.key = 'notifications.game.terms_changed_applicant';
    view.changed = (p.changedFields ?? [])
      .filter((f) => GAME_TERM_FIELDS.includes(f))
      .map((f) => `notifications.terms.${f}`);
    view.icon = 'edit_note';
  }
  // Підсумок сесії: початок тексту майстра (його бачать учасники гри) — окремим рядком.
  if (n.type === 'session.summary') {
    view.excerpt = p.excerpt || null;
    view.icon = 'history_edu';
  }
  // Приблизний час: майстер уточнив час (вікно → точний) — окремий текст (як у боті).
  if (n.type === 'session.rescheduled' && p.fromWindowMinutes && !p.startWindowMinutes) {
    view.key = 'notifications.session.rescheduled_pinned';
  }
  // «Уточніть час» майстру: текст сам каже, що час приблизний.
  if (n.type === 'session.time_unpinned') {
    view.whenApprox = false;
    view.icon = 'schedule';
  }
  // X-Card майстру: анонімно (без автора), власний значок.
  if (n.type === 'session.x_card') {
    view.actor = null;
    view.icon = 'front_hand';
  }
  // Відновлення з донабором — окремий текст (як у боті).
  if (n.type === 'game.resumed' && p.recruit === true) {
    view.key = 'notifications.game.resumed_recruit';
  }

  // Автоматика (План 80): у серії з вільними місцями набір триває.
  if (isUnmutable(n.type)) view.icon = 'smart_toy';
  if (n.type === 'game.auto_started' && p.recruit === true) {
    view.key = 'notifications.game.auto_started_recruit';
  }

  // «Наступної сесії ще немає» (План 68) — значок календаря без вільного дня.
  if (n.type === 'game.no_next_session') view.icon = 'event_busy';
  if (n.type === 'game.new_member_briefing') view.icon = 'waving_hand';
  if (n.type === 'member.co_gm') view.icon = 'handshake';

  // Довга пауза: майстру — швидкі дії на сторінці гри.
  if (n.type === 'game.long_pause' && n.link.startsWith('/games/')) {
    view.actions = [...LONG_PAUSE_ACTIONS];
  }

  // Нагадування про дедлайн сесійного набору — з датою сесії (як у боті).
  if (n.type === 'rating.deadline' && p.sessionId !== undefined && p.startsAt) {
    view.key = 'notifications.rating.deadline_session';
  }

  if (n.type.startsWith('rating.') && p.closesAt) {
    view.closes = formatDateTime(p.closesAt, timeZone);
  }

  // Санкції: тип, кінець і причина (її бачить лише сам покараний).
  if (
    n.type === 'sanction.imposed' ||
    n.type === 'sanction.lifted' ||
    n.type === 'appeal.decided'
  ) {
    view.sanction = `notifications.sanction.types.${p.sanctionType ?? 'unknown'}`;
  }
  if (n.type === 'sanction.imposed') {
    if (p.endsAt) view.until = formatDateTime(p.endsAt, timeZone);
    else view.key = 'notifications.sanction.imposed_permanent';
    if (reason) view.reason = { code: null, text: reason };
  }

  // Рішення по апеляції: прийнято/відхилено й примітка персоналу (адресована автору апеляції).
  if (n.type === 'appeal.decided') {
    if (p.accepted !== undefined) {
      view.key = `notifications.appeal.${p.accepted ? 'decided_accepted' : 'decided_rejected'}`;
    }
    if (reason) view.reason = { code: null, text: reason };
  }

  if (n.type === 'game.cancelled') view.gameWas = view.when;
  if (n.type === 'game.finished') {
    const slug = p.genreSlug;
    view.thanksKey =
      slug && (THANKS_GENRES as readonly string[]).includes(slug)
        ? `notifications.thanks.${slug}`
        : 'notifications.thanks.default';
  }
  return view;
}

export interface NotificationTime {
  /** Менше хвилини тому. */
  justNow: boolean;
  /** «5 хвилин тому», «вчора»…; `null` — показувати дату. */
  relative: string | null;
  absolute: string;
}

/** Відносний час для недавніх (до тижня) — інакше дата; `now` — момент показу. */
export function notificationTime(iso: string, timeZone: string, now: number): NotificationTime {
  const absolute = formatDateTime(iso, timeZone);
  const diffSec = Math.round((new Date(iso).getTime() - now) / 1000);
  if (Number.isNaN(diffSec)) return { justNow: false, relative: null, absolute };
  const abs = Math.abs(diffSec);
  if (abs < 60) return { justNow: true, relative: null, absolute };
  const rtf = new Intl.RelativeTimeFormat('uk-UA', { numeric: 'auto' });
  if (abs < 3600)
    return { justNow: false, relative: rtf.format(Math.round(diffSec / 60), 'minute'), absolute };
  if (abs < 86_400)
    return { justNow: false, relative: rtf.format(Math.round(diffSec / 3600), 'hour'), absolute };
  if (abs < 7 * 86_400) {
    return { justNow: false, relative: rtf.format(Math.round(diffSec / 86_400), 'day'), absolute };
  }
  return { justNow: false, relative: null, absolute };
}
