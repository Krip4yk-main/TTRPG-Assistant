import { describe, expect, it } from 'vitest';
import { updateMyLimitsSchema } from './contracts/me.js';
import { acceptLegalSchema, LEGAL_DOCS } from './legal.js';
import { completeProfileSchema } from './schemas/auth.js';

describe('legal documents', () => {
  it('versions are dates of the edition', () => {
    for (const v of Object.values(LEGAL_DOCS)) expect(v).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('registration: the field is optional, but when given both documents are required', () => {
    const base = { nickname: 'Hero', birthDate: '1990-01-01' };
    const acceptedLegal = { terms: LEGAL_DOCS.terms, privacy: LEGAL_DOCS.privacy };
    expect(completeProfileSchema.parse(base).acceptedLegal).toBeUndefined();
    expect(completeProfileSchema.parse({ ...base, acceptedLegal }).acceptedLegal).toEqual(
      acceptedLegal,
    );
    for (const bad of [true, {}, { terms: LEGAL_DOCS.terms }, { terms: '', privacy: '' }]) {
      expect(completeProfileSchema.safeParse({ ...base, acceptedLegal: bad }).success).toBe(false);
    }
  });

  it('the banner accepts terms and privacy only; the limits consent goes with the limits', () => {
    expect(acceptLegalSchema.safeParse({ doc: 'terms', version: 'v' }).success).toBe(true);
    expect(acceptLegalSchema.safeParse({ doc: 'limits', version: 'v' }).success).toBe(false);
    expect(updateMyLimitsSchema.parse({ limits: ['a', 'a'], consent: 'v' })).toEqual({
      limits: ['a'],
      consent: 'v',
    });
    expect(updateMyLimitsSchema.parse({ limits: [] }).consent).toBeUndefined();
  });
});
