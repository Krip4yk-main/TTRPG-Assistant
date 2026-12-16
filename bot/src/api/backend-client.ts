import type {
  ChannelDigestFailedInput,
  ChannelDigestItem,
  InlineGameDto,
  ChannelFailedInput,
  ChannelPostItem,
  ChannelSentInput,
  TelegramActionInput,
  TelegramActionResult,
  TelegramOutboxFailedInput,
  TelegramOutboxItem,
} from '@nri/shared';

/** Чи прив'язано Telegram (`theme` — дизайн акаунта; немає — спільний голос). */
export type WhoisResult =
  { linked: true; nickname: string | null; theme?: string } | { linked: false };

export type LinkResult =
  /** `theme` — дизайн акаунта (немає — старий бекенд, спільний голос). */
  | { ok: true; nickname: string; theme?: string }
  | { ok: false; reason: 'taken' | 'expired' | 'banned' | 'already' | 'error' };

/**
 * Результат дії з кнопки: успіх або код помилки бекенда (`NOT_LINKED` — Telegram не
 * прив'язано; `ERROR` — мережа/невідома відповідь).
 */
export type ActionOutcome =
  | {
      ok: true;
      result: TelegramActionResult['result'];
      /** Після затвердження: активних гравців більше за максимум гри. */
      overMax?: { count: number; max: number };
      /** Дизайн того, хто натиснув (немає — спільний голос). */
      theme?: string;
    }
  | { ok: false; code: string };

/** Щотижневий допис каналу: добірка ігор (картинка) чи афіша партнерів (текст, План 88). */
export type DigestKind = 'digest' | 'poster';

export type BackendClient = {
  /** Дія з кнопки сповіщення від імені власника Telegram-акаунта. Не кидає. */
  telegramAction(input: TelegramActionInput): Promise<ActionOutcome>;
  linkTelegram(
    token: string,
    telegramId: number | string,
    displayName: string,
  ): Promise<LinkResult>;
  /** Чи прив'язано цей Telegram до акаунта; `null` — не вдалося дізнатися (мережа, старий бекенд). Не кидає. */
  whois(telegramId: number | string): Promise<WhoisResult | null>;
  /** Забирає пачку Telegram-повідомлень (лок на 2 хв). Кидає при збої. */
  claimOutbox(limit: number): Promise<TelegramOutboxItem[]>;
  /** Позначає повідомлення надісланим. Кидає при збої. */
  markSent(id: number): Promise<void>;
  /** Повідомляє про невдачу (тимчасову чи остаточну). Кидає при збої. */
  markFailed(id: number, input: TelegramOutboxFailedInput): Promise<void>;
  /** Забирає завдання Telegram-каналу (лок на 4 хв). Кидає при збої; старий бекенд — 404. */
  claimChannel(limit: number): Promise<ChannelPostItem[]>;
  /** Дію з дописом виконано. Кидає при збої. */
  channelSent(gameId: number, input: ChannelSentInput): Promise<void>;
  /** Дія з дописом не вдалася. Кидає при збої. */
  channelFailed(gameId: number, input: ChannelFailedInput): Promise<void>;
  /** Добірка тижня для каналу (лок на 4 хв); немає — `null`. Кидає при збої; старий бекенд — 404. */
  claimChannelDigest(kind?: DigestKind): Promise<ChannelDigestItem | null>;
  /** Добірку опубліковано. Кидає при збої. */
  channelDigestSent(week: string, messageId: number, kind?: DigestKind): Promise<void>;
  /** Добірку не вдалося опублікувати. Кидає при збої. */
  channelDigestFailed(
    week: string,
    input: ChannelDigestFailedInput,
    kind?: DigestKind,
  ): Promise<void>;
  /** Сигнал життя бота для стану сервісів (План 25). Кидає при збої. */
  heartbeat(): Promise<void>;
  /**
   * Оголошення відкритих ігор (inline-режим чи /games — мітка джерела в посиланнях); короткий
   * таймаут; збій чи старий бекенд — `[]`. Не кидає.
   */
  inlineGames(q: string, source?: 'tg_inline' | 'tg_games'): Promise<InlineGameDto[]>;
};

/** Помилка виклику внутрішнього API (лише статус — без URL і тіла). */
export class BackendError extends Error {
  constructor(readonly status: number) {
    super(`backend responded ${status}`);
    this.name = 'BackendError';
  }
}

const REASONS: Record<string, 'taken' | 'expired' | 'banned' | 'already'> = {
  IDENTITY_TAKEN: 'taken',
  NOT_FOUND: 'expired',
  IDENTITY_BANNED: 'banned',
  PROVIDER_ALREADY_LINKED: 'already',
};

/** Дизайн із відповіді бекенду: лише рядок, інакше поля немає. */
const themeOf = (data: { theme?: unknown }): { theme?: string } =>
  typeof data.theme === 'string' ? { theme: data.theme } : {};

/** Таймаут видачі дописів каналу, мс (лок видачі на бекенді — 4 хв). */
const CLAIM_TIMEOUT_MS = 30_000;
/** Таймаут запиту оголошень (inline-режим, /games), мс. */
const INLINE_TIMEOUT_MS = 3_000;

