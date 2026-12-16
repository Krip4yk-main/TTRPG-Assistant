import { describe, expect, it } from 'vitest';
import {
  SUPPORT_FORBIDDEN_WORDS,
  GAME_TERM_FIELDS,
  NOTIFICATION_TYPES,
  type NotificationParams,
  type TelegramButton,
} from '@nri/shared';
import uk from '../i18n/uk.json' with { type: 'json' };
import { CALLBACK_DATA_MAX_BYTES, encodeCallback, parseCallback } from './callback-data.js';
import { formatWhen, renderNotification } from './render.js';

const SITE = 'https://nri.example/';
const base: NotificationParams = {
  gameId: 12,
  gameTitle: 'Прокляття Страда',
  applicationId: 34,
  sessionId: 56,
  // 19:00 за Києвом (UTC+2 у листопаді).
  startsAt: '2026-11-27T17:00:00.000Z',
  from: '2026-11-26T16:30:00.000Z',
  actor: { publicId: 'p1', nickname: 'Ґендальф' },
};
const render = (kind: string, p: NotificationParams = base, b: TelegramButton[] | null = null) =>
  renderNotification(kind, p, b, { siteUrl: SITE });

describe('renderNotification', () => {
  const MODERATION = [
    'complaint.resolved',
    'complaint.replied',
    'tester.replied',
    'moderation.digest',
    'sanction.imposed',
    'sanction.lifted',
    'appeal.decided',
    // Без гри: стан імпорту календаря користувача.
    'calendar.import_broken',
    // Лише на сайті (у Telegram не ставиться), без гри.
    'tester.report',
    'staff.telegram_required',
    'tour.reminder',
    'account.erase_soon',
    'complaint.urgent',
    'report.guest',
    // Без однієї гри: перелік нових.
    'search.digest',
    // Без гри: здобуті ачівки.
    'achievement.earned',
    'year.recap',
    // Без гри: співпраця з партнером (План 82).
    'partnership.ending',
    // Без гри: клуби (План 84).
    'club.gm_invited',
    'club.gm_answered',
    'club.gm_requested',
    'club.request_answered',
    // Ігротека (План 85): посилання на /events, не на гру.
    'event.promoted',
    'event.cancelled',
    // Заклади (План 86): посилання — на клуби чи гру з `gameId`, без `startsAt`.
    'venue.table_requested',
    'venue.table_released',
    // Конвенти (План 91): посилання на сторінку конвенту.
    'convention.promoted',
    'convention.cancelled',
    // Кабінет партнера (План 92): адміністрації, без гри.
    'partner.profile_updated',
  ];
  const gameTypes = NOTIFICATION_TYPES.filter((k) => !MODERATION.includes(k));

  it('partnership.ending: partner name and the last day as ДД.ММ.РРРР (Plan 82)', () => {
    const text = render('partnership.ending', { partnerName: 'Клуб', endsOn: '2026-12-31' }).text;
    expect(text).toContain('«Клуб»');
    expect(text).toContain('31.12.2026');
  });

  it('event.promoted: table, event and time; link to the events page (Plan 85)', () => {
    const { text } = render('event.promoted', {
      gameTitle: 'Втрачена шахта',
      partnerName: 'Субота настолок',
      startsAt: '2026-12-19T16:00:00.000Z',
    });
    expect(text).toContain('«Втрачена шахта»');
    expect(text).toContain('«Субота настолок»');
    expect(text).toContain('Детальніше: https://nri.example/events');
  });

  it('club invites and answers name the club and the person (Plan 84)', () => {
    const actor = { publicId: 'abc', nickname: 'Олена' };
    expect(render('club.gm_invited', { partnerName: 'Дракон', actor }).text).toContain(
      'Олена запрошує вас майстром клубу «Дракон»',
    );
    expect(
      render('club.gm_answered', { partnerName: 'Дракон', actor, accepted: true }).text,
    ).toContain('Олена тепер майстер клубу «Дракон»');
    expect(
      render('club.gm_answered', { partnerName: 'Дракон', actor, accepted: false }).text,
    ).toContain('відхиляє запрошення');
  });

  it('game.converted_to_campaign: campaign by default, module with gameKind', () => {
    const first = (p: NotificationParams) =>
      render('game.converted_to_campaign', p).text.split('\n')[0];
    expect(first(base)).toBe('📖 Гра «Прокляття Страда» стала кампанією — пригоди тривають!');
    expect(first({ ...base, gameKind: 'module' })).toBe(
      '📖 Гра «Прокляття Страда» стала модулем — пригоди тривають!',
    );
  });

  it('achievement.earned: one and several, with the count and a link', () => {
    const one = render('achievement.earned', { achievements: ['first_session'] });
    expect(one.text).toContain('нова ачівка');
    expect(one.text).toContain(`${SITE}achievements`);
    const many = render('achievement.earned', { achievements: ['a', 'b', 'c'] });
    expect(many.text).toContain('нові ачівки: 3');
  });

  it('year.recap: the year and a link', () => {
    const r = render('year.recap', { year: 2026 });
    expect(r.text).toContain('2026');
    expect(r.text).toContain(`${SITE}chronicle?year=2026`);
  });

  it.each(gameTypes)('%s: has a real template, game title and site link', (kind) => {
    const { text } = render(kind, { ...base, offsetMin: 60, reason: 'Хворію' });
    expect(text).not.toContain('notify.');
    expect(text).not.toMatch(/\{\w+\}/);
    expect(text).toContain('Прокляття Страда');
    expect(text).toMatch(
      /Детальніше: https:\/\/nri\.example\/(games\/12|my-applications|my-games|calendar)/,
    );
  });

  it('dead game notices link to «my games»; closed by admin links to the game', () => {
    for (const kind of ['game.stale_reminder', 'game.dead', 'game.suspicious']) {
      expect(render(kind).text).toContain('Детальніше: https://nri.example/my-games');
    }
    expect(render('game.closed_by_admin').text).toContain(
      'Детальніше: https://nri.example/games/12',
    );
  });

  it('moderation: resolved complaint without details; digest with the count and the queue link', () => {
    const resolved = render('complaint.resolved', {});
    expect(resolved.text.split('\n')).toEqual([
      '🛡️ Вашу скаргу розглянуто. Дякуємо, що допомагаєте зберігати спільноту безпечною!',
      '',
      'Детальніше: https://nri.example/my-requests',
    ]);
    expect(resolved.keyboard).toBeUndefined();
    const digest = render('moderation.digest', { count: 4 });
    expect(digest.text.split('\n')).toEqual([
      '🛡️ На розгляд: 4 нові скарги.',
      '',
      'Детальніше: https://nri.example/admin/complaints',
    ]);
  });

  it('digest: complaints and appeals in Ukrainian plural forms, the zero part is not mentioned', () => {
    const first = (params: Parameters<typeof render>[1]) =>
      render('moderation.digest', params).text.split('\n')[0];
    expect(first({ count: 1, appeals: 0 })).toBe('🛡️ На розгляд: 1 нова скарга.');
    expect(first({ count: 5, appeals: 0 })).toBe('🛡️ На розгляд: 5 нових скарг.');
    expect(first({ count: 21 })).toBe('🛡️ На розгляд: 21 нова скарга.');
    expect(first({ count: 0, appeals: 1 })).toBe('🛡️ На розгляд: 1 нова апеляція.');
    expect(first({ count: 0, appeals: 3 })).toBe('🛡️ На розгляд: 3 нові апеляції.');
    expect(first({ count: 0, appeals: 12 })).toBe('🛡️ На розгляд: 12 нових апеляцій.');
    expect(first({ count: 2, appeals: 11 })).toBe(
      '🛡️ На розгляд: 2 нові скарги та 11 нових апеляцій.',
    );
    // Тривоги про тексти (План 37) — сама й разом з іншими.
    expect(first({ count: 0, appeals: 0, texts: 1 })).toBe('🛡️ На розгляд: 1 підозрілий текст.');
    expect(first({ texts: 22 })).toBe('🛡️ На розгляд: 22 підозрілі тексти.');
    expect(first({ count: 1, texts: 5 })).toBe(
      '🛡️ На розгляд: 1 нова скарга та 5 підозрілих текстів.',
    );
    expect(first({ appeals: 1, texts: 1 })).toBe(
      '🛡️ На розгляд: 1 нова апеляція та 1 підозрілий текст.',
    );
    expect(first({ count: 2, appeals: 1, texts: 3 })).toBe(
      '🛡️ На розгляд: 2 нові скарги, 1 нова апеляція та 3 підозрілі тексти.',
    );
    expect(render('moderation.digest', { texts: 2 }).text).toContain(
      'https://nri.example/admin/texts',
    );
    // Порожні параметри (зіпсований запис) — без нулів.
    expect(first({})).toBe('🛡️ Є нові звернення на розгляд.');
    expect(render('moderation.digest', { count: 0, appeals: 2 }).text).toContain(
      'https://nri.example/admin/appeals',
    );
  });

  it('sanctions: type, end date and reason; permanent without a date; lifted', () => {
    const imposed = render('sanction.imposed', {
      sanctionType: 'no_paid_apply',
      endsAt: '2026-12-02T10:00:00.000Z',
      reason: 'Неявка без попередження',
    });
    expect(imposed.text.split('\n')).toEqual([
      '⚠️ На ваш акаунт накладено обмеження «заборона подаватися на платні ігри» до ср, 2 грудня о 12:00.',
      'Причина: Неявка без попередження',
      '',
      'Детальніше: https://nri.example/my-sanctions',
    ]);
    const permanent = render('sanction.imposed', {
      sanctionType: 'global_ban',
      endsAt: null,
      reason: 'Шахрайство',
    });
    expect(permanent.text).toContain('безстрокове обмеження «блокування акаунта»');
    expect(permanent.text).not.toContain('{');
    expect(permanent.text).not.toContain('стерто');
    // Постійний бан — з датою стирання даних; давній бан — без «накладено».
    const wipeAt = '2026-12-31T10:00:00.000Z';
    const ban = { sanctionType: 'global_ban' as const, endsAt: null, reason: 'Шахрайство', wipeAt };
    const wipe = 'дані акаунта буде стерто назавжди — не раніше ніж чт, 31 грудня о 12:00.';
    const fresh = render('sanction.imposed', ban).text.split('\n');
    expect(fresh[0]).toContain('накладено безстрокове');
    expect(fresh[1]).toBe('Причина: Шахрайство');
    expect(fresh[2]).toContain(wipe);
    const old = render('sanction.imposed', { ...ban, reminder: true }).text;
    expect(old).toContain('досі діє');
    expect(old).not.toContain('накладено');
    expect(old).toContain(wipe);
    const lifted = render('sanction.lifted', { sanctionType: 'warning' });
    expect(lifted.text.split('\n')[0]).toBe('✅ Обмеження «попередження» з вашого акаунта знято.');
  });

  it('appeal.decided: accepted / rejected with the note; link to my sanctions', () => {
    const accepted = render('appeal.decided', { sanctionType: 'global_ban', accepted: true });
    expect(accepted.text.split('\n')).toEqual([
      '✅ Вашу апеляцію прийнято: обмеження «блокування акаунта» знято.',
      '',
      'Детальніше: https://nri.example/my-sanctions',
    ]);
    const rejected = render('appeal.decided', {
      sanctionType: 'warning',
      accepted: false,
      reason: 'Порушення підтверджено',
    });
    expect(rejected.text.split('\n').slice(0, 2)).toEqual([
      '❌ Вашу апеляцію на обмеження «попередження» відхилено.',
      'Причина: Порушення підтверджено',
    ]);
    expect(rejected.text).not.toContain('стерто');
    const ban = render('appeal.decided', {
      sanctionType: 'global_ban',
      accepted: false,
      wipeAt: '2026-12-31T10:00:00.000Z',
    });
    expect(ban.text).toContain('стерто назавжди — не раніше ніж чт, 31 грудня о 12:00.');
    expect(render('appeal.decided', {}).text).toContain(
      'Вашу апеляцію на обмеження «обмеження» розглянуто.',
    );
  });

  it('replies of the administration (План 63): the text is on «Мої звернення», with a link there', () => {
    const resolved = render('complaint.resolved', { complaintId: 7, replied: true });
    expect(resolved.text).toContain('написала вам пояснення');
    expect(resolved.text).toContain(`${SITE}my-requests?complaint=7`);
    expect(render('complaint.resolved', { complaintId: 7 }).text).not.toContain('пояснення');
    expect(render('complaint.replied', { complaintId: 7 }).text).toContain(
      'відповіла на вашу скаргу',
    );
    const tester = render('tester.replied', { testerReportId: 3 });
    expect(tester.text).toContain('відгук про сайт');
    expect(tester.text).toContain(`${SITE}my-requests?report=3`);
  });

  it('session.first_rsvp (План 64): the nearest session with «Буду / Не зможу»; no time — «remind the GM»', () => {
    const r = render('session.first_rsvp', base, [
      { action: 'rsvp', sessionId: 56, value: 'going' },
      { action: 'rsvp', sessionId: 56, value: 'not_going' },
    ]);
    expect(r.text).toContain('Прокляття Страда');
    expect(r.text).toContain('Будете?');
    expect(r.keyboard).toBeDefined();
    const none = render('session.first_rsvp', {
      gameId: 12,
      gameTitle: 'Прокляття Страда',
      noTime: true,
    });
    expect(none.text).toContain('нагадайте майстру');
    expect(none.keyboard).toBeUndefined();
  });

  it('every NotificationType has a uk.json template', () => {
    for (const kind of NOTIFICATION_TYPES) {
      const [group, name] = kind.split('.') as [string, string];
      const g = (uk.notify as Record<string, unknown>)[group] as Record<string, unknown>;
      expect(typeof g[name], kind).toBe('string');
    }
  });

  it('rating.*: invitation texts, deadline line in the recipient zone, link to the rate page', () => {
    const closesAt = '2026-12-09T17:00:00.000Z'; // 19:00 за Києвом
    const session = render('rating.session_open', {
      gameId: 12,
      gameTitle: 'Гра',
      sessionId: 56,
      closesAt,
    });
    expect(session.text).toBe(
      [
        '⭐ Сесію гри «Гра» завершено — оцініть тих, з ким грали.',
        `Оцінити можна до ${formatWhen(closesAt)}.`,
        '',
        'Детальніше: https://nri.example/games/12/rate?session=56',
      ].join('\n'),
    );
    expect(session.keyboard).toBeUndefined();
    const final = render('rating.final_open', { gameId: 12, gameTitle: 'Гра', closesAt });
    expect(final.text.split('\n')[0]).toBe('⭐ Час оцінити учасників гри «Гра».');
    expect(final.text).toContain('https://nri.example/games/12/rate');
    expect(final.text).not.toContain('?session=');
    // «Вихідна» оцінка, поки гра йде: без дедлайну — без рядка строку.
    const left = render('rating.member_left', {
      gameId: 12,
      gameTitle: 'Гра',
      ratee: { publicId: 'p9', nickname: 'Арагорн' },
    });
    expect(left.text).toBe(
      [
        '⭐ Арагорн більше не грає в «Гра» — можете оцінити цього гравця.',
        '',
        'Детальніше: https://nri.example/games/12/rate',
      ].join('\n'),
    );
    const anon = render('rating.member_left', {
      gameId: 12,
      gameTitle: 'Гра',
      ratee: { publicId: 'p9', nickname: null },
    });
    expect(anon.text.split('\n')[0]).toContain(uk.notify.someone);
    const deadline = render('rating.deadline', { gameId: 12, gameTitle: 'Гра', closesAt }, null);
    expect(deadline.text.split('\n')[0]).toBe(
      '⏳ Вікно оцінювання в грі «Гра» скоро закриється — ще встигнете оцінити тих, з ким грали.',
    );
    expect(deadline.text).toContain(`Оцінити можна до ${formatWhen(closesAt)}.`);
    const startsAt = '2026-11-27T17:00:00.000Z';
    const sessionDeadline = render('rating.deadline', {
      gameId: 12,
      gameTitle: 'Гра',
      sessionId: 56,
      startsAt,
      closesAt,
    });
    expect(sessionDeadline.text.split('\n')[0]).toBe(
      `⏳ Вікно оцінювання сесії ${formatWhen(startsAt)} у грі «Гра» скоро закриється — ще встигнете оцінити тих, з ким грали.`,
    );
    expect(sessionDeadline.text).toContain('https://nri.example/games/12/rate?session=56');
    expect(
      renderNotification('rating.deadline', { gameId: 12, closesAt }, null, {
        siteUrl: SITE,
        timeZone: 'Asia/Tokyo',
      }).text,
    ).toContain(`до ${formatWhen(closesAt, 'Asia/Tokyo')}`);
  });

  it('search.digest: every game with its link, titles as is; «more» only when there are', () => {
    const games = [
      { id: 7, title: 'Морія <b>' },
      { id: 8, title: 'Рівендел' },
    ];
    expect(
      render('search.digest', { games, more: true }).text.split(String.fromCharCode(10)),
    ).toEqual([
      '🔎 Нові ігри за вашими збереженими фільтрами:',
      '• «Морія <b>»',
      'https://nri.example/games/7',
      '• «Рівендел»',
      'https://nri.example/games/8',
      'Є й інші — шукайте на сайті.',
      '',
      'Детальніше: https://nri.example/?sort=newest&view=player',
    ]);
    expect(render('search.digest', { games }).text).not.toContain('інші');
    const one = render('search.digest', { games: games.slice(0, 1) }).text;
    expect(one).toContain('«Морія <b>»');
    expect(one.match(/https:/g)).toHaveLength(1);
  });

  it('game.terms_changed: names of the changed fields only, unknown ones skipped', () => {
    const lines = (changedFields: string[]) =>
      render('game.terms_changed', { ...base, changedFields } as NotificationParams).text.split(
        '\n',
      );
    expect(lines(['price', 'address', 'майбутнє', 'limits'])).toEqual([
      '📝 Майстер змінив умови гри «Прокляття Страда».',
      'Що змінилось: ціна, адреса, межі й завіси.',
      '',
      'Детальніше: https://nri.example/games/12',
    ]);
    expect(lines(['майбутнє'])).toHaveLength(3);
    const applicant = render('game.terms_changed', {
      ...base,
      changedFields: ['price'],
      applicant: true,
    }).text;
    expect(applicant).toContain('на яку ви подали заявку');
    expect(applicant).toContain('Що змінилось: ціна.');
    for (const f of GAME_TERM_FIELDS) expect(lines([f])[1]).not.toContain('notify.');
    expect(Object.keys(uk.notify.terms).sort()).toEqual([...GAME_TERM_FIELDS, 'list'].sort());
  });

  it('application.created: actor, link to applications, approve/reject buttons', () => {
    const r = render('application.created', base, [
      { action: 'approve', applicationId: 34 },
      { action: 'reject', applicationId: 34 },
    ]);
    expect(r.text).toContain('Ґендальф');
    expect(r.text).toContain('https://nri.example/games/12/applications');
    expect(r.keyboard).toEqual([
      [
        { text: uk.notify.buttons.approve, callback_data: 'a:34:ok' },
        { text: uk.notify.buttons.reject, callback_data: 'a:34:no' },
      ],
    ]);
  });

  it('session.reminder: offset phrasing, Kyiv time, RSVP buttons', () => {
    const r = render('session.reminder', { ...base, offsetMin: 1440 }, [
      { action: 'rsvp', sessionId: 56, value: 'going' },
      { action: 'rsvp', sessionId: 56, value: 'not_going' },
    ]);
    expect(r.text).toContain(uk.notify.offset['1440']);
    expect(r.text).toContain('19:00');
    expect(r.text).toContain('27');
    expect(r.keyboard![0]!.map((b) => b.callback_data)).toEqual(['r:56:y', 'r:56:n']);
    expect(render('session.reminder', { ...base, offsetMin: 60 }).text).toContain('за годину');
    expect(render('session.reminder', { ...base, offsetMin: 15 }).text).toContain('15 хвилин');
    expect(render('session.reminder', { ...base, offsetMin: 7 }).text).toContain('за 7 хв');
  });

  it('approximate time: reminder, reschedule and pin show the window or the exact time', () => {
    // 19:00–21:00 за Києвом.
    const w = { ...base, startWindowMinutes: 120 };
    expect(render('session.reminder', { ...w, offsetMin: 60 }).text).toContain(
      'пт, 27 листопада, початок між 19:00 і 21:00',
    );
    // З точного на вікно.
    const moved = render('session.rescheduled', w).text;
    expect(moved).toContain('було чт, 26 листопада о 18:30');
    expect(moved).toContain('тепер пт, 27 листопада, початок між 19:00 і 21:00');
    // Уточнення: з вікна на точний час — окремий текст.
    const pinned = render('session.rescheduled', { ...base, fromWindowMinutes: 90 }).text;
    expect(pinned).toContain('Уточнено час сесії гри «Прокляття Страда»');
    expect(pinned).toContain('пт, 27 листопада о 19:00');
    expect(pinned).toContain('було чт, 26 листопада, початок між 18:30 і 20:00');
    // Нагадування майстру уточнити час.
    expect(render('session.time_unpinned', w).text).toMatch(
      /Сесія гри «Прокляття Страда» \(пт, 27 листопада, початок між 19:00 і 21:00\).*Уточніть/,
    );
    expect(render('session.time_unpinned', w).text).toContain(
      'https://nri.example/games/12?session=56',
    );
  });

  it('approximate time across the spring DST switch: end in UTC ms', () => {
    // Київ, 28.03.2027: 02:00 EET (00:00 UTC) + 180 хв = 06:00 EEST.
    const text = render('session.reminder', {
      ...base,
      startsAt: '2027-03-28T00:00:00.000Z',
      startWindowMinutes: 180,
      offsetMin: 60,
    }).text;
    expect(text).toContain('початок між 02:00 і 06:00');
  });

  it('approximate time across midnight: the end is «наступного дня»', () => {
    // 22:00 за Києвом (20:00 UTC) + 240 хв = 02:00 наступного дня.
    const text = render('session.reminder', {
      ...base,
      startsAt: '2026-11-27T20:00:00.000Z',
      startWindowMinutes: 240,
      offsetMin: 60,
    }).text;
    expect(text).toContain('пт, 27 листопада, початок між 22:00 і 02:00 наступного дня');
  });

  it('session.rescheduled shows old and new time; cancelled shows the reason', () => {
    const r = render('session.rescheduled');
    expect(r.text).toContain('18:30');
    expect(r.text).toContain('19:00');
    const c = render('session.cancelled', { ...base, reason: 'Майстер захворів' });
    expect(c.text).toContain('Причина: Майстер захворів');
    expect(render('session.cancelled', { ...base, reason: null }).text).not.toContain('Причина');
  });

  it('campaign pause: reason and note; resume with the first session in the recipient zone; recruit variant; long pause', () => {
    const p = render('game.paused', { ...base, pauseReason: 'vacation', note: 'До березня' });
    expect(p.text.split('\n').slice(0, 2)).toEqual([
      uk.notify.game.paused.replace('{game}', 'Прокляття Страда'),
      'Причина: відпустка — До березня',
    ]);
    expect(render('game.paused', { ...base, pauseReason: 'illness', note: null }).text).toContain(
      'Причина: хвороба\n',
    );
    expect(render('game.paused', { ...base }).text).not.toContain('Причина');

    const ny = renderNotification('game.resumed', { ...base, recruit: false }, null, {
      siteUrl: SITE,
      timeZone: 'America/New_York',
    });
    expect(ny.text.split('\n')[0]).toBe(
      '▶️ Кампанія «Прокляття Страда» продовжується! Перша сесія — пт, 27 листопада о 12:00.',
    );
    expect(ny.text).toContain('Детальніше: https://nri.example/games/12');
    expect(render('game.resumed', { ...base, recruit: true }).text).toContain('донабір');
    expect(render('game.resumed', { ...base, recruit: false }).text).not.toContain('донабір');

    const long = render('game.long_pause');
    expect(long.text).toContain('понад 90 днів');
    expect(long.text).toContain('Детальніше: https://nri.example/games/12');
  });

  it('account_deleted reason uses the dedicated variant', () => {
    const left = render('member.left', { ...base, actor: null, reason: 'account_deleted' });
    expect(left.text).toContain(
      uk.notify.member.left_account_deleted.replace('{game}', base.gameTitle!),
    );
    expect(render('member.left').text).toContain('Ґендальф покидає');
    expect(render('game.cancelled', { ...base, reason: 'account_deleted' }).text).toContain(
      'акаунт майстра видалено',
    );
    expect(
      render('application.withdrawn', { ...base, actor: null, reason: 'account_deleted' }).text,
    ).toContain('акаунт гравця видалено');
  });

  it('cancelled oneshot: when the game was to be (window, account_deleted); a campaign — no such line', () => {
    const { startsAt, ...noTime } = base;
    const lines = (p: object) => render('game.cancelled', p).text.split('\n');
    expect(lines({ ...noTime, startsAt })[1]).toBe('Гра мала відбутися: пт, 27 листопада о 19:00.');
    expect(lines({ ...noTime, startsAt, startWindowMinutes: 120 })[1]).toContain(
      'початок між 19:00 і 21:00',
    );
    const deleted = lines({ ...noTime, startsAt, reason: 'account_deleted' });
    expect(deleted[0]).toContain('акаунт майстра видалено');
    expect(deleted[1]).toContain('пт, 27 листопада о 19:00');
    for (const p of [noTime, { ...noTime, startsAt: 'зіпсована' }]) {
      expect(lines(p).join('\n')).not.toContain('мала відбутися');
    }
  });

  it('missing actor/title/time fall back to neutral words', () => {
    const r = render('application.created', { gameId: 1 });
    expect(r.text).toContain(uk.notify.unknownGame);
    expect(render('session.cancelled', { gameId: 1 }).text).toContain(uk.notify.unknownTime);
  });

  it('pending reminder (to the GM, with the applicant) and expired (to the player)', () => {
    const r = render('application.pending_reminder');
    expect(r.text.split('\n')[0]).toBe(
      '⏳ Заявка від Ґендальф на гру «Прокляття Страда» чекає на ваше рішення вже 3 дні. Через 14 днів без рішення вона стане простроченою.',
    );
    expect(r.text).toContain('Детальніше: https://nri.example/games/12/applications');
    expect(render('application.pending_reminder', { gameId: 1, gameTitle: 'Гра' }).text).toMatch(
      /^⏳ Заявка на гру «Гра» чекає/,
    );
    const e = render('application.expired');
    expect(e.text).toContain('прострочена');
    expect(e.text).toContain('Детальніше: https://nri.example/my-applications');
  });

  it('session summary: game, session date, excerpt as its own paragraph, game link', () => {
    const r = render('session.summary', { ...base, excerpt: 'Герої дісталися замку…' });
    expect(r.text.split('\n')).toEqual([
      '📜 Майстер поділився підсумком сесії гри «Прокляття Страда» (пт, 27 листопада о 19:00):',
      '',
      'Герої дісталися замку…',
      '',
      'Детальніше: https://nri.example/games/12',
    ]);
    expect(r.keyboard).toBeUndefined();
    // Без уривка — лише заголовок і посилання.
    expect(render('session.summary', base).text.split('\n')).toHaveLength(3);
  });

  it('withdrawn / left without an actor use the _noactor variants', () => {
    const w = render('application.withdrawn', { gameId: 1, gameTitle: 'Гра' });
    expect(w.text.split('\n')[0]).toBe('↩️ Заявку на гру «Гра» відкликано.');
    const l = render('member.left', { gameId: 1, gameTitle: 'Гра' });
    expect(l.text.split('\n')[0]).toBe('🚪 Гравець покидає гру «Гра».');
    expect(w.text + l.text).not.toContain(uk.notify.someone);
    // Причина account_deleted має перевагу над _noactor.
    expect(
      render('member.left', { gameId: 1, gameTitle: 'Гра', reason: 'account_deleted' }).text,
    ).toContain('акаунт видалено');
  });

  it('application.created without an actor drops "від …"', () => {
    const r = render('application.created', { gameId: 1, gameTitle: 'Гра' });
    expect(r.text.split('\n')[0]).toBe('📜 Нова заявка на гру «Гра».');
    expect(r.text).not.toContain(uk.notify.someone);
  });

  it('reminder without an offset has no double space', () => {
    const r = render('session.reminder', {
      gameId: 1,
      gameTitle: 'Гра',
      sessionId: 2,
      startsAt: '2026-11-28T17:00:00.000Z',
    });
    expect(r.text).not.toMatch(/ {2}/);
    expect(r.text.split('\n')[0]).toBe(
      '⏰ Нагадування: сесія гри «Гра» — сб, 28 листопада о 19:00.',
    );
  });

  it('uses the recipient time zone; an invalid zone falls back to Kyiv', () => {
    const p = { gameId: 1, gameTitle: 'Гра', startsAt: '2026-11-28T17:00:00.000Z' };
    const ny = renderNotification('session.cancelled', p, null, {
      siteUrl: 'https://s',
      timeZone: 'America/New_York',
    });
    expect(ny.text).toContain('о 12:00');
    const bad = renderNotification('session.cancelled', p, null, {
      siteUrl: 'https://s',
      timeZone: 'Not/AZone',
    });
    expect(bad.text).toContain('о 19:00');
  });

  it('passes HTML-ish values through as plain text (sent without parse_mode)', () => {
    const evil = '<b>Бал</b> & <a href="x">link</a> {actor}';
    const r = render('application.created', {
      ...base,
      gameTitle: evil,
      actor: { publicId: 'p', nickname: '<i>Хакер</i>&amp;' },
    });
    expect(r.text).toContain(`«${evil}»`);
    expect(r.text).toContain('<i>Хакер</i>&amp;');
    const s = render('session.cancelled', { ...base, reason: '<script>x</script>' });
    expect(s.text).toContain('Причина: <script>x</script>');
  });

  it('game.finished appends the genre thank-you, falling back to default', () => {
    const genres = [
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
    ];
    const thanks = uk.thanks as Record<string, string>;
    const texts = new Set<string>();
    for (const g of genres) {
      expect(thanks[g], g).toBeTruthy();
      const r = render('game.finished', { ...base, genreSlug: g });
      expect(r.text).toContain(thanks[g]);
      expect(r.text).toContain('завершено');
      texts.add(thanks[g]!);
    }
    expect(texts.size).toBe(11);
    expect(Object.keys(thanks).sort()).toEqual([...genres, 'default'].sort());
    for (const t of Object.values(thanks)) expect(t).not.toMatch(/донат|підтрима|monobank/i);
    expect(render('game.finished', { ...base, genreSlug: 'unknown' }).text).toContain(
      thanks.default,
    );
    expect(render('game.finished', { ...base, genreSlug: null }).text).toContain(thanks.default);
  });

  it('game.finished adds the support line only when the support page is set (План 71)', () => {
    const url = 'https://example.test/support-page';
    const on = (kind: string) =>
      renderNotification(kind, { ...base, genreSlug: 'fantasy' }, null, {
        siteUrl: SITE,
        supportUrl: url,
      }).text;
    expect(on('game.finished')).toContain(`Підтримати НРІ Асистент: ${url}`);
    expect(on('session.reminder')).not.toContain(url);
    const off = renderNotification('game.finished', base, null, {
      siteUrl: SITE,
      supportUrl: null,
    });
    expect(off.text).not.toContain('Підтримати');
    const line = (uk as { support: { line: string } }).support.line;
    for (const w of SUPPORT_FORBIDDEN_WORDS) expect(line.toLowerCase()).not.toContain(w);
  });

  it('unknown kind → generic text, no crash', () => {
    expect(render('something.new', {}).text).toBe(uk.notify.generic);
  });

  it('caps text at the Telegram limit', () => {
    const r = render('session.cancelled', { ...base, reason: 'x'.repeat(5000) });
    expect(r.text.length).toBeLessThanOrEqual(4096);
  });

  it('no buttons → no keyboard', () => {
    expect(render('game.started').keyboard).toBeUndefined();
  });
});

