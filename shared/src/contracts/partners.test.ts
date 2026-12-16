import { describe, expect, it } from 'vitest';
import {
  PARTNER_NAME_MAX,
  adminPartnerCreateSchema,
  adminPartnerPatchSchema,
  adminPartnershipCreateSchema,
  adminPartnershipPatchSchema,
  isPartnershipLive,
} from './partners.js';

describe('partner contracts', () => {
  it('create: defaults, empty strings become null', () => {
    expect(
      adminPartnerCreateSchema.parse({ name: ' Клуб ', kind: 'club', city: ' ', logoUrl: '' }),
    ).toEqual({
      name: 'Клуб',
      kind: 'club',
      city: null,
      description: '',
      logoUrl: null,
      websiteUrl: null,
      contact: '',
      note: '',
      owner: null,
    });
  });

  it('create: rejects bad input', () => {
    const bad = [
      { name: '', kind: 'club' },
      { name: 'x'.repeat(PARTNER_NAME_MAX + 1), kind: 'club' },
      { name: 'A', kind: 'bank' },
      { name: 'A', kind: 'club', websiteUrl: 'http://example.com' },
      { name: 'A', kind: 'club', extra: 1 },
    ];
    for (const b of bad) expect(adminPartnerCreateSchema.safeParse(b).success).toBe(false);
  });

  it('patch: not empty', () => {
    expect(adminPartnerPatchSchema.safeParse({}).success).toBe(false);
    expect(adminPartnerPatchSchema.parse({ websiteUrl: '' })).toEqual({ websiteUrl: null });
  });

  it('partnership: draft by default, end not before start', () => {
    expect(adminPartnershipCreateSchema.parse({ type: 'listing', startsOn: '2026-12-20' })).toEqual(
      {
        type: 'listing',
        status: 'draft',
        startsOn: '2026-12-20',
        endsOn: null,
        terms: '',
      },
    );
    expect(
      adminPartnershipCreateSchema.safeParse({
        type: 'listing',
        startsOn: '2026-12-20',
        endsOn: '2026-12-19',
      }).success,
    ).toBe(false);
    expect(
      adminPartnershipCreateSchema.safeParse({ type: 'venue_tables', startsOn: '2026-12-20' })
        .success,
    ).toBe(false);
    expect(adminPartnershipPatchSchema.safeParse({}).success).toBe(false);
    expect(adminPartnershipPatchSchema.parse({ endsOn: '' })).toEqual({ endsOn: null });
  });

  it('live: active, started, not ended (end day inclusive)', () => {
    const p = { status: 'active' as const, startsOn: '2026-12-10', endsOn: '2026-12-20' };
    expect(isPartnershipLive(p, '2026-12-09')).toBe(false);
    expect(isPartnershipLive(p, '2026-12-10')).toBe(true);
    expect(isPartnershipLive(p, '2026-12-20')).toBe(true);
    expect(isPartnershipLive(p, '2026-12-21')).toBe(false);
    expect(isPartnershipLive({ ...p, endsOn: null }, '2030-01-01')).toBe(true);
    expect(isPartnershipLive({ ...p, status: 'paused' }, '2026-12-15')).toBe(false);
    expect(isPartnershipLive({ ...p, status: 'draft' }, '2026-12-15')).toBe(false);
  });
});
