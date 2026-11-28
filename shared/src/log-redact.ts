/**
 * Редагування секретів у логах бекенду й бота (План 23). Чисті функції без залежностей:
 * логер кожного workspace підключає їх до pino (ключі — до серіалізації, текст — до запису рядка).
 */

export const REDACTED = '[REDACTED]';
export const EMAIL_MASK = '[email]';

/**
 * Ключі, значення яких ніколи не пишуться: cookie, заголовки авторизації/CSRF/внутрішнього
 * ключа, паролі, токени, секрети, ключі API, коди dev-входу, ключ власника, email.
 * Голе `code` не секрет (коди помилок MySQL/Node потрібні в логах).
 */
const SENSITIVE_KEY =
  /cookie|authorization|csrf|passw(or)?d|passphrase|^pass$|secret|token|pepper|api[-_]?key|internal[-_]?(api[-_]?)?key|owner[-_]?key|import[-_]?key|private[-_]?key|access[-_]?key|login[-_]?codes?$|e-?mail/i;

export function isSensitiveLogKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

/** Глибока копія з `[REDACTED]` замість значень чутливих ключів. Error-и не чіпає (їх розбирає серіалізатор `err`). */
export function redactLogKeys(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== 'object' || value instanceof Error) return value;
  if (value instanceof Date || ArrayBuffer.isView(value)) return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => redactLogKeys(v, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = isSensitiveLogKey(k) ? REDACTED : redactLogKeys(v, seen);
  }
  return out;
}

const URL_CREDENTIALS = /\/\/[^\s/:@"']+:[^\s/@"']+@/g;
const BOT_TOKEN = /\d{6,}:[A-Za-z0-9_-]{30,}/g;
/** Секретний токен публічного ICS-фіду — у самому шляху: `/api/cal/<token>.ics`. */
const ICS_PATH = /\/api\/cal\/[^\s/?#"'\\]+/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Коротші значення не маскуємо: інакше зіпсуються звичайні слова. */
const MIN_SECRET_LENGTH = 8;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Маскує в довільному тексті (повідомленні чи готовому JSON-рядку логу): облікові дані в URL,
 * токени Telegram-ботів, токен ICS у шляху `/api/cal/…`, email і передані значення секретів
 * (і в JSON-екранованому вигляді). Замінники без лапок і слешів — JSON лишається валідним.
 */
export function scrubLogText(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length < MIN_SECRET_LENGTH) continue;
    const escaped = JSON.stringify(secret).slice(1, -1);
    for (const form of new Set([secret, escaped])) {
      out = out.replace(new RegExp(escapeRegExp(form), 'g'), REDACTED);
    }
  }
  return out
    .replace(URL_CREDENTIALS, `//${REDACTED}@`)
    .replace(BOT_TOKEN, REDACTED)
    .replace(ICS_PATH, `/api/cal/${REDACTED}`)
    .replace(EMAIL, EMAIL_MASK);
}
