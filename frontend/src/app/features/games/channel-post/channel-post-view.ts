import type { GameDto, PublicGameDto } from '@nri/shared';

/** Гра очима майстра: поля каналу старий сервер не віддає. */
export type ChannelPostGame = Pick<
  PublicGameDto,
  'status' | 'ageRating' | 'freeSlots' | 'closedByAdmin'
> &
  Partial<Pick<GameDto, 'showInChannel' | 'unlisted' | 'channelPost'>>;

export interface ChannelPostContext {
  /** Набір триває (статус і час ваншота). */
  accepting: boolean;
  /** Канал налаштовано; `null` — налаштування ще не завантажено. */
  channelEnabled: boolean | null;
  /** Посилання на канал із налаштувань. */
  channelUrl: string | null;
}

export interface ChannelPostView {
  /** Ключ тексту (`games.details.channelPost.state.*`). */
  key: string;
  /** Треба уваги майстра (`alert`), очікування (`soft`) чи звичайний стан. */
  tone: 'alert' | 'soft' | 'plain';
  url: string | null;
  /** Канал вимкнено в налаштуваннях: з дописом нічого не відбувається. */
  frozen: boolean;
  /** «Прибрати з каналу» — закрита гра, яку вже не відредагувати. */
  canRemove: boolean;
}

/** Прихована з пошуку гра в каналі не показується, хай і зі згодою. */
const consentOf = (g: ChannelPostGame) => g.showInChannel === true && g.unlisted !== true;

type Text = [key: string, tone: ChannelPostView['tone']];

/** Публічна назва каналу: тоді кожен наявний допис має посилання. */
const PUBLIC_CHANNEL = /^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{3,31}$/;

const isClosed = (g: ChannelPostGame) => g.status === 'finished' || g.status === 'cancelled';

/** Показ увімкнено, але допису ще немає: чому. */
function emptyText(g: ChannelPostGame, accepting: boolean): Text {
  if (isClosed(g)) return ['empty.closed', 'soft'];
  if (g.status === 'draft') return ['empty.draft', 'soft'];
  if (g.status === 'paused') return ['empty.paused', 'soft'];
  if (!accepting) return ['empty.notAccepting', 'soft'];
  return [g.freeSlots <= 0 ? 'empty.full' : 'empty.other', 'soft'];
}

function failedText(g: ChannelPostGame, ctx: ChannelPostContext): Text {
  const post = g.channelPost!;
  const consent = consentOf(g);
  if (post.reason === 'unknown') {
    if (!consent) return ['failed.unknownOff', 'alert'];
    return [isClosed(g) ? 'failed.unknownClosed' : 'failed.unknown', 'alert'];
  }
  if (post.reason !== 'error') return ['failed.other', 'alert'];
  // Допису вікової гри, яка вже не набирає, у каналі не лишають.
  const removes = !consent || g.closedByAdmin || (g.ageRating !== 'none' && !ctx.accepting);
  if (removes) return ['failed.remove', 'alert'];
  if (post.url) return ['failed.update', 'alert'];
  // Без посилання допису точно немає лише в каналі з публічною назвою; інакше він міг лишитися старим.
  const definite =
    ctx.channelEnabled === true && PUBLIC_CHANNEL.test(ctx.channelUrl ?? '') && !isClosed(g);
  return [definite ? 'failed.publish' : 'failed.publishOrUpdate', 'alert'];
}

function postText(g: ChannelPostGame, ctx: ChannelPostContext): Text {
  const { state, reason } = g.channelPost!;
  const texts = ((): string => {
    if (reason === 'text') return reason;
    if (reason !== 'links') return 'other';
    // Від вікової гри в допис іде лише назва.
    return g.ageRating === 'none' ? 'links' : 'linksTitle';
  })();
  switch (state) {
    case 'pending':
      return [reason === 'limit' ? 'pending.limit' : 'pending.other', 'soft'];
    case 'posted':
      // Показ щойно вимкнено: прибирання ще не почалось.
      return consentOf(g) ? ['posted', 'plain'] : ['removing.other', 'soft'];
    case 'removing':
      return [`removing.${texts}`, 'soft'];
    case 'blocked':
      return [`blocked.${texts}`, 'alert'];
    case 'failed':
      return failedText(g, ctx);
    default:
      // Стан новішого сервера.
      return ['other', 'plain'];
  }
}

/** Що показати майстру про допис гри в Telegram-каналі; `null` — нічого. */
export function channelPostView(
  g: ChannelPostGame,
  ctx: ChannelPostContext,
): ChannelPostView | null {
  const post = g.channelPost ?? null;
  const consent = consentOf(g);
  if (!post && (!consent || ctx.channelEnabled !== true)) return null;
  const [key, tone] = post ? postText(g, ctx) : emptyText(g, ctx.accepting);
  const unknown = post?.reason === 'unknown';
  const moving =
    post !== null && !unknown && ['pending', 'posted', 'removing', 'failed'].includes(post.state);
  return {
    key: `games.details.channelPost.state.${key}`,
    tone,
    url: post?.url ?? null,
    frozen: moving && ctx.channelEnabled === false,
    // Невідомим дописом бот не керує; той, що прибирається, і так зникне.
    canRemove: moving && isClosed(g) && consent && post.state !== 'removing',
  };
}
