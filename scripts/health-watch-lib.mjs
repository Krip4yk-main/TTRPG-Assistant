// Чиста логіка трекера стану сервісів (scripts/health-watch.mjs): різниця знімків, формат рядків,
// кольори, таблиця. Без залежностей і побічних ефектів — тестується через `node --test`.

const COLORS = {
  ok: '\u001b[32m',
  degraded: '\u001b[33m',
  stale: '\u001b[33m',
  down: '\u001b[31m',
  not_configured: '\u001b[90m',
  unknown: '\u001b[90m',
  operational: '\u001b[32m',
  partial_outage: '\u001b[33m',
  major_outage: '\u001b[31m',
  maintenance: '\u001b[90m',
};
const RESET = '\u001b[0m';

/** Кольори вимкнені, якщо вивід не термінал або задано NO_COLOR. */
export function colorEnabled(stream = process.stdout, env = process.env) {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  return Boolean(stream && stream.isTTY);
}

export function paint(text, status, useColor) {
  const code = COLORS[status];
  return useColor && code ? `${code}${text}${RESET}` : text;
}

/** Мінімальний розбір знімка; зайві поля ігноруються. Кидає помилку, якщо це не знімок. */
export function parseSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.services)) {
    throw new Error('Відповідь не схожа на знімок стану сервісів');
  }
  const services = raw.services
    .filter((s) => s && typeof s.id === 'string')
    .map((s) => ({
      id: s.id,
      kind: s.kind === 'external' ? 'external' : 'internal',
      status: typeof s.status === 'string' ? s.status : 'unknown',
      latencyMs: typeof s.latencyMs === 'number' ? s.latencyMs : null,
      message: typeof s.message === 'string' ? s.message : null,
      providerStatus:
        s.provider && typeof s.provider.status === 'string' ? s.provider.status : null,
    }));
  return {
    status: typeof raw.status === 'string' ? raw.status : 'unknown',
    checkedAt: typeof raw.checkedAt === 'string' ? raw.checkedAt : null,
    services,
  };
}

/**
 * Різниця двох знімків (результат parseSnapshot). Зміна — це інший статус сервісу, поява чи
 * зникнення сервісу. Зміна лише статусу провайдера чи затримки не рахується.
 */
export function diffSnapshots(prev, next) {
  const before = new Map(prev.services.map((s) => [s.id, s]));
  const after = new Map(next.services.map((s) => [s.id, s]));
  const changes = [];
  for (const s of next.services) {
    const old = before.get(s.id);
    if (!old || old.status !== s.status) {
      changes.push({
        id: s.id,
        from: old ? old.status : null,
        to: s.status,
        message: s.message,
        providerStatus: s.providerStatus,
      });
    }
  }
  for (const s of prev.services) {
    if (!after.has(s.id)) {
      changes.push({ id: s.id, from: s.status, to: null, message: null, providerStatus: null });
    }
  }
  const overall = prev.status !== next.status ? { from: prev.status, to: next.status } : null;
  return { changes, overall };
}

/** Переводить подію health.changed у той самий вигляд, що й diffSnapshots (для однакового виводу). */
export function changesFromEvent(event) {
  const changes = (Array.isArray(event?.changes) ? event.changes : [])
    .filter((c) => c && typeof c.id === 'string')
    .map((c) => ({
      id: c.id,
      from: typeof c.from === 'string' ? c.from : null,
      to: typeof c.to === 'string' ? c.to : null,
      message: typeof c.message === 'string' ? c.message : null,
      // Лише те, що прийшло в самій події (поле provider); застарілий статус зі знімка не підставляємо.
      providerStatus:
        c.provider && typeof c.provider.status === 'string' ? c.provider.status : null,
      startup: c.startup === true,
    }));
  const overall =
    typeof event?.status === 'string' && event.status !== event.previousStatus
      ? { from: event.previousStatus ?? null, to: event.status }
      : null;
  return { changes, overall };
}

/** Застосовує подію до знімка, щоб тримати актуальний стан (для рядка «стан без змін»). */
export function applyEvent(snapshot, event) {
  const services = new Map(snapshot.services.map((s) => [s.id, s]));
  for (const c of event?.changes ?? []) {
    if (!c || typeof c.id !== 'string') continue;
    if (c.to === null || c.to === undefined) {
      services.delete(c.id);
    } else {
      const old = services.get(c.id) ?? {
        id: c.id,
        kind: c.kind === 'external' ? 'external' : 'internal',
        latencyMs: null,
        providerStatus: null,
      };
      services.set(c.id, { ...old, status: c.to, message: c.message ?? null });
    }
  }
  return {
    ...snapshot,
    status: typeof event?.status === 'string' ? event.status : snapshot.status,
    checkedAt: typeof event?.checkedAt === 'string' ? event.checkedAt : snapshot.checkedAt,
    services: [...services.values()],
  };
}

