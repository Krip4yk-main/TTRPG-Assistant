import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import uk from '../../../assets/i18n/uk.json';
import { runtimeConfig } from '../../../environments/runtime-config';
import { legalSpans } from '../legal/legal-text';
import { Updates } from './updates';
import { UPDATES } from './updates.uk';

describe('Updates', () => {
  it('перший запис — про теперішню версію (нова версія в VERSION — новий запис)', () => {
    expect(runtimeConfig.version.split('.').slice(0, 2).join('.')).toBe(UPDATES[0]!.version);
  });

  it('усі версії від 1.0 підряд, дати не зростають донизу', () => {
    expect(UPDATES.map((u) => u.version)).toEqual(
      UPDATES.map((_, i) => `1.${UPDATES.length - 1 - i}`),
    );
    const dates = UPDATES.map((u) => u.date);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it('розмітка рядків розібрана повністю', () => {
    for (const s of UPDATES.flatMap((u) => u.items).flatMap(legalSpans)) {
      expect(s.text).not.toMatch(/[[\]*]/);
    }
  });

  it('показує версії, дати й посилання', async () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideTranslateService({ fallbackLang: 'uk' })],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    const fixture = TestBed.createComponent(Updates);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')!.textContent).toBe('Що нового');
    expect(el.querySelectorAll('article')).toHaveLength(UPDATES.length);
    const first = [...el.querySelectorAll('article')].at(-1)!;
    expect(first.textContent).toContain('Версія 1.0');
    expect(first.textContent).toContain('9 грудня 2026');
    expect(el.querySelector('a[href="/newcomers/after-bg3"]')).not.toBeNull();
  });
});
