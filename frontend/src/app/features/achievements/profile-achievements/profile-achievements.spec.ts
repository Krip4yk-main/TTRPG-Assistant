import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { ProfileAchievementsDto } from '@nri/shared';
import { ProfileAchievements } from './profile-achievements';

describe('ProfileAchievements', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({ providers: [provideTranslateService(), provideRouter([])] }),
  );
  function block(achievements: ProfileAchievementsDto, isMe = false) {
    const f = TestBed.createComponent(ProfileAchievements);
    f.componentRef.setInput('achievements', achievements);
    f.componentRef.setInput('publicId', 'abc');
    f.componentRef.setInput('isMe', isMe);
    f.detectChanges();
    return f.nativeElement as HTMLElement;
  }
  const one = { key: 'first_session', earnedAt: '2026-01-01T00:00:00Z', rarity: 12 };

  it('marks and a link to the full list; unknown keys are skipped', () => {
    const el = block({ pinned: [one, { ...one, key: 'from_the_future' }], total: 3 });
    expect(el.querySelectorAll('.marks li')).toHaveLength(1);
    expect(el.querySelector('a.all')!.getAttribute('href')).toBe('/users/abc/achievements');
    expect(el.querySelector('.hidden-mark')).toBeNull();
  });

  it('mine: the link to my page, even when empty; hidden is marked', () => {
    const el = block({ pinned: [], total: 0, hidden: true }, true);
    expect(el.querySelector('a.all')!.getAttribute('href')).toBe('/achievements');
    expect(el.textContent).toContain('achievements.empty');
    expect(el.textContent).toContain('achievements.hiddenMark');
  });

  it('someone without achievements: no link', () => {
    expect(block({ pinned: [], total: 0 }).querySelector('a.all')).toBeNull();
  });
});
