import type { PollVoteValue, ReplaceAnswer, TelegramButton } from '@nri/shared';

/** Ліміт Telegram на `callback_data`, байти. */
export const CALLBACK_DATA_MAX_BYTES = 64;

/**
 * Дія з кнопки сповіщення. Формат `callback_data`:
 * `a:<applicationId>:ok|no` — затвердити / відхилити заявку;
 * `r:<sessionId>:y|n` — RSVP на сесію (буду / не зможу);
 * `v:<optionId>:y|n|m` — відповідь на варіант голосування за час (можу / не можу / якщо треба);
 * `z:<inviteId>:w|n|s` — запрошення на заміну (хочу / ні, дякую / більше не кликати);
 * `h:<sessionId>:y|ok|no` — «Не відбулася»: спитати підтвердження / підтвердити / передумати
 * (`y` і `no` обробляє сам бот: одним натиском сесію не скасувати).
 */
export type CallbackAction =
  | { action: 'approve' | 'reject'; id: number }
  | { action: 'rsvp'; id: number; value: 'going' | 'not_going' }
  | { action: 'vote'; id: number; value: PollVoteValue }
  | { action: 'replace'; id: number; value: ReplaceAnswer }
  | { action: 'not_held'; id: number; step: 'ask' | 'confirm' | 'back' };

const REPLACE_CODE: Record<ReplaceAnswer, string> = { want: 'w', no: 'n', stop: 's' };

const VOTE_CODE: Record<PollVoteValue, string> = { yes: 'y', no: 'n', maybe: 'm' };

const NOT_HELD_CODE = { ask: 'y', confirm: 'ok', back: 'no' } as const;

/** Дані кнопок «Не відбулася» та її підтвердження. */
export const notHeldData = (sessionId: number, step: keyof typeof NOT_HELD_CODE): string =>
  `h:${sessionId}:${NOT_HELD_CODE[step]}`;

export function encodeCallback(b: TelegramButton): string {
  let data: string;
  switch (b.action) {
    case 'rsvp':
      data = `r:${b.sessionId}:${b.value === 'going' ? 'y' : 'n'}`;
      break;
    case 'vote':
      data = `v:${b.optionId}:${VOTE_CODE[b.value]}`;
      break;
    case 'replace':
      data = `z:${b.inviteId}:${REPLACE_CODE[b.value]}`;
      break;
    case 'not_held':
      data = notHeldData(b.sessionId, 'ask');
      break;
    default:
      data = `a:${b.applicationId}:${b.action === 'approve' ? 'ok' : 'no'}`;
  }
  if (Buffer.byteLength(data, 'utf8') > CALLBACK_DATA_MAX_BYTES) {
    throw new Error('callback_data too long');
  }
  return data;
}

/** Розбирає `callback_data`; чуже чи зіпсоване — `null`. */
export function parseCallback(data: string): CallbackAction | null {
  const m = /^(a|r|v|z|h):([1-9]\d{0,15}):(ok|no|y|n|m|w|s)$/.exec(data);
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id)) return null;
  switch (m[1]) {
    case 'a':
      if (m[3] === 'ok') return { action: 'approve', id };
      if (m[3] === 'no') return { action: 'reject', id };
      return null;
    case 'r':
      if (m[3] === 'y') return { action: 'rsvp', id, value: 'going' };
      if (m[3] === 'n') return { action: 'rsvp', id, value: 'not_going' };
      return null;
    case 'z':
      if (m[3] === 'w') return { action: 'replace', id, value: 'want' };
      if (m[3] === 'n') return { action: 'replace', id, value: 'no' };
      if (m[3] === 's') return { action: 'replace', id, value: 'stop' };
      return null;
    case 'h':
      if (m[3] === 'y') return { action: 'not_held', id, step: 'ask' };
      if (m[3] === 'ok') return { action: 'not_held', id, step: 'confirm' };
      if (m[3] === 'no') return { action: 'not_held', id, step: 'back' };
      return null;
    default:
      if (m[3] === 'y') return { action: 'vote', id, value: 'yes' };
      if (m[3] === 'n') return { action: 'vote', id, value: 'no' };
      if (m[3] === 'm') return { action: 'vote', id, value: 'maybe' };
      return null;
  }
}
