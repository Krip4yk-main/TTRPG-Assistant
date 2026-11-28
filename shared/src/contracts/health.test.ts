import { describe, expect, it } from 'vitest';
import {
  HEALTH_SCHEMA_VERSION,
  healthServicesResponseSchema,
  overallHealthStatus,
  type HealthStatus,
} from './health.js';

const at = '2026-11-28T10:00:00.000Z';

const svc = (id: string, status: HealthStatus, required = false) => ({
  id,
  kind: required ? ('internal' as const) : ('external' as const),
  required,
  status,
  latencyMs: 3,
  checkedAt: at,
  message: null,
});

describe('health contract', () => {
  it('parses a full response with provider status', () => {
    const body = {
      schemaVersion: HEALTH_SCHEMA_VERSION,
      status: 'ok',
      env: 'prod',
      version: '0.1.0',
      checkedAt: at,
      services: [
        svc('mysql', 'ok', true),
        {
          ...svc('discord_api', 'ok'),
          provider: { status: 'operational', url: 'https://discordstatus.com', checkedAt: at },
        },
        { ...svc('backup', 'unknown'), latencyMs: null, checkedAt: null },
      ],
    };
    expect(healthServicesResponseSchema.parse(body)).toEqual(body);
  });

  it('rejects unknown statuses, other schema versions and long messages', () => {
    const base = {
      schemaVersion: 1,
      status: 'ok',
      env: 'local',
      version: 'x',
      checkedAt: at,
      services: [],
    };
    expect(healthServicesResponseSchema.safeParse(base).success).toBe(true);
    expect(healthServicesResponseSchema.safeParse({ ...base, schemaVersion: 2 }).success).toBe(
      false,
    );
    expect(
      healthServicesResponseSchema.safeParse({ ...base, services: [svc('x', 'broken' as never)] })
        .success,
    ).toBe(false);
    expect(
      healthServicesResponseSchema.safeParse({
        ...base,
        services: [{ ...svc('x', 'down'), message: 'm'.repeat(201) }],
      }).success,
    ).toBe(false);
  });

  describe('overallHealthStatus', () => {
    it('ok when everything is ok, not configured or unknown', () => {
      expect(
        overallHealthStatus([
          svc('mysql', 'ok', true),
          svc('google_oauth', 'not_configured'),
          svc('backup', 'unknown'),
        ]),
      ).toBe('ok');
    });

    it('down when any required service is not ok', () => {
      for (const s of ['down', 'stale', 'degraded', 'unknown'] as const) {
        expect(overallHealthStatus([svc('mysql', 'ok', true), svc('worker', s, true)])).toBe(
          'down',
        );
      }
    });

    it('degraded when an optional connected service has problems', () => {
      for (const s of ['down', 'stale', 'degraded'] as const) {
        expect(overallHealthStatus([svc('mysql', 'ok', true), svc('discord_api', s)])).toBe(
          'degraded',
        );
      }
    });
  });
});
