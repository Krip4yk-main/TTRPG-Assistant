import { describe, expect, it } from 'vitest';
import {
  SPONSOR_DESCRIPTION_MAX,
  SPONSOR_NAME_MAX,
  adminSponsorCreateSchema,
  adminSponsorMoveSchema,
  adminSponsorPatchSchema,
} from './sponsors.js';

const valid = {
  name: '  Кубики  ',
  description: ' Магазин настільних ігор ',
  logoUrl: 'https://img.example/logo.png',
};

describe('sponsor contracts', () => {
  it('create: trims, defaults to draft without website and sort', () => {
    expect(adminSponsorCreateSchema.parse(valid)).toEqual({
      name: 'Кубики',
      description: 'Магазин настільних ігор',
      logoUrl: 'https://img.example/logo.png',
      websiteUrl: null,
      status: 'draft',
    });
    expect(
      adminSponsorCreateSchema.parse({ ...valid, websiteUrl: '', status: 'published', sort: 3 }),
    ).toMatchObject({ websiteUrl: null, status: 'published', sort: 3 });
  });

  it('create: the description may be empty', () => {
    expect(adminSponsorCreateSchema.parse({ ...valid, description: ' ' }).description).toBe('');
  });

  it('create: rejects bad lengths, non-https urls and unknown fields', () => {
    const bad = [
      { ...valid, name: '   ' },
      { ...valid, name: 'x'.repeat(SPONSOR_NAME_MAX + 1) },
      { ...valid, description: 'x'.repeat(SPONSOR_DESCRIPTION_MAX + 1) },
      { ...valid, logoUrl: 'http://img.example/logo.png' },
      { ...valid, logoUrl: 'javascript:alert(1)' },
      { ...valid, logoUrl: `https://img.example/${'a'.repeat(600)}.png` },
      { ...valid, websiteUrl: 'http://shop.example' },
      { ...valid, websiteUrl: 'data:text/html,x' },
      { ...valid, status: 'hidden' },
      { ...valid, sort: -1 },
      { ...valid, sort: 1.5 },
      { ...valid, extra: 1 },
    ];
    for (const b of bad)
      expect(adminSponsorCreateSchema.safeParse(b).success, JSON.stringify(b)).toBe(false);
    expect(
      adminSponsorCreateSchema.safeParse({ ...valid, name: 'x'.repeat(SPONSOR_NAME_MAX) }).success,
    ).toBe(true);
  });

  it('patch: at least one field, no status, empty website clears it', () => {
    expect(adminSponsorPatchSchema.parse({ websiteUrl: '' })).toEqual({ websiteUrl: null });
    expect(adminSponsorPatchSchema.parse({ sort: 2 })).toEqual({ sort: 2 });
    expect(adminSponsorPatchSchema.safeParse({}).success).toBe(false);
    expect(adminSponsorPatchSchema.safeParse({ status: 'published' }).success).toBe(false);
    expect(adminSponsorPatchSchema.safeParse({ logoUrl: 'http://x.example/a.png' }).success).toBe(
      false,
    );
  });

  it('move: up or down only', () => {
    expect(adminSponsorMoveSchema.parse({ direction: 'up' })).toEqual({ direction: 'up' });
    expect(adminSponsorMoveSchema.safeParse({ direction: 'left' }).success).toBe(false);
  });
});