export function clock(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

/** `HH:MM:SS  discord_api  ok → down  (timeout; provider: major_outage)` */
export function formatChangeLine(change, { time = clock(), color = false } = {}) {
  const from = paint(change.from ?? 'новий', change.from ?? 'unknown', color);
  const to = paint(change.to ?? 'зник', change.to ?? 'unknown', color);
  // Сервер дописує до message «; provider reports <x>» — показуємо статус провайдера один раз.
  const reported = /;?\s*provider reports (\S+)\s*$/.exec(change.message ?? '');
  const message = reported ? change.message.slice(0, reported.index).trim() : change.message;
  const providerStatus = change.providerStatus ?? reported?.[1] ?? null;
  const notes = [];
  if (change.startup) notes.push('старт');
  if (message) notes.push(message);
  if (providerStatus) notes.push(`provider: ${providerStatus}`);
  const tail = notes.length ? `  (${notes.join('; ')})` : '';
  return `${time}  ${change.id}  ${from} → ${to}${tail}`;
}

export function formatOverallLine(overall, { time = clock(), color = false } = {}) {
  const from = paint(overall.from ?? 'unknown', overall.from ?? 'unknown', color);
  const to = paint(overall.to, overall.to, color);
  return `${time}  ЗАГАЛЬНИЙ СТАТУС  ${from} → ${to}`;
}

export function formatQuietLine(snapshot, { time = clock() } = {}) {
  const ok = snapshot.services.filter((s) => s.status === 'ok').length;
  return `${time}  стан без змін, ${ok} сервісів ok`;
}

function pad(text, width) {
  return text + ' '.repeat(Math.max(0, width - text.length));
}

/** Таблиця всіх сервісів + загальний статус і час перевірки. Повертає масив рядків. */
export function renderTable(snapshot, { color = false } = {}) {
  const head = ['СЕРВІС', 'ТИП', 'СТАТУС', 'ПРОВАЙДЕР', 'МС', 'ПРИЧИНА'];
  const rows = snapshot.services.map((s) => [
    s.id,
    s.kind === 'external' ? 'сторонній' : 'внутрішній',
    s.status,
    s.providerStatus ?? '-',
    s.latencyMs === null ? '-' : String(s.latencyMs),
    s.message ?? '',
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells, svc) =>
    cells
      .map((c, i) => {
        const padded = pad(c, widths[i]);
        if (svc && i === 2) return paint(padded, svc.status, color);
        if (svc && i === 3 && svc.providerStatus) return paint(padded, svc.providerStatus, color);
        return padded;
      })
      .join('  ')
      .trimEnd();
  const out = [line(head)];
  snapshot.services.forEach((s, i) => out.push(line(rows[i], s)));
  out.push('');
  out.push(`Загальний статус: ${paint(snapshot.status, snapshot.status, color)}`);
  out.push(`Перевірено: ${snapshot.checkedAt ?? 'невідомо'}`);
  return out;
}

/**
 * Підписки Socket.IO-клієнта. Після відмови middleware (RATE_LIMITED, TOO_MANY_CLIENTS, «Invalid
 * namespace») клієнт сам не перепідключається (`socket.active === false`) — тоді або виходимо
 * (токен/вимкнений канал), або самі викликаємо `socket.connect()` із обмеженою паузою.
 * deps: { fail(msg), out(line), markLost(reason), markRestored(), onSnapshot(raw), onChanged(ev),
 * authHint, disabledHint, schedule(fn, ms) }.
 */
export function attachSocketHandlers(socket, deps) {
  let attempt = 0;
  const retry = () => {
    if (socket.active) return;
    const delay = Math.min(1000 * 2 ** attempt, 30_000);
    attempt += 1;
    deps.schedule(() => socket.connect(), delay);
  };
  socket.on('connect', () => {
    attempt = 0;
    deps.markRestored();
  });
  socket.on('health.snapshot', (raw) => {
    try {
      deps.onSnapshot(raw);
    } catch (e) {
      deps.out(`некоректний знімок: ${e instanceof Error ? e.message : 'помилка'}`);
    }
  });
  socket.on('health.changed', deps.onChanged);
  socket.on('disconnect', (reason) => {
    deps.markLost(reason);
    retry();
  });
  socket.on('connect_error', (e) => {
    const msg = e && e.message;
    if (msg === 'UNAUTHENTICATED') return deps.fail(deps.authHint);
    if (msg === 'Invalid namespace') return deps.fail(deps.disabledHint);
    deps.markLost('недоступний');
    retry();
  });
}