export function createBackendClient(
  baseUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000,
): BackendClient {
  const base = baseUrl.replace(/\/+$/, '');
  const post = async (path: string, body: unknown, ms = timeoutMs): Promise<Response> => {
    const res = await fetchImpl(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
    if (!res.ok) throw new BackendError(res.status);
    return res;
  };
  return {
    async telegramAction(input) {
      try {
        const res = await fetchImpl(`${base}/telegram/action`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-internal-key': apiKey },
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const data = (await res.json().catch(() => null)) as {
          result?: unknown;
          theme?: unknown;
          overMax?: { count?: unknown; max?: unknown } | null;
          error?: { code?: unknown; details?: { reason?: unknown } };
        } | null;
        if (res.ok && typeof data?.result === 'string') {
          const { count, max } = data.overMax ?? {};
          return {
            ok: true,
            result: data.result as TelegramActionResult['result'],
            ...(typeof count === 'number' && typeof max === 'number'
              ? { overMax: { count, max } }
              : {}),
            ...themeOf(data),
          };
        }
        if (data?.error?.details?.reason === 'NOT_LINKED') return { ok: false, code: 'NOT_LINKED' };
        const code = data?.error?.code;
        return { ok: false, code: typeof code === 'string' ? code : 'ERROR' };
      } catch {
        return { ok: false, code: 'ERROR' };
      }
    },
    async claimOutbox(limit) {
      const res = await post('/telegram/outbox/claim', { limit });
      const data = (await res.json()) as { items?: TelegramOutboxItem[] };
      return Array.isArray(data.items) ? data.items : [];
    },
    async markSent(id) {
      await post(`/telegram/outbox/${id}/sent`, {});
    },
    async markFailed(id, input) {
      await post(`/telegram/outbox/${id}/failed`, input);
    },
    async claimChannel(limit) {
      // Бекенд малює картки дописів (і чекає обкладинок) — довше за звичайний запит.
      const res = await post('/telegram/channel/claim', { limit }, CLAIM_TIMEOUT_MS);
      const data = (await res.json()) as { items?: ChannelPostItem[] };
      return Array.isArray(data.items) ? data.items : [];
    },
    async channelSent(gameId, input) {
      await post(`/telegram/channel/${gameId}/sent`, input);
    },
    async channelFailed(gameId, input) {
      await post(`/telegram/channel/${gameId}/failed`, input);
    },
    async claimChannelDigest(kind = 'digest') {
      const res = await post(`/telegram/channel/${kind}/claim`, {});
      const data = (await res.json()) as { item?: ChannelDigestItem | null };
      return data.item ?? null;
    },
    async channelDigestSent(week, messageId, kind = 'digest') {
      await post(`/telegram/channel/${kind}/${week}/sent`, { messageId });
    },
    async channelDigestFailed(week, input, kind = 'digest') {
      await post(`/telegram/channel/${kind}/${week}/failed`, input);
    },
    async heartbeat() {
      await post('/bot/heartbeat', {});
    },
    async inlineGames(q, source = 'tg_inline') {
      try {
        // Набирають наживо — чекати довше за 3 с немає сенсу; обрізаємо за символами, не байтами.
        const res = await fetchImpl(`${base}/telegram/inline-games`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-internal-key': apiKey },
          body: JSON.stringify({ q: Array.from(q).slice(0, 64).join(''), source }),
          signal: AbortSignal.timeout(INLINE_TIMEOUT_MS),
        });
        if (!res.ok) return [];
        const data = (await res.json().catch(() => null)) as { items?: unknown } | null;
        return Array.isArray(data?.items) ? (data.items as InlineGameDto[]) : [];
      } catch {
        return [];
      }
    },
    async whois(telegramId) {
      try {
        const res = await post('/telegram/whois', { telegramId });
        const data = (await res.json().catch(() => null)) as {
          linked?: unknown;
          nickname?: unknown;
          theme?: unknown;
        } | null;
        if (!res.ok || typeof data?.linked !== 'boolean') return null;
        if (!data.linked) return { linked: false };
        const nickname = typeof data.nickname === 'string' ? data.nickname : null;
        return { linked: true, nickname, ...themeOf(data) };
      } catch {
        return null;
      }
    },
    async linkTelegram(token, telegramId, displayName) {
      try {
        const res = await fetchImpl(`${base}/telegram/link`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-internal-key': apiKey },
          body: JSON.stringify({ token, telegramId, displayName }),
          // Бекенд, що «завис», не повинен тримати обробник апдейту вічно.
          signal: AbortSignal.timeout(timeoutMs),
        });
        const data = (await res.json().catch(() => null)) as {
          nickname?: string;
          theme?: unknown;
          error?: { code?: string };
        } | null;
        if (res.ok && typeof data?.nickname === 'string') {
          return { ok: true, nickname: data.nickname, ...themeOf(data) };
        }
        return { ok: false, reason: REASONS[data?.error?.code ?? ''] ?? 'error' };
      } catch {
        return { ok: false, reason: 'error' };
      }
    },
  };
}
