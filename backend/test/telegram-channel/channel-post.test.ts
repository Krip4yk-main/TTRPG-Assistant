import { describe, expect, it } from 'vitest';
import type { GameDto, PublicGameDto } from '@nri/shared';
import {
  channelPost,
  channelTextProblem,
  hashtag,
  type ChannelGame,
} from '../../src/telegram-channel/channel-post.js';
import { channelPostUrl, channelUrl } from '../../src/telegram-channel/channel-url.js';
import { loadEnv } from '../../src/config/env.js';
import { TEST_NOW } from '../test-now.js';

const now = new Date(TEST_NOW);

/** Повний вид: приватні поля теж є — у тексті їх бути не може. */
const view = (patch: Partial<PublicGameDto> = {}) =>
  ({
    id: 7,
    title: 'Прокляття Страда',
    description: 'ТАЄМНИЙ ОПИС',
    system: { id: 1, name: 'D&D 5e' },
    systemOther: null,
    genreId: 1,
    gm: { publicId: 'gm-public', nickname: 'ГеройМайстер', avatarUrl: null },
    format: 'offline',
    city: 'Львів',
    address: 'вул. Таємна, 1',
    channelLinks: [{ label: 'Discord', url: 'https://discord.gg/secret' }],
    pauseReason: 'illness',
    pauseNote: 'ТАЄМНА ПРИЧИНА',
    platform: null,
    kind: 'oneshot',
    startsAt: '2026-12-01T17:00:00.000Z',
    durationMinutes: 240,
    startWindowMinutes: null,
    recurrence: 'none',
    weekdays: [],
    minPlayers: 2,
    maxPlayers: 5,
    priceUah: 200,
    ageRating: 'none',
    timezone: 'Europe/Kyiv',
    status: 'recruiting',
    showWhenFull: false,
    nextSessionAt: '2026-12-01T17:00:00.000Z',
    nextSessionWindowMinutes: null,
    freeSlots: 2,
    closedByAdmin: false,
    ...patch,
  }) as unknown as PublicGameDto;

const game = (patch: Partial<PublicGameDto> = {}, c: Partial<ChannelGame> = {}): ChannelGame => ({
  view: view(patch),
  full: view(patch) as GameDto,
  consent: true,
  gmBlocked: false,
  dead: false,
  textBlocked: false,
  ...c,
});
const post = (g: ChannelGame, at = now) => channelPost(g, 'https://nri.example/', at);
const lines = (patch: Partial<PublicGameDto> = {}) => post(game(patch))!.text.split('\n');

