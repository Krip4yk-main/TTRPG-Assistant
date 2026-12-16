import { describe, expect, it } from 'vitest';
import { EVENT_TYPES } from './events.js';
import {
  NOTIFICATION_TYPES,
  QUIET_HOURS_TIMES,
  defaultNotificationPrefs,
  notificationPrefsInputSchema,
  quietHoursSchema,
  notificationLink,
  notificationsQuerySchema,
} from './notifications.js';

const telegram = {
  applications: true,
  members: false,
  sessions: true,
  reminders: true,
  games: true,
  ratings: false,
  moderation: true,
};

describe('notification contracts', () => {
  it('every type except session.reminder, rating.* and moderation is a domain event', () => {
    const notFromEvents = [
      'session.reminder',
      'session.summary',
      'session.time_unpinned',
      // Анонімно: подія в журналі не пишеться (хто натиснув, не зберігається).
      'session.x_card',
      'session.first_rsvp',
      'complaint.resolved',
      'complaint.replied',
      'tester.replied',
      'moderation.digest',
      'sanction.imposed',
      'sanction.lifted',
      'appeal.decided',
      'game.stale_reminder',
      'game.dead',
      'game.suspicious',
      'game.closed_by_admin',
      'game.long_pause',
      'game.no_next_session',
      'game.new_member_briefing',
      'member.co_gm',
      'game.terms_changed',
      'session.rsvp_declined',
      'calendar.empty',
      'calendar.import_broken',
      'application.pending_reminder',
      'application.expired',
      'tester.report',
      'staff.telegram_required',
      'tour.reminder',
      'account.erase_soon',
      'complaint.urgent',
      'report.guest',
      'game.content_removed',
      'game.content_restored',
      'search.digest',
      'achievement.earned',
      'game.play_again',
      'year.recap',
      // Заміна (План 74): кличе майстер, кому — вирішує сервіс; подія в журналі не потрібна.
      'session.replacement_call',
      // Автоматика (План 80): майстру, у транзакції переходу.
      'game.auto_started',
      'game.auto_finished',
      'session.auto_done',
      'game.auto_off',
      'game.invited',
      'game.dice_suspicious',
      // Партнери (План 82): щоденна задача, адміну й власнику.
      'partnership.ending',
      // Клуби (План 84): запрошення й відповідь, з сервісу клубів.
      'club.gm_invited',
      'club.gm_answered',
      'club.gm_requested',
      'club.request_answered',
      // Ігротеки (План 85): з сервісу записів.
      'event.promoted',
      'event.cancelled',
      // Заклади (План 86).
      'venue.table_requested',
      'venue.table_answered',
      'venue.table_released',
      // Конвенти (План 91).
      'convention.promoted',
      'convention.cancelled',
      // Кабінет партнера (План 92): з сервісу кабінету.
      'partner.profile_updated',
    ];
    for (const t of NOTIFICATION_TYPES) {
      if (!notFromEvents.includes(t) && !t.startsWith('rating.')) expect(EVENT_TYPES).toContain(t);
    }
  });

  it('prefs: offsets from the allowed set only, deduped, sorted desc', () => {
    expect(
      notificationPrefsInputSchema.parse({ telegram, reminderOffsets: [60, 1440, 60] }),
    ).toEqual({ telegram, reminderOffsets: [1440, 60] });
    expect(
      notificationPrefsInputSchema.parse({ telegram, reminderOffsets: [] }).reminderOffsets,
    ).toEqual([]);
    for (const bad of [[30], [60.5], ['60'], [15, 60, 180, 1440, 2880, 15]]) {
      expect(
        notificationPrefsInputSchema.safeParse({ telegram, reminderOffsets: bad }).success,
      ).toBe(false);
    }
  });

  it('prefs: strict telegram map with every category', () => {
    const partial: Partial<typeof telegram> = { ...telegram };
    delete partial.games;
    expect(
      notificationPrefsInputSchema.safeParse({ telegram: partial, reminderOffsets: [] }).success,
    ).toBe(false);
    expect(
      notificationPrefsInputSchema.safeParse({
        telegram: { ...telegram, extra: true },
        reminderOffsets: [],
      }).success,
    ).toBe(false);
    expect(
      notificationPrefsInputSchema.safeParse({ telegram, reminderOffsets: [], x: 1 }).success,
    ).toBe(false);
  });

  it('defaults: all telegram categories on except discovery, achievements and replacements (consent), offsets 24h and 1h', () => {
    const d = defaultNotificationPrefs();
    const off = Object.entries(d.telegram).flatMap(([c, on]) => (on ? [] : [c]));
    expect(off).toEqual(['discovery', 'achievements', 'replacements']);
    expect(d.site).toEqual({
      reminders: true,
      ratings: true,
      schedule: true,
      discovery: false,
      achievements: true,
      replacements: false,
    });
    expect(d.reminderOffsets).toEqual([1440, 60]);
    expect(d.telegram.ratings).toBe(true);
    expect(d.telegram.moderation).toBe(true);
  });

  it('prefs: old clients may omit discovery both in telegram and site', () => {
    const input = { telegram, site: { schedule: true }, reminderOffsets: [60] };
    expect(notificationPrefsInputSchema.parse(input)).toEqual(input);
    const full = {
      telegram: { ...telegram, schedule: true, discovery: true },
      site: { schedule: false, discovery: true },
      reminderOffsets: [60],
    };
    expect(notificationPrefsInputSchema.parse(full)).toEqual(full);
  });

  it('search.digest: one game — its page; several (or more than shown) — the search', () => {
    const g = (id: number) => ({ id, title: `G${id}` });
    expect(notificationLink('search.digest', { games: [g(5)] })).toBe('/games/5');
    expect(notificationLink('search.digest', { games: [g(5), g(6)] })).toBe(
      '/?sort=newest&view=player',
    );
    expect(notificationLink('search.digest', { games: [g(5)], more: true })).toBe(
      '/?sort=newest&view=player',
    );
    expect(notificationLink('search.digest', {})).toBe('/?sort=newest&view=player');
  });

  it('defaults: quiet hours on, 23:00–08:00', () => {
    expect(defaultNotificationPrefs().quietHours).toEqual({
      enabled: true,
      start: '23:00',
      end: '08:00',
    });
  });

  it('quiet hours: HH:mm on a 30-minute step, start ≠ end', () => {
    expect(QUIET_HOURS_TIMES).toHaveLength(48);
    expect(QUIET_HOURS_TIMES[0]).toBe('00:00');
    expect(QUIET_HOURS_TIMES[47]).toBe('23:30');
    const ok = { enabled: false, start: '22:30', end: '07:00' };
    expect(quietHoursSchema.parse(ok)).toEqual(ok);
    for (const bad of [
      { ...ok, start: '7:00' },
      { ...ok, start: '24:00' },
      { ...ok, end: '07:15' },
      { ...ok, end: '07:00:00' },
      { ...ok, end: '22:30' },
      { ...ok, enabled: 'yes' },
      { ...ok, extra: 1 },
      { start: '22:30', end: '07:00' },
    ]) {
      expect(quietHoursSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('prefs input: quietHours is optional (old clients) and validated when given', () => {
    expect(
      notificationPrefsInputSchema.parse({ telegram, reminderOffsets: [] }).quietHours,
    ).toBeUndefined();
    const quietHours = { enabled: true, start: '00:00', end: '06:30' };
    expect(
      notificationPrefsInputSchema.parse({ telegram, reminderOffsets: [], quietHours }).quietHours,
    ).toEqual(quietHours);
    expect(
      notificationPrefsInputSchema.safeParse({
        telegram,
        reminderOffsets: [],
        quietHours: { ...quietHours, end: '00:00' },
      }).success,
    ).toBe(false);
  });

  it('query: limit default 20, max 50', () => {
    expect(notificationsQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(notificationsQuerySchema.parse({ cursor: '10', limit: '50' })).toEqual({
      cursor: 10,
      limit: 50,
    });
    expect(notificationsQuerySchema.parse({ cursor: '' })).toEqual({ limit: 20 });
    expect(notificationsQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
    expect(notificationsQuerySchema.safeParse({ cursor: 'abc' }).success).toBe(false);
  });
});

describe('notificationLink', () => {
  it('moderation: digest → complaint queue; complaint & report replies → «Мої звернення»', () => {
    expect(notificationLink('moderation.digest', { count: 3 })).toBe('/admin/complaints');
    expect(notificationLink('moderation.digest', { count: 3, appeals: 1 })).toBe(
      '/admin/complaints',
    );
    // Лише апеляції — до апеляцій; старе зведення без `appeals` — як було.
    expect(notificationLink('moderation.digest', { count: 0, appeals: 2 })).toBe('/admin/appeals');
    expect(notificationLink('moderation.digest', {})).toBe('/admin/complaints');
    // Лише тривоги про тексти (План 37) — до них; інакше — як було.
    expect(notificationLink('moderation.digest', { count: 0, appeals: 0, texts: 1 })).toBe(
      '/admin/texts',
    );
    expect(notificationLink('moderation.digest', { count: 0, appeals: 1, texts: 1 })).toBe(
      '/admin/appeals',
    );
    expect(notificationLink('moderation.digest', { count: 1, texts: 1 })).toBe('/admin/complaints');
    expect(notificationLink('complaint.resolved', {})).toBe('/my-requests');
    expect(notificationLink('complaint.resolved', { complaintId: 7 })).toBe(
      '/my-requests?complaint=7',
    );
    expect(notificationLink('complaint.replied', { complaintId: 7 })).toBe(
      '/my-requests?complaint=7',
    );
    expect(notificationLink('tester.replied', { testerReportId: 3 })).toBe('/my-requests?report=3');
    expect(notificationLink('tester.report', {})).toBe('/admin/tester-reports');
    expect(notificationLink('staff.telegram_required', {})).toBe('/account');
    expect(notificationLink('tour.reminder', {})).toBe('/account#tour');
    expect(notificationLink('account.erase_soon', {})).toBe('/login');
    expect(notificationLink('complaint.urgent', {})).toBe('/admin/complaints');
    expect(notificationLink('complaint.urgent', { guest: true })).toBe('/admin/reports');
    expect(notificationLink('report.guest', {})).toBe('/admin/reports');
    expect(notificationLink('game.content_removed', { gameId: 5 })).toBe('/games/5');
    expect(notificationLink('complaint.resolved', { gameId: 5 })).toBe('/my-requests');
    expect(notificationLink('sanction.imposed', { sanctionType: 'warning' })).toBe('/my-sanctions');
    expect(notificationLink('sanction.lifted', { sanctionType: 'global_ban' })).toBe(
      '/my-sanctions',
    );
    expect(notificationLink('appeal.decided', { accepted: true })).toBe('/my-sanctions');
  });

  it('routes by type', () => {
    expect(notificationLink('application.created', { gameId: 5 })).toBe('/games/5/applications');
    expect(notificationLink('application.rejected', { gameId: 5 })).toBe('/my-applications');
    expect(notificationLink('application.pending_reminder', { gameId: 5 })).toBe(
      '/games/5/applications',
    );
    expect(notificationLink('application.expired', { gameId: 5 })).toBe('/my-applications');
    expect(notificationLink('session.cancelled', { gameId: 5, sessionId: 2 })).toBe('/games/5');
    expect(notificationLink('session.summary', { gameId: 5, sessionId: 2 })).toBe('/games/5');
    expect(notificationLink('game.finished', {})).toBe('/');
    const deadGameTypes = ['game.stale_reminder', 'game.dead', 'game.suspicious'] as const;
    for (const t of deadGameTypes)
      expect(notificationLink(t, { gameId: 5 })).toBe('/my-games?view=gm');
    expect(notificationLink('game.closed_by_admin', { gameId: 5 })).toBe('/games/5');
    expect(notificationLink('session.rsvp_declined', { gameId: 5, sessionId: 2 })).toBe(
      '/games/5?session=2',
    );
    expect(notificationLink('calendar.empty', { gameId: 5 })).toBe('/calendar');
    expect(notificationLink('calendar.empty', {})).toBe('/calendar');
    expect(notificationLink('calendar.import_broken', {})).toBe('/calendar');
  });

  it('rating notifications lead to the rate page (session set via ?session=)', () => {
    expect(notificationLink('rating.session_open', { gameId: 5, sessionId: 2 })).toBe(
      '/games/5/rate?session=2',
    );
    expect(notificationLink('rating.deadline', { gameId: 5, sessionId: 2 })).toBe(
      '/games/5/rate?session=2',
    );
    expect(notificationLink('rating.deadline', { gameId: 5 })).toBe('/games/5/rate');
    expect(notificationLink('rating.final_open', { gameId: 5 })).toBe('/games/5/rate');
    expect(notificationLink('rating.member_left', { gameId: 5 })).toBe('/games/5/rate');
  });
});
