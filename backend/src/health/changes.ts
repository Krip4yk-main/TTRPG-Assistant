import {
  HEALTH_OVERALL_STATUSES,
  HEALTH_SCHEMA_VERSION,
  HEALTH_STATUSES,
  type HealthChange,
  type HealthChangedEvent,
  type HealthOverallStatus,
  type HealthServicesResponse,
  type HealthStatus,
} from '@nri/shared';
import type { Redis } from '../redis/client.js';

/**
 * Redis: hash «id сервісу → статус» останнього розісланого стану (+ `__overall` — загальний,
 * `__at` — час знімка, epoch ms). Переживає перезапуск бекенду: новий процес порівнює з ним, а не
 * з порожнечею, тож хибних «змін» після рестарту немає.
 */
export const HEALTH_PREVIOUS_KEY = 'nri:health:previous';
/** Попередній стан без оновлень довше за це — забуваємо (наступний знімок — «стартовий»). */
export const HEALTH_PREVIOUS_TTL_S = 7 * 86_400;

const OVERALL = '__overall';

/**
 * Атомарне «порівняти й записати» (кілька інстансів бекенду не розішлють ту саму зміну двічі):
 * знімок, старший за вже записаний (`__at`), відкидається цілком (`nil`) — старий результат не
 * перезапише новіший. Повертає пари `id, попередній статус` ('' — не було) лише для змінених.
 */
const DIFF_SCRIPT = `
local at = tonumber(ARGV[1])
local prevAt = tonumber(redis.call('HGET', KEYS[1], '__at') or '0') or 0
if at < prevAt then return false end
redis.call('HSET', KEYS[1], '__at', ARGV[1])
local out = {}
for i = 3, #ARGV, 2 do
  local id, st = ARGV[i], ARGV[i + 1]
  local prev = redis.call('HGET', KEYS[1], id)
  if prev ~= st then
    redis.call('HSET', KEYS[1], id, st)
    table.insert(out, id)
    table.insert(out, prev or '')
  end
end
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
return out
`;

const asStatus = (s: string): HealthStatus =>
  (HEALTH_STATUSES as readonly string[]).includes(s) ? (s as HealthStatus) : 'unknown';
const asOverall = (s: string): HealthOverallStatus | null =>
  (HEALTH_OVERALL_STATUSES as readonly string[]).includes(s) ? (s as HealthOverallStatus) : null;

/**
 * Порівнює знімок із попереднім станом у Redis і записує новий. Повертає подію `health.changed`
 * або `null` (без змін чи знімок застарілий). Порівнюються лише статуси (не `message` і не час
 * відповіді — інакше «slow response (1612 ms)» блимав би щохвилини).
 *
 * `startup: true` — зміна з невідомого стану: сервіса ще не було в попередньому стані (перший
 * запуск, новий сервіс) або це перше порівняння процесу після старту, а попередній — `unknown`.
 */
export async function diffSnapshot(
  redis: Redis,
  snap: HealthServicesResponse,
  { firstOfProcess = false }: { firstOfProcess?: boolean } = {},
): Promise<HealthChangedEvent | null> {
  const at = Date.parse(snap.checkedAt);
  const args: string[] = [String(at), String(HEALTH_PREVIOUS_TTL_S)];
  for (const s of snap.services) args.push(s.id, s.status);
  args.push(OVERALL, snap.status);
  const raw = (await redis.eval(DIFF_SCRIPT, 1, HEALTH_PREVIOUS_KEY, ...args)) as string[] | null;
  if (!raw || raw.length === 0) return null;

  const prev = new Map<string, string>();
  for (let i = 0; i + 1 < raw.length; i += 2) prev.set(raw[i]!, raw[i + 1]!);

  const changes: HealthChange[] = [];
  for (const s of snap.services) {
    const was = prev.get(s.id);
    if (was === undefined) continue;
    const from = was === '' ? 'unknown' : asStatus(was);
    const change: HealthChange = { id: s.id, kind: s.kind, from, to: s.status, message: s.message };
    if (was === '' || (firstOfProcess && from === 'unknown')) change.startup = true;
    changes.push(change);
  }
  const overallWas = prev.get(OVERALL);
  if (changes.length === 0 && overallWas === undefined) return null;

  const event: HealthChangedEvent = {
    schemaVersion: HEALTH_SCHEMA_VERSION,
    status: snap.status,
    previousStatus: overallWas === undefined ? snap.status : asOverall(overallWas),
    checkedAt: snap.checkedAt,
    changes,
  };
  if (changes.length > 0 && changes.every((c) => c.startup)) event.startup = true;
  return event;
}
