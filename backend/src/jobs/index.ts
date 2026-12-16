import {
  ACHIEVEMENTS_DAILY_AT_UTC,
  ACHIEVEMENTS_DAILY_JOB,
  ACHIEVEMENTS_EVERY_MS,
  ACHIEVEMENTS_JOB,
  runDailyAchievements,
  runRecentAchievements,
} from '../achievements/award.job.js';
import {
  APPLICATIONS_HOUSEKEEPING_EVERY_MS,
  APPLICATIONS_HOUSEKEEPING_JOB,
  runApplicationsHousekeeping,
} from '../applications/applications.housekeeping.js';
import {
  DEAD_GAMES_AT_UTC,
  DEAD_GAMES_JOB,
  runDeadGamesDetector,
} from '../games/dead-games/detector.js';
import {
  LONG_PAUSE_AT_UTC,
  LONG_PAUSE_JOB,
  runLongPauseReminders,
} from '../games/dead-games/long-pause.js';
import {
  NEXT_SESSION_NUDGE_EVERY_MS,
  NEXT_SESSION_NUDGE_JOB,
  runNextSessionNudges,
} from '../games/next-session-nudge.js';
import {
  runTermChangeNotices,
  TERM_CHANGES_EVERY_MS,
  TERM_CHANGES_JOB,
} from '../games/term-changes.js';
import {
  PARTNER_FEEDS_EVERY_MS,
  PARTNER_FEEDS_JOB,
  pullPartnerFeeds,
} from '../partners/game-exchange.service.js';
import { BAN_WIPE_EVERY_MS, BAN_WIPE_JOB, runBanWipe } from '../moderation/ban-wipe.js';
import { DIGEST_EVERY_MS, DIGEST_JOB, sendModerationDigest } from '../moderation/digest.js';
import {
  runStaffTelegramReminders,
  STAFF_TELEGRAM_EVERY_MS,
  STAFF_TELEGRAM_JOB,
} from '../moderation/staff-telegram.js';
import {
  EXPIRE_EVERY_MS,
  EXPIRE_JOB,
  expireSanctions,
  expireSlot,
} from '../moderation/sanctions.jobs.js';
import { DISPATCH_EVERY_MS, DISPATCH_JOB, runDispatch } from '../notifications/dispatcher.js';
import {
  REMINDERS_EVERY_MS,
  REMINDERS_JOB,
  sendReminders,
  sendUnpinnedReminders,
} from '../notifications/reminders.js';
import {
  RATING_DEADLINE_EVERY_MS,
  RATING_DEADLINE_JOB,
  sendRatingDeadlines,
} from '../ratings/ratings.reminders.js';
import {
  POLLS_CLOSE_EVERY_MS,
  POLLS_CLOSE_JOB,
  runPollsClose,
} from '../scheduling/polls.service.js';
import {
  CALENDAR_REMINDERS_EVERY_MS,
  CALENDAR_REMINDERS_JOB,
  runCalendarReminders,
} from '../scheduling/calendar-reminder.service.js';
import {
  RSVP_DECLINED_EVERY_MS,
  RSVP_DECLINED_JOB,
  runRsvpDeclineNotices,
} from '../scheduling/reschedule.service.js';
import {
  CALENDAR_IMPORT_EVERY_MS,
  CALENDAR_IMPORT_JOB,
  runCalendarImportSync,
} from '../scheduling/ical/calendar-import.service.js';
import {
  runSearchDigests,
  SEARCH_DIGEST_EVERY_MS,
  SEARCH_DIGEST_JOB,
} from '../saved-searches/search-digest.js';
import {
  CHANNEL_DIGEST_EVERY_MS,
  CHANNEL_DIGEST_JOB,
  queueChannelDigest,
} from '../marketing/channel-digest.js';
import {
  CHANNEL_RECONCILE_EVERY_MS,
  CHANNEL_RECONCILE_JOB,
  reconcileChannelPosts,
} from '../telegram-channel/channel.service.js';
import {
  runTourReminders,
  TOUR_REMINDER_EVERY_MS,
  TOUR_REMINDER_JOB,
} from '../tour/tour-reminder.job.js';
import { announcePlayAgain, PLAY_AGAIN_JOB } from '../chronicle/play-again.service.js';
import { runYearRecap, YEAR_RECAP_EVERY_MS, YEAR_RECAP_JOB } from '../chronicle/year-recap.job.js';
import {
  AUTO_PROGRESS_EVERY_MS,
  AUTO_PROGRESS_JOB,
  runAutoProgress,
} from '../games/auto-progress.js';
import { DAILY_AT_UTC, DAILY_JOB, runDaily } from './daily.js';
import { registerHandler, registerRecurring } from './registry.js';

