import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { ACHIEVEMENTS } from '@nri/shared';
import uk from '../../../../assets/i18n/uk.json';
import { achievementText } from '../../../core/achievements/achievement-view';
import { AchievementCard } from './achievement-card';

describe('AchievementCard', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideTranslateService()] }));
  function card(inputs: Record<string, unknown>) {
    const f = TestBed.createComponent(AchievementCard);
    for (const [k, v] of Object.entries(inputs)) f.componentRef.setInput(k, v);
    f.detectChanges();
    return f.nativeElement as HTMLElement;
  }

  it('earned: date and rarity, no progress', () => {
    const el = card({
      key: 'sessions_10',
      earned: { key: 'sessions_10', earnedAt: '2026-03-01T10:00:00.000Z', rarity: 4.5 },
    });
    expect(el.querySelector('.nri-mark')!.classList).not.toContain('locked');
    expect(el.textContent).toContain('achievements.earnedAt');
    expect(el.querySelector('.rarity')).not.toBeNull();
    expect(el.querySelector('[role=progressbar]')).toBeNull();
  });

  it('ahead: progress with numbers for readers; a single-step one has no bar', () => {
    const bar = card({ key: 'sessions_10', have: 4 }).querySelector('[role=progressbar]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('4');
    expect(bar.getAttribute('aria-valuemax')).toBe('10');
    expect(card({ key: 'both_sides' }).querySelector('[role=progressbar]')).toBeNull();
  });

  it('limited: places left instead of a bar; earned — no places line', () => {
    const el = card({ key: 'pioneer_player', left: 7 });
    expect(el.querySelector('.places')!.textContent).toContain('achievements.placesLeft');
    expect(el.querySelector('[role=progressbar]')).toBeNull();
    const got = card({
      key: 'pioneer_player',
      left: 7,
      earned: { key: 'pioneer_player', earnedAt: '2026-12-01T10:00:00.000Z' },
    });
    expect(got.querySelector('.places')).toBeNull();
    expect(card({ key: 'both_sides' }).querySelector('.places')).toBeNull();
  });

  it('hidden: neither the name nor the picture', () => {
    const el = card({ key: null });
    expect(el.textContent).toContain('achievements.hiddenName');
    expect(el.querySelector('.glyph')).toBeNull();
    expect(el.textContent).toContain('?');
  });

  it('years: one name, the number on the mark', () => {
    const el = card({
      key: 'years_3',
      earned: { key: 'years_3', earnedAt: '2026-01-01T00:00:00Z' },
    });
    expect(el.querySelector('.number')!.textContent).toBe('3');
    expect(el.querySelector('.name')!.textContent).toContain('achievements.names.years');
  });

  it('every achievement has a name and a hint', () => {
    const dict = uk.achievements as unknown as Record<'names' | 'hints', Record<string, string>>;
    for (const a of ACHIEVEMENTS) {
      const id = achievementText(a.key).nameKey.split('.').pop()!;
      expect(dict.names[id], a.key).toBeTruthy();
      expect(dict.hints[id], a.key).toBeTruthy();
    }
  });
});
