import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBackendClient } from './api/backend-client.js';
import { startHeartbeat } from './heartbeat.js';

afterEach(() => vi.useRealTimers());

describe('backend client heartbeat', () => {
  it('POSTs /bot/heartbeat with the internal key; non-2xx throws', async () => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(null, { status: 204 }),
    );
    const client = createBackendClient('http://x/api/internal', 'k', f as unknown as typeof fetch);
    await client.heartbeat();
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('http://x/api/internal/bot/heartbeat');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['x-internal-key']).toBe('k');
    const bad = createBackendClient(
      'http://x',
      'k',
      (async () => new Response(null, { status: 401 })) as unknown as typeof fetch,
    );
    await expect(bad.heartbeat()).rejects.toThrow('backend responded 401');
  });
});

describe('startHeartbeat', () => {
  it('beats right away and every interval while polling runs; failures do not throw', async () => {
    vi.useFakeTimers();
    let running = true;
    const heartbeat = vi.fn(async () => {
      throw new Error('backend down');
    });
    const hb = startHeartbeat({ client: { heartbeat }, isRunning: () => running, everyMs: 1000 });
    expect(heartbeat).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(heartbeat).toHaveBeenCalledTimes(3);
    running = false;
    await vi.advanceTimersByTimeAsync(2000);
    expect(heartbeat).toHaveBeenCalledTimes(3);
    running = true;
    hb.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(heartbeat).toHaveBeenCalledTimes(3);
  });
});