describe('formatWhen', () => {
  it('uses Europe/Kyiv by default and a given zone otherwise', () => {
    expect(formatWhen('2026-07-01T12:00:00.000Z')).toContain('15:00');
    expect(formatWhen('2026-07-01T12:00:00.000Z', 'UTC')).toContain('12:00');
    expect(formatWhen('nope')).toBeNull();
    expect(formatWhen(undefined)).toBeNull();
  });
});

describe('poll notifications', () => {
  const options = [
    { id: 41, n: 1, startsAt: '2026-11-27T17:00:00.000Z' },
    { id: 42, n: 2, startsAt: '2026-11-28T16:30:00.000Z' },
  ];
  const buttons: TelegramButton[] = options.flatMap((o) =>
    (['yes', 'no', 'maybe'] as const).map((value): TelegramButton => ({
      action: 'vote',
      optionId: o.id,
      n: o.n,
      value,
    })),
  );
  const poll: NotificationParams = {
    gameId: 12,
    gameTitle: 'Прокляття Страда',
    pollId: 9,
    pollKind: 'one_off',
    pollOptions: options,
    closesAt: '2026-11-26T20:00:00.000Z',
  };

  it('poll.created: options in the viewer zone, deadline, one keyboard row per option', () => {
    const r = render('poll.created', poll, buttons);
    expect(r.text.split('\n')[0]).toContain('«Прокляття Страда»');
    expect(r.text).toContain('1) пт, 27 листопада о 19:00');
    expect(r.text).toContain('2) сб, 28 листопада о 18:30');
    expect(r.text).toContain('Відповісти можна до чт, 26 листопада о 22:00.');
    expect(r.text).toContain('Детальніше: https://nri.example/games/12?poll=9');
    expect(r.keyboard).toEqual([
      [
        { text: '1 · ✅ можу', callback_data: 'v:41:y' },
        { text: '❌ не можу', callback_data: 'v:41:n' },
        { text: '🤔 якщо треба', callback_data: 'v:41:m' },
      ],
      [
        { text: '2 · ✅ можу', callback_data: 'v:42:y' },
        { text: '❌ не можу', callback_data: 'v:42:n' },
        { text: '🤔 якщо треба', callback_data: 'v:42:m' },
      ],
    ]);
    const tz = renderNotification('poll.created', poll, buttons, {
      siteUrl: SITE,
      timeZone: 'Europe/Warsaw',
    });
    expect(tz.text).toContain('1) пт, 27 листопада о 18:00');
  });

  it('regular poll and closed variants', () => {
    const regular = render('poll.created', { ...poll, pollKind: 'regular' });
    expect(regular.text).toContain('новий регулярний час');
    expect(regular.text).toContain('1) щотижня, починаючи з пт, 27 листопада о 19:00');
    const won = { gameId: 12, gameTitle: 'Г', pollId: 9, startsAt: options[0]!.startsAt };
    expect(render('poll.closed', { ...won, closeReason: 'all_voted' }).text).toContain(
      'Усі гравці гри «Г» відповіли',
    );
    expect(render('poll.closed', { ...won, closeReason: 'deadline' }).text).toContain(
      'Час голосування в грі «Г» минув. Найзручніший варіант — пт, 27 листопада о 19:00.',
    );
    const none = render('poll.closed', { gameId: 12, gameTitle: 'Г', closeReason: 'deadline' });
    expect(none.text).toContain('жоден варіант не підійшов');
    expect(none.keyboard).toBeUndefined();
  });
});

