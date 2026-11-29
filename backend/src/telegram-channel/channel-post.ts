import { createHash } from 'node:crypto';
import { checkPublicText } from '@nri/shared/text-guard';
import {
  DEFAULT_TIMEZONE,
  isOpenByDate,
  isRestrictedGame,
  normalizeTimezone,
  type GameViewDto,
  type PublicGameDto,
} from '@nri/shared';
import { hasContacts } from './contacts.js';

/** Гра очима гостя (`toGameView` без глядача) і те, чого гість не бачить, але що забороняє показ. */
export interface ChannelGame {
  /** `null` — гість гри не бачить. */
  view: GameViewDto | null;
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
  text: string;
  /** Хеш тексту. */
  hash: string;
  /** Хеш тексту без кількості місць: різниця лише в ній — не привід редагувати одразу. */
  baseHash: string;
  /** Набір триває й місця є: можна опублікувати новий допис (інакше лише змінити наявний). */
  open: boolean;
}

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

type TextFields = Pick<PublicGameDto, 'title' | 'systemOther' | 'format' | 'city'>;

/**
 * Що в текстах майстра, які йдуть у допис, не дає його показати: `links` — посилання чи контакти;
 * `text` — система чи місто заборонені правилами (назву перевіряє збереження гри й тривоги).
 */
export function channelTextProblem(g: TextFields): 'links' | 'text' | null {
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
function whenLine(g: PublicGameDto): string | null {
  const zone = zoneOf(g.timezone);
  if (g.recurrence !== 'none') {
    if (g.startsAt === null) return null;
    const days = g.weekdays.map((d) => WEEKDAYS[d]).join(', ');
    const time = timePart(new Date(g.startsAt), g.startWindowMinutes, zone);
    return `Кампанія: ${RECURRENCE[g.recurrence]}${days ? `, ${days}` : ''}, ${time}`;
  }
  if (g.nextSessionAt === null) return null;
  const at = new Date(g.nextSessionAt);
  const label = g.kind === 'campaign' ? 'Кампанія' : 'Коли';
  return `${label}: ${dateIn(at, zone)}, ${timePart(at, g.nextSessionWindowMinutes, zone)}`;
}

/** Перший рядок гри, до якої вже не набирають. */
function closedLine(g: PublicGameDto, accepting: boolean): string | null {
  if (g.status === 'cancelled') return 'Гру скасовано';
  if (g.status === 'paused') return 'Гра на паузі';
  return accepting ? null : 'Набір закрито';
}

/**
 * Допис гри для каналу або `null` — у каналі її не має бути. Лише те, що бачить гість на сторінці
 * гри; майстра не називаємо (канал зберігає історію). Простий текст, без розмітки.
 */
export function channelPost(c: ChannelGame, baseUrl: string, now: Date): ChannelPost | null {
  const { view: g } = c;
  if (!g || isRestrictedGame(g) || g.ageRating !== 'none') return null;
  if (!c.consent || c.gmBlocked || c.dead || c.textBlocked) return null;
  if (g.closedByAdmin || g.gm.blocked || channelTextProblem(g) !== null) return null;

  const recruits = g.status === 'recruiting' || (g.status === 'started' && g.showWhenFull);
  const accepting = recruits && isOpenByDate(g, now);
  const system = g.system?.name ?? g.systemOther;
  const body = (seats: string | null): string =>
    [
      closedLine(g, accepting),
      line(g.title),
      system ? `Система: ${line(system)}` : null,
      g.format === 'online' ? 'Онлайн' : `Наживо${g.city ? `, ${line(g.city)}` : ''}`,
      whenLine(g),
      seats,
      g.priceUah ? `Ціна: ${g.priceUah} грн за сесію` : 'Безкоштовно',
      '',
      `${baseUrl.replace(/\/+$/, '')}/games/${g.id}`,
    ]
      .filter((s) => s !== null)
      .join('\n');
  const seats = g.freeSlots > 0 ? `Вільних місць: ${g.freeSlots} з ${g.maxPlayers}` : 'Місць немає';
  const text = body(accepting ? seats : null);
  return {
    text,
    hash: sha(text),
    baseHash: sha(body(accepting ? `Місць: ${g.maxPlayers}` : null)),
    open: accepting && g.freeSlots > 0,
  };
}
