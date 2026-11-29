import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME,
  NOTIFICATION_TYPES,
  THEME_IDS,
  type NotificationParams,
  type TelegramOutboxItem,
} from '@nri/shared';
import { strings } from '../../test/voice-rules.js';
import { renderItem, renderNotification } from '../delivery/render.js';
import { lookup, makeT } from './t.js';
import uk from './uk.json' with { type: 'json' };
import { VOICES, voiceT } from './voices.js';

/** Ключі, які кожен голос мусить мати (План 30, Task 5). */
const REQUIRED = [
  'link.success',
  ...['approved', 'rejected', 'created'].map((k) => `notify.application.${k}`),
  ...['reminder', 'reminder_nooffset', 'created', 'rescheduled', 'cancelled', 'summary'].map(
    (k) => `notify.session.${k}`,
  ),
  ...['started', 'finished', 'cancelled', 'paused', 'resumed'].map((k) => `notify.game.${k}`),
  ...['session_open', 'final_open'].map((k) => `notify.rating.${k}`),
  // Закриття приходить лише з причиною (`all_voted`, `deadline`) чи без переможця — потрібні всі.
  ...['created', 'closed', 'closed_all_voted', 'closed_deadline', 'closed_nowinner'].map(
    (k) => `notify.poll.${k}`,
  ),
  ...['approved', 'rejected', 'going', 'not_going'].map((k) => `actions.done.${k}`),
  'notify.generic',
];

/** Безпека й модерація — без прикрас: жоден голос не перекриває. */
const PROTECTED =
  /x_card|^notify\.(sanction|complaint|appeal|moderation|staff|tester)|^notify\.member\.(kicked|banned)|^link\.banned|^actions\.errors|closed_by_admin/;

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
const emojis = (s: string) => s.match(/\p{Extended_Pictographic}/gu)?.length ?? 0;
const cases = THEME_IDS.map((id) => [id, strings(VOICES[id])] as const);
const commonT = makeT();

describe('голоси дизайнів', () => {
  it('є для всіх дизайнів і лише для них', () => {
    expect(Object.keys(VOICES).sort()).toEqual([...THEME_IDS].sort());
  });

  it.each(cases)('%s: потрібні ключі є, невідомих спільному словнику немає', (_id, all) => {
    const keys = all.map(([k]) => k);
    expect(REQUIRED.filter((k) => !keys.includes(k))).toEqual([]);
    expect(keys.filter((k) => lookup(uk, k) === undefined)).toEqual([]);
  });

  it.each(cases)('%s: підстановки ті самі, що й у спільному тексті', (_id, all) => {
    for (const [k, v] of all) expect(placeholders(v), k).toEqual(placeholders(lookup(uk, k) ?? ''));
  });

  it.each(cases)('%s: ключі безпеки й модерації не перекрито', (_id, all) => {
    expect(all.map(([k]) => k).filter((k) => PROTECTED.test(k))).toEqual([]);
  });

  it.each(cases)('%s: коротко, щонайбільше один емодзі на повідомлення', (_id, all) => {
    for (const [k, v] of all) {
      expect(v.length, k).toBeLessThanOrEqual(260);
      // Подяка після гри й дописаний статус ідуть у повідомлення, де емодзі вже є.
      const max = k === 'notify.game.finished' || k.startsWith('actions.done.') ? 0 : 1;
      expect(emojis(v), k).toBeLessThanOrEqual(max);
      // Відповідь на кнопку — до 200 символів разом із рядком «понад максимум».
      if (k.startsWith('actions.done.')) expect(v.length, k).toBeLessThanOrEqual(100);
    }
  });

  it('голоси різні: жоден рядок не збігається зі спільним чи з іншим голосом', () => {
    const seen = new Map(strings(uk).map(([k, v]) => [v, `uk ${k}`]));
    for (const [id, all] of cases) {
      for (const [k, v] of all) {
        expect(seen.get(v), `${id} ${k}`).toBeUndefined();
        seen.set(v, `${id} ${k}`);
      }
    }
  });
});