describe('channelPost — текст', () => {
  it('лише поля, які бачить гість; посилання — публічна адреса', () => {
    expect(lines()).toEqual([
      'Прокляття Страда',
      'Система: D&D 5e',
      'Наживо, Львів',
      'Коли: вт, 1 грудня 2026 р., о 19:00 (Europe/Kyiv)',
      'Вільних місць: 2 з 5',
      'Ціна: 200 грн за сесію',
      '',
      '#наживо #львів #dd_5e #ваншот',
      '',
      'https://nri.example/games/7?utm_source=tg',
    ]);
    const { text } = post(game())!;
    for (const secret of ['Таємна', 'ТАЄМН', 'discord', 'ГеройМайстер', 'gm-public', 'illness']) {
      expect(text).not.toContain(secret);
    }
  });

  it('час — у поясі гри, названому в тексті; вікно початку — через північ', () => {
    expect(lines({ timezone: 'America/New_York' })[3]).toBe(
      'Коли: вт, 1 грудня 2026 р., о 12:00 (America/New_York)',
    );
    expect(lines({ timezone: 'Nope/Zone' })[3]).toContain('19:00 (Europe/Kyiv)');
    expect(lines({ nextSessionWindowMinutes: 120 })[3]).toContain(
      'початок між 19:00 і 21:00 (Europe/Kyiv)',
    );
    expect(lines({ nextSessionWindowMinutes: 360 })[3]).toContain('і 01:00 наступного дня');
  });

  it('кампанія — за правилом, тож сесії тексту не міняють', () => {
    const campaign: Partial<PublicGameDto> = {
      kind: 'campaign',
      recurrence: 'weekly',
      weekdays: [0, 4],
      startsAt: '2026-06-01T16:00:00.000Z',
    };
    expect(lines(campaign)[3]).toBe(
      'Кампанія: щотижня, понеділок, п’ятниця, о 19:00 (Europe/Kyiv)',
    );
    const a = post(game({ ...campaign, nextSessionAt: '2026-12-07T16:00:00.000Z' }))!;
    const b = post(game({ ...campaign, nextSessionAt: '2026-12-14T16:00:00.000Z' }))!;
    expect(a.hash).toBe(b.hash);
  });

  it('модуль підписаний своєю назвою — і за правилом, і разовою сесією', () => {
    const module: Partial<PublicGameDto> = {
      kind: 'module',
      recurrence: 'weekly',
      weekdays: [0],
      startsAt: '2026-06-01T16:00:00.000Z',
    };
    expect(lines(module)[3]).toBe('Модуль: щотижня, понеділок, о 19:00 (Europe/Kyiv)');
    const at = '2026-12-07T16:00:00.000Z';
    const once = {
      ...module,
      recurrence: 'none' as const,
      weekdays: [],
      startsAt: at,
      nextSessionAt: at,
    };
    expect(lines(once)[3]).toMatch(/^Модуль: /);
  });

  it('безкоштовна онлайн-гра з власною системою', () => {
    expect(
      lines({ priceUah: null, format: 'online', city: null, system: null, systemOther: 'Своя' }),
    ).toEqual(expect.arrayContaining(['Система: Своя', 'Онлайн', 'Безкоштовно']));
  });

  it('для новачків — окремий рядок і хештег; безкоштовна онлайн-гра — свої хештеги', () => {
    const l = lines({ experience: 'beginner' });
    expect(l).toContain('Підходить новачкам');
    expect(l).toContain('#наживо #львів #dd_5e #ваншот #новачкам');
    expect(lines({ experience: 'experienced' })).not.toContain('Підходить новачкам');
    const online = lines({ format: 'online', city: null, priceUah: null, kind: 'campaign' });
    expect(online).toContain('#онлайн #dd_5e #кампанія #безкоштовно');
  });

  it('хештег системи — лише з каталогу; місто з апострофом і дефісом', () => {
    const own = lines({ system: null, systemOther: 'Своя система' }).join('\n');
    expect(own).not.toMatch(/#своя/);
    expect(lines({ city: 'Кам’янець-Подільський' })).toContain(
      '#наживо #камянець_подільський #dd_5e #ваншот',
    );
  });

  it('хештег: без літер — немає; довгий обрізано без «_» у кінці', () => {
    expect(hashtag('2024')).toBeNull();
    expect(hashtag('Pathfinder 2e')).toBe('#pathfinder_2e');
    expect(hashtag('a'.repeat(31) + ' bcd')).toBe('#' + 'a'.repeat(31));
  });

  it('назва — один рядок, без знаків, що перевертають текст', () => {
    const rlo = String.fromCodePoint(0x202e);
    const zwsp = String.fromCodePoint(0x200b);
    expect(lines({ title: `На${zwsp}зва\nГру скасовано ${rlo}txet` })[0]).toBe(
      'Назва Гру скасовано txet',
    );
  });

  it.each([
    [{ status: 'started' }, 'Набір закрито'],
    [{ status: 'finished' }, 'Набір закрито'],
    [{ status: 'paused', nextSessionAt: null }, 'Гра на паузі'],
    [{ status: 'cancelled', nextSessionAt: null }, 'Гру скасовано'],
    [{ startsAt: '2026-11-23T09:00:00.000Z' }, 'Набір закрито'],
  ] as const)('%o → «%s» першим рядком, без місць', (patch, first) => {
    const l = lines(patch);
    expect(l[0]).toBe(first);
    expect(l.join('\n')).not.toMatch(/місць/i);
    expect(post(game(patch))!.open).toBe(false);
  });

  it('донабір (почалась, показувати) — звичайний допис', () => {
    const p = post(game({ status: 'started', showWhenFull: true }))!;
    expect(p.text).toContain('Вільних місць: 2 з 5');
    expect(p.open).toBe(true);
  });

  it('місць немає — так і пише; різниця місць міняє лише hash', () => {
    const some = post(game())!;
    const full = post(game({ freeSlots: 0 }))!;
    expect(full.text).toContain('Місць немає');
    expect([some.open, full.open]).toEqual([true, false]);
    expect(full.hash).not.toBe(some.hash);
    expect(full.baseHash).toBe(some.baseHash);
    expect(post(game({ maxPlayers: 6 }))!.baseHash).not.toBe(some.baseHash);
  });
});

describe('channelPost — гіперпосилання', () => {
  const url = 'https://nri.example/games/7?utm_source=tg';
  const anchor = (p: ReturnType<typeof post>) => {
    const { text, offset, length } = p!.linked!;
    return text.slice(offset, offset + length);
  };

  it('замість адреси — напис у кінці; назва з емодзі позиції не зсуває', () => {
    const p = post(game({ title: 'Гра 🎲 «Ніч»' }));
    expect(p!.linked!.url).toBe(url);
    expect(anchor(p)).toBe('Деталі — на сайті');
    expect(p!.linked!.text.startsWith('Гра 🎲 «Ніч»\n')).toBe(true);
    expect(p!.linked!.text.endsWith('\n\nДеталі — на сайті')).toBe(true);
    expect(p!.linked!.text).not.toContain('https://');
    expect(p!.text).toContain(url);
  });

  it('вікова гра — теж, і більше нічого', () => {
    const p = post(game({ ageRating: '18+' }));
    expect(anchor(p)).toBe('Деталі — на сайті, після входу');
    expect(p!.linked).toMatchObject({
      text: 'Прокляття Страда\n18+\n\nДеталі — на сайті, після входу',
      url,
    });
  });

  it('не https (локально) — лише видима адреса; зміна адреси сайту — інший допис', () => {
    const local = channelPost(game(), 'http://localhost:4200', now)!;
    expect(local.linked).toBeUndefined();
    expect(local.text).toContain('http://localhost:4200/games/7?utm_source=tg');
    const other = channelPost(game(), 'https://other.example', now)!;
    expect(other.linked!.text).toBe(post(game())!.linked!.text);
    expect(other.hash).not.toBe(post(game())!.hash);
    expect(other.baseHash).not.toBe(post(game())!.baseHash);
  });
});

describe('channelPost — вікова гра', () => {
  /** Як у кого з гостей: обмежений вид. */
  const aged = (patch: Partial<PublicGameDto> = {}, c: Partial<ChannelGame> = {}) => {
    const g = view({ ageRating: '16+', ...patch });
    const restricted = {
      id: g.id,
      title: g.title,
      gm: g.gm,
      ageRating: g.ageRating,
      restricted: true as const,
    };
    return game({ ageRating: '16+', ...patch }, { view: restricted, ...c });
  };

  it.each(['16+', '18+', '21+'] as const)('%s — лише назва, позначка й посилання', (ageRating) => {
    const text = [
      'Прокляття Страда',
      ageRating,
      'Деталі — на сайті, після входу',
      '',
      'https://nri.example/games/7?utm_source=tg',
    ].join('\n');
    expect(post(aged({ ageRating }))).toMatchObject({ text, open: true });
    // Навіть якби гостю показали повний вид.
    expect(post(game({ ageRating }))!.text).toBe(text);
  });

  it('деталі тексту не міняють, тож і редагувати нема чого; позначка й назва — міняють', () => {
    const base = post(aged())!;
    expect(base.baseHash).toBe(base.hash);
    for (const patch of [
      { freeSlots: 1, maxPlayers: 9 },
      { priceUah: 500, city: 'Одеса', systemOther: 'Інша', system: null },
      { nextSessionAt: '2026-12-05T17:00:00.000Z' },
    ]) {
      expect(post(aged(patch))!.hash).toBe(base.hash);
    }
    expect(post(aged({ ageRating: '18+' }))!.baseHash).not.toBe(base.baseHash);
    expect(post(aged({ title: 'Інша' }))!.baseHash).not.toBe(base.baseHash);
  });

  it('місць немає — допис лишається, нового немає', () => {
    expect(post(aged({ freeSlots: 0 }))).toMatchObject({ open: false });
  });

  it.each([
    { status: 'paused' },
    { status: 'cancelled' },
    { status: 'finished' },
    { status: 'started' },
    { closedByAdmin: true },
    { startsAt: '2026-01-01T17:00:00.000Z', nextSessionAt: null },
  ] as Partial<PublicGameDto>[])('не набирає — допису немає: %o', (patch) => {
    expect(post(aged(patch))).toBeNull();
  });

  it('донабір — є', () => {
    expect(post(aged({ status: 'started', showWhenFull: true }))).not.toBeNull();
  });

  it('посилання в назві — ні; система й місто в допис не йдуть, тож не заважають', () => {
    expect(post(aged({ title: 'Грай на evil.com' }))).toBeNull();
    const own = { systemOther: 'пиши @evil', system: null, city: 'Львів #казино' };
    expect(channelTextProblem(view({ ageRating: '16+', ...own }))).toBeNull();
    expect(post(aged(own))!.text).not.toMatch(/evil|казино/);
  });

  it.each([
    { view: null },
    { consent: false },
    { gmBlocked: true },
    { dead: true },
    { textBlocked: true },
  ])('заборони — ті самі: %o', (c) => {
    expect(post(aged({}, c))).toBeNull();
  });

  it('майстра позначено заблокованим', () => {
    expect(post(aged({ gm: { ...view().gm, blocked: true } }))).toBeNull();
  });
});

describe('channelPost — чого в каналі немає', () => {
  it.each([
    ['гість не бачить', { view: null }],
    ['немає згоди', { consent: false }],
    ['майстра заблоковано чи видалено', { gmBlocked: true }],
    ['«мертва»', { dead: true }],
    ['тривога block', { textBlocked: true }],
  ] as const)('%s', (_name, c) => {
    expect(post(game({}, c))).toBeNull();
  });

  it.each([
    { title: 'Грай на evil.com' },
    { system: null, systemOther: 'пиши @evil' },
    { city: 'Львів #казино' },
  ])('посилання чи контакти: %o', (patch) => {
    expect(post(game(patch))).toBeNull();
    expect(channelTextProblem(view(patch))).toBe('links');
  });

  it('місто онлайн-гри в допис не йде, тож і не заважає', () => {
    expect(post(game({ format: 'online', city: 'evil.com' }))).not.toBeNull();
  });

  it('система чи місто, заборонені правилами', () => {
    const systemOther = 'Набираем игроков, будем играть каждую неделю, будет весело';
    expect(post(game({ system: null, systemOther }))).toBeNull();
    expect(channelTextProblem(view({ systemOther }))).toBe('text');
  });

  it('закрита адміністрацією; майстра позначено заблокованим', () => {
    expect(post(game({ closedByAdmin: true, status: 'cancelled' }))).toBeNull();
    expect(post(game({ gm: { ...view().gm, blocked: true } }))).toBeNull();
  });
});

describe('налаштування каналу', () => {
  const env = (id?: string, url?: string) => ({
    TELEGRAM_GAMES_CHANNEL_ID: id,
    TELEGRAM_GAMES_CHANNEL_URL: url,
  });

  it('посилання на канал і допис', () => {
    expect(channelUrl(env(undefined, 'https://t.me/nri_games'))).toBeNull();
    expect(channelUrl(env('@nri_games'))).toBe('https://t.me/nri_games');
    expect(channelUrl(env('-1001234567890'))).toBeNull();
    const named = env('-1001234567890', 'https://t.me/nri_games');
    expect(channelPostUrl(named, '-1001234567890', 5)).toBe('https://t.me/nri_games/5');
    expect(channelPostUrl(named, '-1009999999999', 5)).toBeNull();
    expect(channelPostUrl(env('-1001234567890', 'https://t.me/+abc'), '-1001234567890', 5)).toBe(
      null,
    );
    expect(channelPostUrl(env('@other_chan'), '@nri_games', 5)).toBe('https://t.me/nri_games/5');
  });

  it('формат перевіряється при старті; порожнє — вимкнено', () => {
    const base = {
      DATABASE_URL: 'mysql://x',
      REDIS_URL: 'redis://x',
      IDENTITY_PEPPER: 'p'.repeat(32),
      INTERNAL_API_KEY: 'k'.repeat(32),
    };
    const load = (extra: Record<string, string>) => loadEnv({ ...base, ...extra });
    expect(load({ TELEGRAM_GAMES_CHANNEL_ID: '' }).TELEGRAM_GAMES_CHANNEL_ID).toBeUndefined();
    for (const id of ['-1001234567890', '@nri_games']) {
      expect(load({ TELEGRAM_GAMES_CHANNEL_ID: id }).TELEGRAM_GAMES_CHANNEL_ID).toBe(id);
    }
    for (const id of ['1234', 'nri_games', '-12345', '@a b', 'https://t.me/nri_games']) {
      expect(() => load({ TELEGRAM_GAMES_CHANNEL_ID: id })).toThrow(/TELEGRAM_GAMES_CHANNEL_ID/);
    }
    for (const url of ['http://t.me/nri_games', 'https://evil.example/x', 'javascript:alert(1)']) {
      expect(() => load({ TELEGRAM_GAMES_CHANNEL_URL: url })).toThrow(/TELEGRAM_GAMES_CHANNEL_URL/);
    }
  });
});
