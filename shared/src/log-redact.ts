/**
 * Редагування секретів у логах бекенду й бота (План 23). Чисті функції без залежностей:
 * логер кожного workspace підключає їх до pino (ключі — до серіалізації, текст — до запису рядка).
 */

export const REDACTED = '[REDACTED]';
export const EMAIL_MASK = '[email]';

/**
 * Ключі, значення яких ніколи не пишуться: cookie, заголовки авторизації/CSRF/внутрішнього
 * ключа, паролі, токени, секрети, ключі API, коди dev-входу, ключ власника, email, PKCE
 * (`codeVerifier`), OAuth `nonce`/`state`, `hash` (віджет Telegram) і хеші секретів (`tokenHash`…),
 * підписи (`signature`, `sig`, `x-…-signature`). Не чіпаємо `commitHash`, `hashtag` тощо.
 * Голе `code` не секрет (коди помилок MySQL/Node потрібні в логах).
 */
const SENSITIVE_KEY =
  /cookie|authorization|csrf|passw(or)?d|passphrase|^pass$|secret|token|pepper|api[-_]?key|internal[-_]?(api[-_]?)?key|owner[-_]?key|import[-_]?key|private[-_]?key|access[-_]?key|login[-_]?codes?$|e-?mail|code[-_]?verifier|nonce|^state$|^hash$|(token|password|pass|secret|session|code|key|identity|pin)[-_]?hash$|^sig(nature)?$|[-_]signature$/i;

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
 * Один регулярний вираз для всіх значень секретів (і їхнього JSON-екранованого вигляду);
 * будується раз — у `configureLogger`. Довші — першими (секрет, що містить інший, маскується цілком).
 * Нема що маскувати — `null`.
 */
export function compileSecretMatcher(secrets: readonly string[]): RegExp | null {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (secret.length < MIN_SECRET_LENGTH) continue;
    forms.add(secret);
    forms.add(JSON.stringify(secret).slice(1, -1));
  }
  if (forms.size === 0) return null;
  const alternatives = [...forms].sort((a, b) => b.length - a.length).map(escapeRegExp);
  return new RegExp(alternatives.join('|'), 'g');
}

/**
 * Маскує в довільному тексті (повідомленні чи готовому JSON-рядку логу): облікові дані в URL,
 * токени Telegram-ботів, токен ICS у шляху `/api/cal/…`, email і значення секретів
 * (`compileSecretMatcher`). Замінники без лапок і слешів — JSON лишається валідним.
 */
export function scrubLogText(text: string, secrets: RegExp | null = null): string {
  const out = secrets ? text.replace(secrets, REDACTED) : text;
  return out
    .replace(URL_CREDENTIALS, `//${REDACTED}@`)
    .replace(BOT_TOKEN, REDACTED)
    .replace(ICS_PATH, `/api/cal/${REDACTED}`)
    .replace(EMAIL, EMAIL_MASK);
}

/** Властивості помилок, що несуть дані запиту (параметри, SQL зі значеннями, текст MySQL). */
const ERROR_DATA_KEYS = new Set(['params', 'parameters', 'values', 'query', 'sql', 'sqlMessage']);
const ERROR_SKIP_KEYS = new Set(['name', 'message', 'stack', 'cause', 'errors']);
const MAX_CAUSE_DEPTH = 5;

type ErrorLike = Error & Record<string, unknown>;

/** Ім'я класу; для «голого» Error зі зміненим `name` — сам `name`. */
function errorType(e: ErrorLike): string {
  const ctor = typeof e.constructor === 'function' ? e.constructor.name : '';
  return ctor && ctor !== 'Error' ? ctor : e.name || ctor || 'Error';
}

function isDbError(e: ErrorLike): boolean {
  return typeof e.sqlState === 'string' || typeof e.sqlMessage === 'string';
}

/** Повідомлення без даних: Drizzle — до `\nparams:`; помилка MySQL — лише код (текст цитує значення). */
function safeMessage(e: ErrorLike): string {
  if (isDbError(e)) return `database error ${String(e.code ?? e.errno ?? '')}`.trim();
  const msg = String(e.message ?? '');
  const cut = msg.indexOf('\nparams:');
  return cut === -1 ? msg : msg.slice(0, cut);
}

/** Лише рядки кадрів стеку (перший рядок стеку повторює повідомлення — замінюємо безпечним). */
function safeStack(e: ErrorLike, type: string, message: string): string | undefined {
  if (typeof e.stack !== 'string') return undefined;
  const frames = e.stack.split('\n').filter((l) => /^\s+at /.test(l));
  return [`${type}: ${message}`, ...frames].join('\n');
}

/** Причина / вкладена помилка — лише тип і коди, без повідомлення (там бувають значення). */
function causeSummary(c: unknown, depth: number): unknown {
  if (!(c instanceof Error)) return c === undefined ? undefined : '[non-error cause]';
  const e = c as ErrorLike;
  const out: Record<string, unknown> = { type: errorType(e) };
  for (const k of ['code', 'errno', 'sqlState'] as const) if (e[k] !== undefined) out[k] = e[k];
  if (depth < MAX_CAUSE_DEPTH && e.cause !== undefined)
    out.cause = causeSummary(e.cause, depth + 1);
  return out;
}

/**
 * Серіалізатор `err` для логів: тип, повідомлення й стек без даних запиту (Drizzle: SQL без
 * `params`; MySQL: код замість тексту з цитованими значеннями), власні поля помилки — крім
 * `params`/`query`/`sql`/`sqlMessage`; причини (`cause`, `errors`) — лише тип і коди.
 * Чутливі ключі потім прибирає `redactLogKeys`, а текст — `scrubLogText`.
 */
export function serializeErrorForLog(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const e = err as ErrorLike;
  const type = errorType(e);
  const message = safeMessage(e);
  const out: Record<string, unknown> = { type, message };
  const stack = safeStack(e, type, message);
  if (stack !== undefined) out.stack = stack;
  for (const [k, v] of Object.entries(e)) {
    if (ERROR_SKIP_KEYS.has(k) || ERROR_DATA_KEYS.has(k)) continue;
    out[k] = v instanceof Error ? causeSummary(v, 1) : v;
  }
  if (e.cause !== undefined) out.cause = causeSummary(e.cause, 1);
  if (Array.isArray(e.errors)) out.aggregateErrors = e.errors.map((x) => causeSummary(x, 1));
  return redactLogKeys(out);
}

/**
 * Текст помилки для збереження в БД (`jobs.last_error`, `events.dispatch_error`) — ті самі
 * правила, що й для логів: тип і безпечне повідомлення (без `params:` Drizzle, текстів MySQL,
 * повідомлень причин), email замасковано; за `stack: true` — ще й кадри стеку.
 */
export function safeErrorText(
  err: unknown,
  opts: { stack?: boolean; prefixType?: boolean } = {},
): string {
  if (!(err instanceof Error)) return scrubLogText(String(err));
  const s = serializeErrorForLog(err) as { type: string; message: string; stack?: string };
  const head = opts.prefixType === false ? s.message : `${s.type}: ${s.message}`;
  const text = opts.stack && s.stack ? [head, ...s.stack.split('\n').slice(1)].join('\n') : head;
  return scrubLogText(text);
}
