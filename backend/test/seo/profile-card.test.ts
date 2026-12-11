import { describe, expect, it } from 'vitest';
import type { PublicProfileDto } from '@nri/shared';
import { profileCard, profileCardSvg } from '../../src/seo/profile-card.js';

const profile = (patch: Partial<PublicProfileDto> = {}): PublicProfileDto =>
  ({
    publicId: 'abc',
    status: 'active',
    nickname: 'Майстер',
    ratings: { gm: null, playerFromGm: null, playerFromPlayer: null },
    ...patch,
  }) as PublicProfileDto;

describe('profile card', () => {
  it('rating with one decimal, newcomers, recruiting; only what a guest sees', () => {
    const c = profileCard(
      profile({
        city: 'Львів',
        welcomesNewcomers: true,
        gamesAsGm: [{ id: 1, status: 'recruiting' } as never],
        ratings: {
          gm: { overall: 4.56, units: 9, criteria: {} },
          playerFromGm: null,
          playerFromPlayer: null,
        },
      }),
    );
    expect(c.facts).toEqual(['Місто: Львів', 'Веде настільні рольові ігри']);
    expect(c.chips).toEqual(['Рейтинг майстра 4,6', 'Радий новачкам', 'Набирає гравців']);
    const bare = profileCard(profile({ nickname: null }));
    expect(bare.nickname).toBe('Профіль');
    expect(bare.facts).toEqual(['Грає в настільні рольові ігри']);
    expect(bare.chips).toEqual([]);
  });

  it('escapes the nickname', () => {
    const svg = profileCardSvg(
      profileCard(profile({ nickname: '<image href="x"/>' })),
      'nri.example',
    );
    expect(svg).not.toContain('<image');
    expect(svg).toContain('&lt;image');
  });
});
