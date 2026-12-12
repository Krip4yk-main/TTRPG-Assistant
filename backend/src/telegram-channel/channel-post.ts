import { createHash } from 'node:crypto';
import { checkPublicText } from '@nri/shared/text-guard';
import {
  type ChannelLinkedText,
  DEFAULT_TIMEZONE,
  type GameDto,
  type GameKind,
  type GameViewDto,
  isOpenByDate,
  isRestrictedGame,
  normalizeTimezone,
  type PublicGameDto,
} from '@nri/shared';
import { hasContacts } from './contacts.js';

/** Гра очима гостя (`toGameView` без глядача) і те, чого гість не бачить, але що забороняє показ. */
export interface ChannelGame {
  /** `null` — гість гри не бачить. */
  view: GameViewDto | null;
  /** Стан набору: у вікової гри гість його не бачить, у текст він не йде. */
  full: GameDto;
  /** Згода майстра. */
  consent: boolean;
  /** Майстра видалено, заблоковано чи санкція не дозволяє такої гри. */
  gmBlocked: boolean;
  /** «Мертва» гра. */
  dead: boolean;
  /** Чинна тривога за текст, який правила забороняють. */
  textBlocked: boolean;
}

export interface ChannelPost {
  /** Текст із видимою адресою (її розуміє й старий бот). */
  text: string;
  /** Текст із гіперпосиланням; лише для https (інших адрес, зокрема localhost, Telegram не приймає). */
  linked?: ChannelLinkedText;
  /** Хеш допису. */
  hash: string;
  /** Хеш тексту без кількості місць: різниця лише в ній — не привід редагувати одразу. */
  baseHash: string;
  /** Набір триває й місця є: можна опублікувати новий допис (інакше лише змінити наявний). */
  open: boolean;
  /**
   * Гра для картки-картинки допису (набір триває, не вікова, підпис уміщається); немає — допис
   * без нової картинки (текстом або лише підпис).
   */
  card?: PublicGameDto;
  /** Без картки: напис для нейтральної картинки допису («Набір закрито», вікова гра тощо). */
  stamp?: string;
}

/** Найдовший підпис до картинки в Telegram. */
const CAPTION_MAX = 1024;
/** Запас на рядок «Вільних місць: N з M» понад «Місць: M». */
const SEATS_ROOM = 24;

/** Чим замінюється допис, який не вдалося видалити. */
export const CHANNEL_REMOVED_TEXT = 'Оголошення прибрано';

const WEEKDAYS = ['понеділок', 'вівторок', 'середа', 'четвер', 'п’ятниця', 'субота', 'неділя'];
const RECURRENCE: Record<Exclude<PublicGameDto['recurrence'], 'none'>, string> = {
  weekly: 'щотижня',
  biweekly: 'раз на два тижні',
  monthly: 'щомісяця',
};

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

/** Один рядок без керівних і невидимих символів (зокрема зміни напрямку тексту). */
const line = (s: string): string =>
  s
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

type TextFields = Pick<PublicGameDto, 'title' | 'systemOther' | 'format' | 'city' | 'ageRating'>;

/**
 * Що в текстах майстра, які йдуть у допис, не дає його показати: `links` — посилання чи контакти;
 * `text` — система чи місто заборонені правилами (назву перевіряє збереження гри й тривоги).
 * Від вікової гри в допис іде лише назва.
 */
export function channelTextProblem(g: TextFields): 'links' | 'text' | null {
  if (g.ageRating !== 'none') return hasContacts(g.title) ? 'links' : null;
  const own = [g.systemOther, g.format === 'offline' ? g.city : null].filter((s) => s !== null);
  if ([g.title, ...own].some(hasContacts)) return 'links';
  return own.some((s) => checkPublicText(s).verdict === 'block') ? 'text' : null;
}

