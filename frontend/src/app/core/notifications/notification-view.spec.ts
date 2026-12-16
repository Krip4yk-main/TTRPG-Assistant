import {
  GAME_TERM_FIELDS,
  NOTIFICATION_TYPES,
  type NotificationDto,
  type NotificationType,
} from '@nri/shared';
import uk from '../../../assets/i18n/uk.json';
import {
  ACCOUNT_DELETED_VARIANTS,
  ANONYMOUS_VARIANTS,
  NOTIFICATION_REASON_CODES,
  THANKS_GENRES,
  notificationTime,
  notificationView,
} from './notification-view';

const lookup = (key: string): unknown =>
  key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
      uk,
    );

const dto = (type: NotificationType, params: NotificationDto['params'] = {}): NotificationDto => ({
  id: 1,
  type,
  category: 'games',
  params: { gameId: 1, gameTitle: 'Гра', actor: { publicId: 'p', nickname: 'Фродо' }, ...params },
  link: '/games/1',
  createdAt: '2026-11-25T10:00:00.000Z',
  readAt: null,
});

describe('notificationView', () => {
  it('suspicious dice: the text names the reason; admins get a dice icon', () => {
    const v = notificationView(
      dto('game.dice_suspicious', { count: 120, diceReason: 'off_session' }),
      'UTC',
    );
    expect(v.key).toBe('notifications.game.dice_suspicious_off_session');
    expect(lookup(v.key)).toContain('{{count}}');
    expect(v.count).toBe(120);
    expect(v.icon).toBe('casino');
  });

  it('partnership.ending: partner name and the last day for admins (Plan 82)', () => {
    const v = notificationView(
      dto('partnership.ending', { partnerName: 'Клуб', endsOn: '2026-12-31' }),
      'UTC',
    );
    expect(v.key).toBe('notifications.partnership.ending');
    expect(lookup(v.key)).toContain('{{game}}');
    expect(v.game).toBe('Клуб');
    expect(v.until).toBe('31.12.2026');
    expect(v.icon).toBe('handshake');
  });

  it('club invites and answers: club name and accepted/declined text (Plan 84)', () => {
    const invited = notificationView(
      dto('club.gm_invited', { partnerName: 'Дракон', actor: { publicId: 'b', nickname: 'Іван' } }),
      'UTC',
    );
    expect(invited.key).toBe('notifications.club.gm_invited');
    expect(invited.game).toBe('Дракон');
    expect(
      notificationView(
        dto('club.gm_answered', {
          partnerName: 'Дракон',
          accepted: true,
          actor: { publicId: 'a', nickname: 'Олена' },
        }),
        'UTC',
      ).key,
    ).toBe('notifications.club.gm_answered_accepted');
    expect(
      notificationView(
        dto('club.gm_answered', {
          partnerName: 'Дракон',
          accepted: false,
          actor: { publicId: 'a', nickname: 'Олена' },
        }),
        'UTC',
      ).key,
    ).toBe('notifications.club.gm_answered_declined');
  });

  it('game.converted_to_campaign: module variant only with gameKind: module', () => {
    expect(notificationView(dto('game.converted_to_campaign'), 'UTC').key).toBe(
      'notifications.game.converted_to_campaign',
    );
    const m = notificationView(dto('game.converted_to_campaign', { gameKind: 'module' }), 'UTC');
    expect(m.key).toBe('notifications.game.converted_to_campaign_module');
    expect(lookup(m.key)).toContain('модулем');
  });

  it('automation (План 80): own texts, recruiting variant, «not held» instead of a raw code', () => {
    for (const type of ['game.auto_started', 'game.auto_finished', 'session.auto_done'] as const) {
      const v = notificationView(dto(type, { startsAt: '2026-12-14T17:00:00.000Z' }), 'UTC');
      expect(v.key).toBe(`notifications.${type}`);
      expect(lookup(v.key)).toContain('{{when}}');
      expect(v.icon).toBe('smart_toy');
    }
    const open = notificationView(dto('game.auto_started', { recruit: true }), 'UTC');
    expect(open.key).toBe('notifications.game.auto_started_recruit');
    const off = notificationView(dto('session.cancelled', { reason: 'not_held' }), 'UTC');
    expect(off.key).toBe('notifications.session.not_held');
    expect(off.reason).toBeNull();
  });

  it('game.no_next_session (План 68): own text and a calendar icon', () => {
    const v = notificationView(dto('game.no_next_session'), 'UTC');
    expect(v.key).toBe('notifications.game.no_next_session');
    expect(lookup(v.key)).toContain('{{game}}');
    expect(v.icon).toBe('event_busy');
  });

  it('game.new_member_briefing (План 69): the new player by name; without one — the anonymous text', () => {
    const v = notificationView(
      dto('game.new_member_briefing', { actor: { publicId: 'aaaaaaaaaa', nickname: 'Sam' } }),
      'UTC',
    );
    expect(v.key).toBe('notifications.game.new_member_briefing');
    expect(lookup(v.key)).toContain('{{actor}}');
    expect(v.icon).toBe('waving_hand');
    const anon = notificationView(dto('game.new_member_briefing', { actor: null }), 'UTC');
    expect(anon.key).toBe('notifications.game.new_member_briefing_anonymous');
  });

  it('every NOTIFICATION_TYPE has a translation (and every account_deleted variant)', () => {
    const missing: string[] = [];
    for (const type of NOTIFICATION_TYPES) {
      // `endsAt` — строкова санкція (безстрокова має окремий текст `_permanent`); `startsAt` —
      // переможець голосування (без нього — `poll.closed_nowinner`).
      const key = notificationView(
        dto(type, { endsAt: '2026-12-02T10:00:00.000Z', startsAt: '2026-12-01T10:00:00.000Z' }),
        'Europe/Kyiv',
      ).key;
      // Підозрілі кидки — текст за причиною (`_roll_spam` без причини).
      expect(key).toBe(
        type === 'game.dice_suspicious'
          ? 'notifications.game.dice_suspicious_roll_spam'
          : `notifications.${type}`,
      );
      if (typeof lookup(key) !== 'string') missing.push(key);
      const deleted = notificationView(dto(type, { reason: 'account_deleted' }), 'Europe/Kyiv');
      if (typeof lookup(deleted.key) !== 'string') missing.push(deleted.key);
    }
    expect(missing).toEqual([]);
    for (const type of ANONYMOUS_VARIANTS) {
      const key = notificationView(dto(type, { actor: null }), 'UTC').key;
      expect(key).toBe(`notifications.${type}_anonymous`);
      expect(lookup(key)).toEqual(expect.any(String));
      expect(lookup(key)).not.toContain('{{actor}}');
    }
    // Без автора в інших типах текст не містить {{actor}} — варіант не потрібен.
    for (const type of NOTIFICATION_TYPES) {
      if (ANONYMOUS_VARIANTS.includes(type)) continue;
      expect(lookup(`notifications.${type}`)).not.toContain('{{actor}}');
    }
    for (const type of ACCOUNT_DELETED_VARIANTS) {
      expect(notificationView(dto(type, { reason: 'account_deleted' }), 'UTC').key).toBe(
        `notifications.${type}_account_deleted`,
      );
    }
  });

  it('game.terms_changed: translated names of the changed fields, unknown ones skipped', () => {
    const v = notificationView(
      dto('game.terms_changed', {
        changedFields: [...GAME_TERM_FIELDS, 'future'] as never,
      }),
      'UTC',
    );
    expect(v.changed).toEqual(GAME_TERM_FIELDS.map((f) => `notifications.terms.${f}`));
    for (const key of v.changed) expect(lookup(key)).toEqual(expect.any(String));
    expect(notificationView(dto('game.terms_changed'), 'UTC').changed).toEqual([]);
    const applicant = notificationView(dto('game.terms_changed', { applicant: true }), 'UTC').key;
    expect(lookup(applicant)).toContain('на яку ви подали заявку');
  });

  it('reason codes, offsets, thanks and helper texts are translated', () => {
    for (const code of NOTIFICATION_REASON_CODES) {
      expect(lookup(`notifications.reasons.${code}`)).toEqual(expect.any(String));
    }
    for (const offset of [15, 60, 180, 1440, 2880]) {
      const v = notificationView(dto('session.reminder', { offsetMin: offset }), 'UTC');
      expect(lookup(v.offset!.key)).toEqual(expect.any(String));
    }
    expect(notificationView(dto('session.reminder', { offsetMin: 7 }), 'UTC').offset).toEqual({
      key: 'notifications.offset.other',
      params: { n: 7 },
    });
    const thanks = uk.notifications.thanks as Record<string, string>;
    expect(Object.keys(thanks).sort()).toEqual([...THANKS_GENRES, 'default'].sort());
    for (const text of Object.values(thanks)) expect(text).not.toMatch(/донат|підтрима|monobank/i);
    // Жанри каталогу збігаються з подяками.
    expect(Object.keys(uk.genres).sort()).toEqual([...THANKS_GENRES].sort());
    for (const k of ['unknownGame', 'unknownTime', 'someone', 'generic', 'reason']) {
      expect(lookup(`notifications.${k}`)).toEqual(expect.any(String));
    }
  });

  it('session.first_rsvp (План 64): with a session — «Будете?»; without a fixed time — «remind the GM»', () => {
    expect(
      notificationView(
        dto('session.first_rsvp', { sessionId: 5, startsAt: '2026-12-08T17:00:00Z' }),
        'Europe/Kyiv',
      ).key,
    ).toBe('notifications.session.first_rsvp');
    expect(notificationView(dto('session.first_rsvp', { noTime: true }), 'Europe/Kyiv').key).toBe(
      'notifications.session.first_rsvp_notime',
    );
  });

  it('replies of the administration (План 63): resolved with a reply and later replies', () => {
    expect(notificationView(dto('complaint.resolved', { replied: true }), 'Europe/Kyiv').key).toBe(
      'notifications.complaint.resolved_replied',
    );
    expect(notificationView(dto('tester.replied', {}), 'Europe/Kyiv').icon).toBe('forum');
  });

  it('session.x_card: own text and icon, no actor even if one slipped into params', () => {
    const v = notificationView(
      dto('session.x_card', {
        sessionId: 5,
        startsAt: '2026-12-05T17:00:00Z',
        actor: { publicId: 'p1', nickname: 'Аня' },
      }),
      'Europe/Kyiv',
    );
    expect(v.key).toBe('notifications.session.x_card');
    expect(v.icon).toBe('front_hand');
    expect(v.actor).toBeNull();
  });

  it('session.summary: the excerpt as an extra line; without one — none', () => {
    const v = notificationView(
      dto('session.summary', {
        sessionId: 3,
        startsAt: '2026-11-25T17:00:00.000Z',
        excerpt: 'Герої…',
      }),
      'Europe/Kyiv',
    );
    expect(v.key).toBe('notifications.session.summary');
    expect(v.excerpt).toBe('Герої…');
    expect(v.when).not.toBeNull();
    expect(notificationView(dto('session.summary'), 'Europe/Kyiv').excerpt).toBeNull();
    expect(notificationView(dto('session.created'), 'Europe/Kyiv').excerpt).toBeNull();
  });

  it('game.finished: genre thank-you with default fallback', () => {
    expect(notificationView(dto('game.finished', { genreSlug: 'noir' }), 'UTC').thanksKey).toBe(
      'notifications.thanks.noir',
    );
    expect(notificationView(dto('game.finished', { genreSlug: 'x' }), 'UTC').thanksKey).toBe(
      'notifications.thanks.default',
    );
    expect(notificationView(dto('game.finished'), 'UTC').thanksKey).toBe(
      'notifications.thanks.default',
    );
    expect(notificationView(dto('game.started'), 'UTC').thanksKey).toBeNull();
  });

  it('cancelled oneshot: when the game was to be; a campaign and other types — none', () => {
    const startsAt = '2026-11-25T17:00:00.000Z';
    const v = notificationView(dto('game.cancelled', { startsAt }), 'Europe/Kyiv');
    expect(v.key).toBe('notifications.game.cancelled');
    expect(v.gameWas).toContain('19:00');
    const deleted = notificationView(
      dto('game.cancelled', { startsAt, startWindowMinutes: 120, reason: 'account_deleted' }),
      'Europe/Kyiv',
    );
    expect(deleted.key).toBe('notifications.game.cancelled_account_deleted');
    expect(deleted.gameWas).toContain('19:00–21:00');
    expect(lookup('notifications.game.cancelled_when')).toContain('{{when}}');
    expect(notificationView(dto('game.cancelled'), 'UTC').gameWas).toBeNull();
    expect(notificationView(dto('session.cancelled', { startsAt }), 'UTC').gameWas).toBeNull();
  });

  it('null actor / title fall back; dates use the viewer time zone; free-text reason', () => {
    const v = notificationView(
      dto('session.cancelled', {
        gameTitle: null,
        actor: null,
        startsAt: '2026-11-25T17:00:00.000Z',
        reason: 'Захворів',
      }),
      'Europe/Kyiv',
    );
    expect(v.game).toBeNull();
    expect(v.actor).toBeNull();
    expect(v.when).toContain('19:00');
    expect(v.reason).toEqual({ code: null, text: 'Захворів' });

    const left = notificationView(dto('session.cancelled', { reason: 'account_deleted' }), 'UTC');
    expect(left.reason).toEqual({ code: 'account_deleted', text: null });
  });

  it('campaign pause: reason code + note; resume date in the viewer zone without a zone label; recruit variant', () => {
    const paused = notificationView(
      dto('game.paused', { pauseReason: 'study_work', note: 'Сесія' }),
      'Europe/Kyiv',
    );
    expect(paused.key).toBe('notifications.game.paused');
    expect(paused.reason).toEqual({ code: 'pause.study_work', text: 'Сесія' });
    expect(lookup('notifications.reasons.pause.study_work')).toBe('навчання чи робота');
    for (const r of ['vacation', 'illness', 'study_work', 'other']) {
      expect(typeof lookup(`notifications.reasons.pause.${r}`)).toBe('string');
    }
    expect(
      notificationView(dto('game.paused', { pauseReason: 'vacation', note: null }), 'UTC').reason,
    ).toEqual({ code: 'pause.vacation', text: null });

    const startsAt = '2026-11-27T17:00:00.000Z';
    const resumed = notificationView(
      dto('game.resumed', { startsAt, recruit: false }),
      'America/New_York',
    );
    expect(resumed.key).toBe('notifications.game.resumed');
    expect(resumed.when).toContain('12:00');
    expect(resumed.when).not.toMatch(/GMT|EST|UTC/);
    const recruit = notificationView(dto('game.resumed', { startsAt, recruit: true }), 'UTC');
    expect(recruit.key).toBe('notifications.game.resumed_recruit');
    expect(String(lookup('notifications.game.resumed_recruit'))).toContain('донабір');
  });

  it('rsvp declined: one member vs «X та ще N»; calendar reminder explains can/cannot/unknown', () => {
    expect(notificationView(dto('session.rsvp_declined', { count: 0 }), 'UTC').key).toBe(
      'notifications.session.rsvp_declined',
    );
    const many = notificationView(dto('session.rsvp_declined', { count: 2 }), 'UTC');
    expect(many.key).toBe('notifications.session.rsvp_declined_many');
    expect(many.count).toBe(2);
    expect(String(lookup(many.key))).toContain('{{count}}');
    const cal = String(lookup('notifications.calendar.empty'));
    expect(cal).toContain('можете, не можете, чи це невідомо');
    const imported = notificationView(dto('calendar.empty', { hasImport: true }), 'UTC');
    expect(imported.key).toBe('notifications.calendar.empty_imported');
    expect(String(lookup(imported.key))).toContain('звичні години');
  });

  it('schedule notifications: own icons, translated texts for every new type', () => {
    const icon = (type: NotificationType) =>
      notificationView({ ...dto(type), category: 'schedule' }, 'UTC').icon;
    expect(icon('poll.created')).toBe('how_to_vote');
    expect(icon('poll.closed')).toBe('how_to_vote');
    expect(icon('session.rsvp_declined')).toBe('event_busy');
    expect(icon('calendar.empty')).toBe('edit_calendar');
    expect(icon('calendar.import_broken')).toBe('sync_problem');
    for (const type of [
      'poll.created',
      'poll.closed',
      'session.created',
      'calendar.empty',
      'calendar.import_broken',
    ] as const) {
      expect(typeof lookup('notifications.' + type)).toBe('string');
    }
  });

  it('poll.closed: the winner, the reason or «no option fits» — like in the bot (PROD-9)', () => {
    const startsAt = '2026-12-05T16:00:00.000Z';
    const key = (params: NotificationDto['params']) =>
      notificationView(dto('poll.closed', params), 'UTC').key;
    expect(key({ startsAt, closeReason: 'all_voted' })).toBe('notifications.poll.closed_all_voted');
    expect(key({ startsAt, closeReason: 'deadline' })).toBe('notifications.poll.closed_deadline');
    expect(key({ startsAt, closeReason: 'gm' })).toBe('notifications.poll.closed');
    expect(key({ startsAt })).toBe('notifications.poll.closed');
    expect(key({})).toBe('notifications.poll.closed_nowinner');
    expect(key({ closeReason: 'all_voted' })).toBe('notifications.poll.closed_nowinner');
    expect(notificationView(dto('poll.closed', { startsAt }), 'UTC').when).toContain('16:00');
    for (const k of ['closed', 'closed_all_voted', 'closed_deadline']) {
      expect(String(lookup(`notifications.poll.${k}`))).toContain(
        'Найзручніший варіант — {{when}}',
      );
    }
    const none = String(lookup('notifications.poll.closed_nowinner'));
    expect(none).toContain('жоден варіант не підійшов');
    expect(none).not.toMatch(/\{\{when\}\}|застосу/i);
  });

  it('tester report: own icon and text (link to the admin page comes from the server)', () => {
    const v = notificationView({ ...dto('tester.report'), category: 'moderation' }, 'UTC');
    expect(v.key).toBe('notifications.tester.report');
    expect(v.icon).toBe('bug_report');
    expect(String(lookup(v.key))).toContain('відгук про сайт');
  });

  it('staff.telegram_required: link icon and a text that asks to link Telegram', () => {
    const v = notificationView(
      { ...dto('staff.telegram_required'), category: 'moderation' },
      'UTC',
    );
    expect(v.key).toBe('notifications.staff.telegram_required');
    expect(v.icon).toBe('link');
    expect(String(lookup(v.key))).toContain('Telegram');
  });

  it('long pause reminder: text names the three choices; quick actions link to the game page', () => {
    const v = notificationView(dto('game.long_pause'), 'UTC');
    expect(v.key).toBe('notifications.game.long_pause');
    const text = String(lookup('notifications.game.long_pause'));
    expect(text).toContain('відновити');
    expect(text).toContain('донабір');
    expect(text).toContain('завершити');
    expect(v.actions).toEqual([
      { labelKey: 'games.actions.resume', action: 'resume' },
      { labelKey: 'games.actions.recruit', action: 'recruit' },
      { labelKey: 'games.pause.panel.finish', action: 'finish' },
    ]);
    for (const a of v.actions) expect(typeof lookup(a.labelKey)).toBe('string');
    // Інші сповіщення — без швидких дій.
    expect(notificationView(dto('game.paused'), 'UTC').actions).toEqual([]);
  });

  it('rating.*: ratee name, deadline in the viewer zone only with closesAt', () => {
    const left = notificationView(
      dto('rating.member_left', { ratee: { publicId: 'r', nickname: 'Арвен' } }),
      'Europe/Kyiv',
    );
    expect(left.key).toBe('notifications.rating.member_left');
    expect(left.ratee).toBe('Арвен');
    expect(left.closes).toBeNull();
    expect(
      notificationView(
        dto('rating.member_left', { ratee: { publicId: 'r', nickname: null } }),
        'UTC',
      ).ratee,
    ).toBeNull();
    const deadline = notificationView(
      dto('rating.deadline', { sessionId: 3, closesAt: '2026-12-09T17:00:00.000Z' }),
      'Europe/Kyiv',
    );
    expect(deadline.closes).toContain('19:00');
    // Без дати сесії — загальний текст; з датою сесії — варіант «сесії {{when}}».
    expect(deadline.key).toBe('notifications.rating.deadline');
    const sessionDeadline = notificationView(
      dto('rating.deadline', {
        sessionId: 3,
        startsAt: '2026-11-25T17:00:00.000Z',
        closesAt: '2026-12-09T17:00:00.000Z',
      }),
      'Europe/Kyiv',
    );
    expect(sessionDeadline.key).toBe('notifications.rating.deadline_session');
    expect(sessionDeadline.when).toContain('19:00');
    expect(lookup('notifications.rating.deadline_session')).toContain('{{when}}');
    expect(lookup('notifications.rating.member_left')).toContain('оцінити цього гравця');
    expect(lookup('notifications.rating.until')).toContain('{{closes}}');
    expect(lookup('notifications.categories.ratings.label')).toEqual(expect.any(String));
    expect(lookup('notifications.categories.ratings.hint')).toEqual(expect.any(String));
    // closesAt в інших типах ігнорується.
    expect(
      notificationView(dto('game.started', { closesAt: '2026-12-09T17:00:00.000Z' }), 'UTC').closes,
    ).toBeNull();
  });

  it('moderation: resolved complaint has no details; digest carries the count; shield icon', () => {
    const resolved = notificationView(
      { ...dto('complaint.resolved'), category: 'moderation', params: {} },
      'UTC',
    );
    expect(resolved.key).toBe('notifications.complaint.resolved');
    expect(resolved.icon).toBe('shield');
    expect(lookup(resolved.key)).not.toMatch(/\{\{/);
    const digest = notificationView(
      { ...dto('moderation.digest'), category: 'moderation', params: { count: 3 } },
      'UTC',
    );
    // Старе зведення (до апеляцій) — лише `count`.
    expect(digest.key).toBe('notifications.moderation.digest_complaints');
    expect(digest.complaints).toEqual({
      key: 'notifications.moderation.units.complaints.few',
      params: { n: 3 },
    });
    expect(digest.appeals).toBeNull();
    expect(lookup(digest.key)).toContain('{{complaints}}');
    expect(lookup('notifications.categories.moderation.label')).toBe('Модерація');
    expect(lookup('notifications.categories.moderation.hint')).toEqual(expect.any(String));
  });

  it('digest: complaints and appeals with plural keys; the zero part is not mentioned', () => {
    const view = (params: NotificationDto['params']) =>
      notificationView({ ...dto('moderation.digest'), category: 'moderation', params }, 'UTC');
    const units = 'notifications.moderation.units';
    const only = view({ count: 0, appeals: 1 });
    expect(only.key).toBe('notifications.moderation.digest_appeals');
    expect(only.complaints).toBeNull();
    expect(only.appeals).toEqual({ key: `${units}.appeals.one`, params: { n: 1 } });
    const both = view({ count: 21, appeals: 12 });
    expect(both.key).toBe('notifications.moderation.digest_both');
    expect(both.complaints).toEqual({ key: `${units}.complaints.one`, params: { n: 21 } });
    expect(both.appeals).toEqual({ key: `${units}.appeals.many`, params: { n: 12 } });
    expect(view({ count: 2, appeals: 0 }).key).toBe('notifications.moderation.digest_complaints');
    expect(view({}).key).toBe('notifications.moderation.digest');
    // Тривоги про тексти (План 37).
    const texts = view({ count: 0, appeals: 0, texts: 3 });
    expect(texts.key).toBe('notifications.moderation.digest_texts');
    expect(texts.texts).toEqual({ key: `${units}.texts.few`, params: { n: 3 } });
    const combos: [NotificationDto['params'], string, string[]][] = [
      [{ texts: 1 }, 'digest_texts', ['texts']],
      [{ count: 1, texts: 1 }, 'digest_complaints_texts', ['complaints', 'texts']],
      [{ appeals: 1, texts: 1 }, 'digest_appeals_texts', ['appeals', 'texts']],
      [{ count: 1, appeals: 1, texts: 1 }, 'digest_all', ['complaints', 'appeals', 'texts']],
    ];
    for (const [params, key, vars] of combos) {
      expect(view(params).key).toBe(`notifications.moderation.${key}`);
      for (const v of vars) {
        expect(lookup(`notifications.moderation.${key}`), key).toContain(`{{${v}}}`);
      }
    }
    for (const kind of ['complaints', 'appeals', 'texts']) {
      for (const form of ['one', 'few', 'many', 'other']) {
        expect(lookup(`${units}.${kind}.${form}`), `${kind}.${form}`).toContain('{{n}}');
      }
    }
    expect(lookup('notifications.moderation.digest_both')).toBe(
      'На розгляд: {{complaints}} та {{appeals}}.',
    );
    expect(lookup('notifications.moderation.digest_appeals')).toBe('На розгляд: {{appeals}}.');
    expect(lookup('notifications.moderation.digest')).not.toMatch(/\{\{/);
  });

  it('appeal.decided: accepted/rejected texts with the sanction type and the note', () => {
    const accepted = notificationView(
      {
        ...dto('appeal.decided'),
        category: 'moderation',
        params: { sanctionType: 'global_ban', accepted: true },
      },
      'UTC',
    );
    expect(accepted.key).toBe('notifications.appeal.decided_accepted');
    expect(accepted.sanction).toBe('notifications.sanction.types.global_ban');
    expect(accepted.reason).toBeNull();
    expect(lookup(accepted.key)).toContain('{{sanction}}');
    const rejected = notificationView(
      {
        ...dto('appeal.decided'),
        category: 'moderation',
        params: { sanctionType: 'warning', accepted: false, reason: 'Підтверджено' },
      },
      'UTC',
    );
    expect(rejected.key).toBe('notifications.appeal.decided_rejected');
    expect(rejected.reason).toEqual({ code: null, text: 'Підтверджено' });
    expect(lookup(rejected.key)).toEqual(expect.any(String));
  });

  it('sanctions: type name, end date, reason; permanent variant; lifted without reason', () => {
    const imposed = notificationView(
      {
        ...dto('sanction.imposed'),
        category: 'moderation',
        params: {
          sanctionType: 'no_paid_apply',
          endsAt: '2026-12-02T10:00:00.000Z',
          reason: 'Неявка без попередження',
        },
      },
      'Europe/Kyiv',
    );
    expect(imposed.key).toBe('notifications.sanction.imposed');
    expect(imposed.sanction).toBe('notifications.sanction.types.no_paid_apply');
    expect(lookup(imposed.sanction!)).toBe('заборона подаватися на платні ігри');
    expect(imposed.until).toEqual(expect.stringContaining('12:00'));
    expect(imposed.reason).toEqual({ code: null, text: 'Неявка без попередження' });
    expect(lookup(imposed.key)).toContain('{{until}}');

    const permanent = notificationView(
      {
        ...dto('sanction.imposed'),
        category: 'moderation',
        params: { sanctionType: 'global_ban', endsAt: null, reason: 'Шахрайство' },
      },
      'UTC',
    );
    expect(permanent.key).toBe('notifications.sanction.imposed_permanent');
    expect(permanent.until).toBeNull();
    expect(lookup(permanent.key)).not.toContain('{{until}}');

    const lifted = notificationView(
      { ...dto('sanction.lifted'), category: 'moderation', params: { sanctionType: 'warning' } },
      'UTC',
    );
    expect(lifted.key).toBe('notifications.sanction.lifted');
    expect(lifted.reason).toBeNull();
    for (const t of [
      'warning',
      'application_limit',
      'no_paid_apply',
      'no_paid_create',
      'global_ban',
      'unknown',
    ]) {
      expect(lookup(`notifications.sanction.types.${t}`)).toEqual(expect.any(String));
    }
  });

  it('unknown type renders the generic text', () => {
    const v = notificationView(
      { ...dto('game.started'), type: 'future.thing' as NotificationType },
      'UTC',
    );
    expect(v.key).toBe('notifications.generic');
  });

  it('notificationTime: just now, relative within a week, date after', () => {
    const now = Date.parse('2026-11-25T12:00:00.000Z');
    expect(notificationTime('2026-11-25T11:59:30.000Z', 'UTC', now).justNow).toBe(true);
    expect(notificationTime('2026-11-25T11:00:00.000Z', 'UTC', now).relative).toMatch(/годин/);
    expect(notificationTime('2026-11-01T11:00:00.000Z', 'UTC', now).relative).toBeNull();
  });

  describe('approximate start time', () => {
    const tz = 'Europe/Kyiv';
    // 5 груд. 2026, 18:00 за Києвом.
    const startsAt = '2026-12-05T16:00:00.000Z';

    it('a windowed session shows the range and asks for «time TBD»', () => {
      const v = notificationView(dto('session.created', { startsAt, startWindowMinutes: 180 }), tz);
      expect(v.when).toBe('5 груд. 2026 р., 18:00–21:00');
      expect(v.whenApprox).toBe(true);
      expect(lookup('notifications.approxTime')).toContain('{{when}}');
      const exact = notificationView(dto('session.created', { startsAt }), tz);
      expect(exact.when).toBe('5 груд. 2026 р., 18:00');
      expect(exact.whenApprox).toBe(false);
    });

    it('a window across midnight shows both dates', () => {
      const v = notificationView(
        dto('session.reminder', { startsAt: '2026-12-05T20:00:00.000Z', startWindowMinutes: 240 }),
        tz,
      );
      expect(v.when).toBe('5 груд. 2026 р., 22:00 – 6 груд. 2026 р., 02:00');
    });

    it('window → exact time is «the GM pinned the time»; the old window is the «from»', () => {
      const v = notificationView(
        dto('session.rescheduled', {
          startsAt: '2026-12-05T17:00:00.000Z',
          startWindowMinutes: null,
          from: startsAt,
          fromWindowMinutes: 180,
        }),
        tz,
      );
      expect(v.key).toBe('notifications.session.rescheduled_pinned');
      expect(lookup(v.key)).toEqual(expect.stringContaining('{{when}}'));
      expect(v.when).toBe('5 груд. 2026 р., 19:00');
      expect(v.whenApprox).toBe(false);
      expect(v.from).toBe('5 груд. 2026 р., 18:00–21:00');
    });

    it('an ordinary move into a window keeps the regular text', () => {
      const v = notificationView(
        dto('session.rescheduled', {
          startsAt,
          startWindowMinutes: 120,
          from: '2026-12-04T16:00:00.000Z',
          fromWindowMinutes: null,
        }),
        tz,
      );
      expect(v.key).toBe('notifications.session.rescheduled');
      expect(v.whenApprox).toBe(true);
    });

    it('session.time_unpinned: the range without the «TBD» suffix (the text says so)', () => {
      const v = notificationView(
        dto('session.time_unpinned', { sessionId: 3, startsAt, startWindowMinutes: 180 }),
        tz,
      );
      expect(v.key).toBe('notifications.session.time_unpinned');
      expect(v.when).toBe('5 груд. 2026 р., 18:00–21:00');
      expect(v.whenApprox).toBe(false);
      expect(v.icon).toBe('schedule');
    });
  });
});