/** Реєструє всі обробники й розклади фонових задач (викликається при старті сервера). */
export function registerJobs(): void {
  registerHandler(DISPATCH_JOB, async (deps) => {
    await runDispatch(deps);
  });
  registerRecurring(DISPATCH_JOB, { everyMs: DISPATCH_EVERY_MS });

  // Вікно нагадувань рахується від запланованого слоту (job.runAt), не від «зараз».
  registerHandler(REMINDERS_JOB, async (deps, _payload, job) => {
    await sendReminders(deps, job.runAt);
    await sendUnpinnedReminders(deps);
  });
  registerRecurring(REMINDERS_JOB, { everyMs: REMINDERS_EVERY_MS });

  // Нагадування «вікно оцінювання закривається»: вікно — від запланованого слоту (job.runAt).
  registerHandler(RATING_DEADLINE_JOB, async (deps, _payload, job) => {
    await sendRatingDeadlines(deps, job.runAt);
  });
  registerRecurring(RATING_DEADLINE_JOB, { everyMs: RATING_DEADLINE_EVERY_MS });

  // Зведення скарг: щогодини, але надсилається лише в слоті 09:00 за Києвом (job.runAt).
  registerHandler(DIGEST_JOB, async (deps, _payload, job) => {
    await sendModerationDigest(deps, job.runAt);
  });
  registerRecurring(DIGEST_JOB, { everyMs: DIGEST_EVERY_MS });

  // Строки санкцій: прострочені знімає система (слот — job.runAt, не раніше за «зараз»).
  registerHandler(EXPIRE_JOB, async (deps, _payload, job) => {
    await expireSanctions(deps, expireSlot(job.runAt));
  });
  registerRecurring(EXPIRE_JOB, { everyMs: EXPIRE_EVERY_MS });

  // Постійний бан: попередження про стирання даних і саме стирання через 30 днів після нього.
  registerHandler(BAN_WIPE_JOB, async (deps) => {
    await runBanWipe(deps);
  });
  registerRecurring(BAN_WIPE_JOB, { everyMs: BAN_WIPE_EVERY_MS });

  registerHandler(DAILY_JOB, async (deps) => {
    await runDaily(deps);
  });
  registerRecurring(DAILY_JOB, { dailyAtUtc: DAILY_AT_UTC });

  // Детектор «мертвих» ігор: щодня, «зараз» — запланований слот (job.runAt); ідемпотентно.
  registerHandler(DEAD_GAMES_JOB, async (deps, _payload, job) => {
    await runDeadGamesDetector(deps, job.runAt);
  });
  registerRecurring(DEAD_GAMES_JOB, { dailyAtUtc: DEAD_GAMES_AT_UTC });

  // Довга пауза кампейну: щодня нагадування майстру (раз на 30 днів після 90 днів паузи).
  registerHandler(LONG_PAUSE_JOB, async (deps, _payload, job) => {
    await runLongPauseReminders(deps, job.runAt);
  });
  registerRecurring(LONG_PAUSE_JOB, { dailyAtUtc: LONG_PAUSE_AT_UTC });

  // Автопочаток і автозавершення ігор за розкладом (План 80): ідемпотентно (умовні переходи).
  registerHandler(AUTO_PROGRESS_JOB, async (deps, _payload, job) => {
    await runAutoProgress(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(AUTO_PROGRESS_JOB, { everyMs: AUTO_PROGRESS_EVERY_MS });

  // «Наступної сесії ще немає» (План 68): щогодини, майстру — не частіше ніж раз на 7 днів.
  registerHandler(NEXT_SESSION_NUDGE_JOB, async (deps, _payload, job) => {
    await runNextSessionNudges(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(NEXT_SESSION_NUDGE_JOB, { everyMs: NEXT_SESSION_NUDGE_EVERY_MS });

  // Зміна умов гри: одне сповіщення учасникам після 10 хв тиші; ідемпотентно (рядок видаляється).
  registerHandler(TERM_CHANGES_JOB, async (deps, _payload, job) => {
    await runTermChangeNotices(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(TERM_CHANGES_JOB, { everyMs: TERM_CHANGES_EVERY_MS });

  // Зведення нових ігор за збереженими фільтрами: раз на локальну добу людини; ідемпотентно.
  registerHandler(SEARCH_DIGEST_JOB, async (deps, _payload, job) => {
    await runSearchDigests(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(SEARCH_DIGEST_JOB, { everyMs: SEARCH_DIGEST_EVERY_MS });

  // Telegram-канал: звірення дописів із поточними іграми; ідемпотентно (порівняння хешів).
  registerHandler(CHANNEL_RECONCILE_JOB, async (deps) => {
    await reconcileChannelPosts(deps);
  });
  registerRecurring(CHANNEL_RECONCILE_JOB, { everyMs: CHANNEL_RECONCILE_EVERY_MS });

  // Добірка тижня в каналі: у понеділок з 10:00 за Києвом — у чергу боту; рядок на тиждень.
  registerHandler(CHANNEL_DIGEST_JOB, async (deps) => {
    await queueChannelDigest(deps);
  });
  registerRecurring(CHANNEL_DIGEST_JOB, { everyMs: CHANNEL_DIGEST_EVERY_MS });

  // Голосування за час: закриття за дедлайном / «всі проголосували»; ідемпотентно (умовний UPDATE).
  registerHandler(POLLS_CLOSE_JOB, async (deps, _payload, job) => {
    await runPollsClose(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(POLLS_CLOSE_JOB, { everyMs: POLLS_CLOSE_EVERY_MS });

  // «Не буду» → сповіщення майстру із затримкою (збирає кілька в одне); ідемпотентно.
  registerHandler(RSVP_DECLINED_JOB, async (deps, _payload, job) => {
    await runRsvpDeclineNotices(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(RSVP_DECLINED_JOB, { everyMs: RSVP_DECLINED_EVERY_MS });

  // Нагадування про порожній календар: раз назавжди (рядок `calendar_reminders`).
  registerHandler(CALENDAR_REMINDERS_JOB, async (deps, _payload, job) => {
    await runCalendarReminders(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(CALENDAR_REMINDERS_JOB, { everyMs: CALENDAR_REMINDERS_EVERY_MS });

  // Імпорт iCal: кожні 15 хв оновлює посилання, яким минуло 3 год від останньої спроби.
  registerHandler(CALENDAR_IMPORT_JOB, async (deps, _payload, job) => {
    await runCalendarImportSync(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(CALENDAR_IMPORT_JOB, { everyMs: CALENDAR_IMPORT_EVERY_MS });

  // Обмін іграми (План 93): стрічки партнерів раз на 30 хв; ідемпотентно (заміна набору ігор).
  registerHandler(PARTNER_FEEDS_JOB, async (deps, _payload, job) => {
    await pullPartnerFeeds(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(PARTNER_FEEDS_JOB, { everyMs: PARTNER_FEEDS_EVERY_MS });

  // Строк заявок: нагадування майстру через 3 дні, прострочення через 14; ідемпотентно.
  registerHandler(APPLICATIONS_HOUSEKEEPING_JOB, async (deps, _payload, job) => {
    await runApplicationsHousekeeping(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(APPLICATIONS_HOUSEKEEPING_JOB, { everyMs: APPLICATIONS_HOUSEKEEPING_EVERY_MS });

  // Ачівки: недавно зачеплені люди кожні 10 хв, усі — раз на добу; ідемпотентно (INSERT IGNORE).
  registerHandler(ACHIEVEMENTS_JOB, async (deps, _payload, job) => {
    await runRecentAchievements(deps, job.runAt);
  });
  registerRecurring(ACHIEVEMENTS_JOB, { everyMs: ACHIEVEMENTS_EVERY_MS });
  registerHandler(ACHIEVEMENTS_DAILY_JOB, async (deps) => {
    await runDailyAchievements(deps);
  });
  registerRecurring(ACHIEVEMENTS_DAILY_JOB, { dailyAtUtc: ACHIEVEMENTS_DAILY_AT_UTC });

  // Підсумки року: від 20 грудня раз на людину; ідемпотентно (`users.recap_year`).
  registerHandler(YEAR_RECAP_JOB, async (deps) => {
    await runYearRecap(deps);
  });
  registerRecurring(YEAR_RECAP_JOB, { everyMs: YEAR_RECAP_EVERY_MS });

  // «Зіграти ще»: сповістити охочих про опубліковану копію; ідемпотентно (`notified_at`).
  registerHandler(PLAY_AGAIN_JOB, async (deps, payload) => {
    const gameId = Number((payload as { gameId?: unknown } | null)?.gameId);
    if (Number.isInteger(gameId)) await announcePlayAgain(deps, gameId);
  });

  // Непройдене навчання: одне нагадування назавжди (позначка в стані навчання).
  registerHandler(TOUR_REMINDER_JOB, async (deps, _payload, job) => {
    await runTourReminders(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(TOUR_REMINDER_JOB, { everyMs: TOUR_REMINDER_EVERY_MS });

  // Персонал без Telegram: одне сповіщення «прив'яжи Telegram» назавжди (умовний UPDATE).
  registerHandler(STAFF_TELEGRAM_JOB, async (deps, _payload, job) => {
    await runStaffTelegramReminders(deps, new Date(Math.max(Date.now(), job.runAt.getTime())));
  });
  registerRecurring(STAFF_TELEGRAM_JOB, { everyMs: STAFF_TELEGRAM_EVERY_MS });
}