describe('voiceT', () => {
  const vars = { game: 'Гра' };

  it('перекриває ключ; бракує — спільний текст', () => {
    expect(voiceT('dungeon')('notify.game.cancelled', vars)).toBe(
      VOICES.dungeon.notify.game.cancelled.replace('{game}', 'Гра'),
    );
    expect(voiceT('dungeon')('notify.member.kicked', vars)).toBe(
      commonT('notify.member.kicked', vars),
    );
    expect(voiceT('dungeon')('немає.такого')).toBe('немає.такого');
  });

  it.each([undefined, null, '', 'classic', 'constructor', '__proto__', 7])(
    'невідома тема %s → спільний текст',
    (theme) => {
      expect(voiceT(theme)('notify.game.cancelled', vars)).toBe(
        commonT('notify.game.cancelled', vars),
      );
    },
  );
});

describe('видане повідомлення → текст голосом отримувача', () => {
  const params: NotificationParams = {
    gameId: 12,
    gameTitle: 'Прокляття Страда',
    applicationId: 34,
    sessionId: 56,
    startsAt: '2026-11-27T17:00:00.000Z',
    from: '2026-11-26T16:30:00.000Z',
    actor: { publicId: 'p1', nickname: 'Ґендальф' },
    closesAt: '2026-12-09T17:00:00.000Z',
    offsetMin: 60,
    excerpt: 'Ви дійшли до замку.',
    genreSlug: 'noir',
  };
  const text = (kind: string, theme?: string, p = params) =>
    renderItem(
      {
        id: 1,
        chatId: '5',
        kind,
        params: p,
        buttons: null,
        attempts: 1,
        timeZone: 'Europe/Kyiv',
        silent: false,
        ...(theme === undefined ? {} : { theme }),
      } as TelegramOutboxItem,
      'https://nri.example',
    ).text;

  it.each(THEME_IDS.map((id) => [id]))('%s: усі типи рендеряться з фактами', (theme) => {
    for (const kind of NOTIFICATION_TYPES) {
      const voiced = text(kind, theme);
      expect(voiced, kind).not.toMatch(/\{\w+\}|notify\./);
      expect(voiced.length, kind).toBeLessThanOrEqual(4096);
    }
    const moved = text('session.rescheduled', theme);
    expect(moved).toContain('«Прокляття Страда»');
    expect(moved).toContain('чт, 26 листопада о 18:30');
    expect(moved).toContain('пт, 27 листопада о 19:00');
    expect(text('session.reminder', theme)).toContain('за годину');
    expect(text('session.summary', theme)).toMatch(/:\n\nВи дійшли до замку\./);
    expect(text('application.approved', theme)).not.toBe(text('application.approved'));
  });

  it('скасований ваншот: час гри — в кожному голосі, теж після видалення акаунта майстра', () => {
    for (const theme of THEME_IDS) {
      const voiced = text('game.cancelled', theme);
      expect(voiced, theme).toContain(
        VOICES[theme].notify.game.cancelled.replace('{game}', 'Прокляття Страда'),
      );
      expect(voiced, theme).toContain('пт, 27 листопада о 19:00');
      const deleted = text('game.cancelled', theme, { ...params, reason: 'account_deleted' });
      expect(deleted, theme).toContain('пт, 27 листопада о 19:00');
    }
  });

  it('старий бекенд (без поля) і невідома тема — спільний текст', () => {
    const common = renderNotification('game.started', params, null, {
      siteUrl: 'https://nri.example',
    }).text;
    expect(text('game.started')).toBe(common);
    expect(text('game.started', 'classic')).toBe(common);
    expect(text('game.started', DEFAULT_THEME)).not.toBe(common);
  });

  it('X-Card, санкції й виключення однакові в усіх голосах', () => {
    const safe = NOTIFICATION_TYPES.filter((k) => PROTECTED.test(`notify.${k}`));
    expect(safe).toContain('session.x_card');
    expect(safe).toContain('member.banned');
    for (const kind of safe) {
      for (const theme of THEME_IDS) expect(text(kind, theme), kind).toBe(text(kind));
    }
  });

  it('закриття голосування: кожна причина — голосом, з найзручнішим часом', () => {
    for (const theme of THEME_IDS) {
      for (const closeReason of ['all_voted', 'deadline'] as const) {
        const p = { ...params, closeReason };
        expect(text('poll.closed', theme, p)).toContain('пт, 27 листопада о 19:00');
        expect(text('poll.closed', theme, p)).not.toBe(text('poll.closed', undefined, p));
      }
      const none = { ...params, closeReason: 'all_voted' as const };
      delete none.startsAt;
      expect(text('poll.closed', theme, none)).toContain('жоден варіант не підійшов');
    }
  });
});