describe('callback data', () => {
  it('round-trips and stays within 64 bytes even for huge ids', () => {
    const big = Number.MAX_SAFE_INTEGER;
    const buttons: TelegramButton[] = [
      { action: 'approve', applicationId: big },
      { action: 'reject', applicationId: big },
      { action: 'rsvp', sessionId: big, value: 'going' },
      { action: 'rsvp', sessionId: big, value: 'not_going' },
    ];
    for (const b of buttons) {
      const data = encodeCallback(b);
      expect(Buffer.byteLength(data)).toBeLessThanOrEqual(CALLBACK_DATA_MAX_BYTES);
      expect(parseCallback(data)).toEqual(
        b.action === 'rsvp'
          ? { action: 'rsvp', id: big, value: b.value }
          : { action: b.action, id: big },
      );
    }
  });

  it('poll votes: v:<optionId>:y|n|m round-trips within 64 bytes', () => {
    const big = Number.MAX_SAFE_INTEGER;
    for (const value of ['yes', 'no', 'maybe'] as const) {
      const data = encodeCallback({ action: 'vote', optionId: big, n: 6, value });
      expect(Buffer.byteLength(data)).toBeLessThanOrEqual(CALLBACK_DATA_MAX_BYTES);
      expect(parseCallback(data)).toEqual({ action: 'vote', id: big, value });
    }
    expect(encodeCallback({ action: 'vote', optionId: 7, n: 1, value: 'maybe' })).toBe('v:7:m');
  });

  it('rejects foreign or malformed data', () => {
    for (const d of [
      '',
      'a:1:y',
      'r:1:ok',
      'r:1:m',
      'v:1:ok',
      'v:0:y',
      'v:1:x',
      'v:1:y:2',
      'a:0:ok',
      'a:-1:ok',
      'a:01:ok',
      'x:1:ok',
      'a:1:ok:x',
    ]) {
      expect(parseCallback(d), d).toBeNull();
    }
  });
});

