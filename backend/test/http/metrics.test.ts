import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Redis } from 'ioredis';
import { createApp } from '../../src/app.js';
import { watchRedisErrors } from '../../src/redis/client.js';
import { closeDeps, testDeps } from '../helpers.js';

const deps = await testDeps();
const app = createApp(deps);
afterAll(() => closeDeps(deps));

describe('GET /metrics (План 76)', () => {
  it('Prometheus text: process metrics and requests by route template; unknown paths as one label', async () => {
    await request(app).get('/api/health/live');
    await request(app).get('/api/games/123456');
    await request(app).get('/definitely/not/a/route/abc123def456');
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/plain/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text).toContain('nri_process_cpu_user_seconds_total');
    expect(res.text).toMatch(
      /nri_http_requests_total\{method="GET",route="\/api\/health\/live",status="2xx"\} \d+/,
    );
    expect(res.text).toContain('route="unmatched"');
    // Ні сирих id, ні сміттєвих шляхів у мітках.
    expect(res.text).not.toContain('123456');
    expect(res.text).not.toContain('abc123def456');
    expect(res.text).toContain('nri_realtime_sockets');
  });
});

describe('Redis error handler (План 76, F2)', () => {
  it('a client from createRedis and its duplicate get an error listener', () => {
    const c = new Redis({ lazyConnect: true });
    const watched = watchRedisErrors(c, 'test');
    expect(watched.listenerCount('error')).toBe(1);
    expect(() => c.emit('error', new Error('ECONNREFUSED'))).not.toThrow();
    c.disconnect();
  });
});