/** Пояс гри, зрозумілий `Intl`; невідомий — типовий (у тексті називаємо той, яким рахували). */
function zoneOf(tz: string): string {
  try {
    new Intl.DateTimeFormat('uk-UA', { timeZone: tz });
    return normalizeTimezone(tz);
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

function dateIn(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('uk-UA', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(d);
}

function timeIn(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('uk-UA', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
}

/** «о 19:00 (Europe/Kyiv)» або «початок між 19:00 і 21:00 (…)». */
function timePart(start: Date, windowMinutes: number | null, zone: string): string {
  const from = timeIn(start, zone);
  if (!windowMinutes) return `о ${from} (${zone})`;
  const end = new Date(start.getTime() + windowMinutes * 60_000);
  const next = dateIn(end, zone) === dateIn(start, zone) ? '' : ' наступного дня';
  return `початок між ${from} і ${timeIn(end, zone)}${next} (${zone})`;
}

/** Регулярна гра — правило розкладу; інша — найближча сесія (немає — рядка немає). */
export function whenLine(g: PublicGameDto): string | null {
  const zone = zoneOf(g.timezone);
  if (g.recurrence !== 'none') {
    if (g.startsAt === null) return null;
    const days = g.weekdays.map((d) => WEEKDAYS[d]).join(', ');
    const time = timePart(new Date(g.startsAt), g.startWindowMinutes, zone);
    return `${SERIES_LABEL[g.kind] ?? 'Кампанія'}: ${RECURRENCE[g.recurrence]}${days ? `, ${days}` : ''}, ${time}`;
  }
  if (g.nextSessionAt === null) return null;
  const at = new Date(g.nextSessionAt);
  const label = SERIES_LABEL[g.kind] ?? 'Коли';
  return `${label}: ${dateIn(at, zone)}, ${timePart(at, g.nextSessionWindowMinutes, zone)}`;
}

/** Підпис розкладу в пості: ваншот — «Коли», кампанія й модуль — своєю назвою. */
const SERIES_LABEL: Partial<Record<GameKind, string>> = { campaign: 'Кампанія', module: 'Модуль' };

/** Перший рядок гри, до якої вже не набирають. */
function closedLine(g: PublicGameDto, accepting: boolean): string | null {
  if (g.status === 'cancelled') return 'Гру скасовано';
  if (g.status === 'paused') return 'Гра на паузі';
  return accepting ? null : 'Набір закрито';
}

/** Мітка джерела: аналітика сайту бачить переходи з каналу; сайт параметр ігнорує. */
const gameUrl = (baseUrl: string, id: number): string =>
  `${baseUrl.replace(/\/+$/, '')}/games/${id}?utm_source=tg`;

const KIND_TAG: Record<GameKind, string> = {
  oneshot: '#ваншот',
  module: '#модуль',
  campaign: '#кампанія',
};

/**
 * Хештег із назви міста чи системи: малі літери, апострофи й «&» прибрано, решта розділювачів —
 * «_» («D&D 5e» → `#dd_5e`, «Кам'янець-Подільський» → `#камянець_подільський`). Без жодної літери
 * Telegram хештег не розпізнає — тоді `null`.
 */
export function hashtag(s: string): string | null {
  const t = line(s)
    .toLowerCase()
    .replace(/['’ʼ&]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32)
    .replace(/_+$/, '');
  return /\p{L}/u.test(t) ? `#${t}` : null;
}

/**
 * Хештеги допису — готові фільтри каналу (натиск на хештег показує всі такі дописи): формат і
 * місто, система з каталогу (власну назву майстра не беремо), вид гри, «новачкам», «безкоштовно».
 */
function hashtags(g: PublicGameDto): string {
  const tags = [
    g.format === 'online' ? '#онлайн' : '#наживо',
    g.format === 'offline' && g.city ? hashtag(g.city) : null,
    g.system ? hashtag(g.system.name) : null,
    KIND_TAG[g.kind],
    g.experience === 'beginner' ? '#новачкам' : null,
    g.priceUah ? null : '#безкоштовно',
  ].filter((s): s is string => s !== null);
  return [...new Set(tags)].join(' ');
}

/** Рядки допису й посилання на гру: видиме (`text`) і під написом `label` (`linked`). */
function withLink(
  lines: string[],
  plainEnd: string[],
  label: string,
  url: string,
): Pick<ChannelPost, 'text' | 'linked' | 'hash'> {
  const text = [...lines, ...plainEnd, '', url].join('\n');
  if (!url.startsWith('https://')) return { text, hash: sha(text) };
  const before = `${[...lines, ''].join('\n')}\n`;
  const linked = { text: before + label, offset: before.length, length: label.length, url };
  return { text, linked, hash: sha(JSON.stringify(linked)) };
}

/**
 * Допис вікової гри (16+, 18+, 21+): назва, позначка й посилання, деталі — на сайті за віковою
 * перевіркою. Стану гри гість не бачить, тож замість «Набір закрито» допису немає.
 */
function restrictedPost(g: GameDto, accepting: boolean, baseUrl: string): ChannelPost | null {
  if (!accepting) return null;
  const label = 'Деталі — на сайті, після входу';
  const post = withLink([line(g.title), g.ageRating], [label], label, gameUrl(baseUrl, g.id));
  return { ...post, baseHash: post.hash, open: g.freeSlots > 0, stamp: label };
}

/**
 * Допис гри для каналу або `null` — у каналі її не має бути. Лише те, що бачить гість на сторінці
 * гри; майстра не називаємо (канал зберігає історію). Простий текст, без розмітки.
 */
export function channelPost(c: ChannelGame, baseUrl: string, now: Date): ChannelPost | null {
  const { view: g, full } = c;
  if (!g || !c.consent || c.gmBlocked || c.dead || c.textBlocked) return null;
  if (full.closedByAdmin || g.gm.blocked || channelTextProblem(full) !== null) return null;

  const recruits = full.status === 'recruiting' || (full.status === 'started' && full.showWhenFull);
  const accepting = recruits && isOpenByDate(full, now);
  // Вікова гра — лише короткий допис, навіть якби гостю показали повний вид.
  if (isRestrictedGame(g) || g.ageRating !== 'none')
    return restrictedPost(full, accepting, baseUrl);

  const system = g.system?.name ?? g.systemOther;
  const body = (seats: string | null) => {
    const lines = [
      closedLine(g, accepting),
      line(g.title),
      system ? `Система: ${line(system)}` : null,
      g.format === 'online' ? 'Онлайн' : `Наживо${g.city ? `, ${line(g.city)}` : ''}`,
      whenLine(g),
      g.experience === 'beginner' ? 'Підходить новачкам' : null,
      seats,
      g.priceUah ? `Ціна: ${g.priceUah} грн за сесію` : 'Безкоштовно',
      '',
      hashtags(g),
    ].filter((s) => s !== null);
    return withLink(lines, [], 'Деталі — на сайті', gameUrl(baseUrl, g.id));
  };
  const seats = g.freeSlots > 0 ? `Вільних місць: ${g.freeSlots} з ${g.maxPlayers}` : 'Місць немає';
  const post = body(accepting ? seats : null);
  const base = body(accepting ? `Місць: ${g.maxPlayers}` : null);
  // Картка чи ні — за підписом без поточних місць (із запасом на них): зміна лише місць не
  // перемикає вигляд допису й не обходить рідшої правки.
  const caption = base.linked?.text ?? base.text;
  const card =
    accepting && caption.length + SEATS_ROOM <= CAPTION_MAX ? (g as PublicGameDto) : undefined;
  // Картка й обкладинка (її тло) — частина допису: зміна обкладинки теж оновлює картинку.
  const withCard = (hash: string) => (card ? sha(`${hash}|card|${card.coverUrl ?? ''}`) : hash);
  return {
    ...post,
    hash: withCard(post.hash),
    baseHash: withCard(base.hash),
    open: accepting && g.freeSlots > 0,
    ...(card ? { card } : { stamp: closedLine(g, accepting) ?? 'Деталі — на сайті' }),
  };
}