describe('smart reschedule and calendar reminder', () => {
  const p: NotificationParams = {
    gameId: 12,
    gameTitle: 'Гра',
    sessionId: 56,
    startsAt: '2026-11-27T17:00:00.000Z',
    actor: { publicId: 'p1', nickname: 'Аня' },
    count: 0,
  };

  it('session.rsvp_declined: one member, several members, link to the session', () => {
    const one = render('session.rsvp_declined', p);
    expect(one.text.split('\n')[0]).toContain(
      'Аня не зможе прийти на сесію гри «Гра» (пт, 27 листопада о 19:00)',
    );
    expect(one.text).toContain('Детальніше: https://nri.example/games/12?session=56');
    expect(one.keyboard).toBeUndefined();
    const many = render('session.rsvp_declined', { ...p, count: 2 });
    expect(many.text).toContain('Аня та ще 2 з групи не зможуть прийти');
  });

  it('session.x_card: anonymous, names the game, links to the session, no buttons', () => {
    const r = render('session.x_card', {
      gameId: 12,
      gameTitle: 'Гра',
      sessionId: 56,
      startsAt: '2026-11-27T17:00:00.000Z',
      startWindowMinutes: null,
    });
    expect(r.text.split('\n')[0]).toBe(
      '✋ Хтось із гравців підняв X-Card на сесії гри «Гра». Зупиніть або змініть сцену — без питань і без пошуку, хто це був.',
    );
    expect(r.text).toContain('Детальніше: https://nri.example/games/12?session=56');
    expect(r.keyboard).toBeUndefined();
  });

  it('calendar.empty: explains can/cannot/unknown, links to the calendar', () => {
    const r = render('calendar.empty', { gameId: 12, gameTitle: 'Гра' });
    expect(r.text).toContain('майстер гри «Гра»');
    expect(r.text).toContain('можете, не можете, чи це невідомо');
    expect(r.text).toContain('Детальніше: https://nri.example/calendar');
  });

  it('calendar.empty with an import only: suggests adding usual hours', () => {
    const r = render('calendar.empty', { gameId: 12, gameTitle: 'Гра', hasImport: true });
    expect(r.text).toContain('звичні години');
    expect(r.text).toContain('майстер гри «Гра»');
    expect(r.text).toContain('Детальніше: https://nri.example/calendar');
  });

  it('calendar.import_broken: no params, links to the calendar', () => {
    const r = render('calendar.import_broken', {});
    expect(r.text).toContain('автооновлення зупинено');
    expect(r.text).toContain('Детальніше: https://nri.example/calendar');
  });
});
