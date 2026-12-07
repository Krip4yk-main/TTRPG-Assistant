import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import uk from '../../../assets/i18n/uk.json';
import { SUPPORT_PAGE_URL, SupportNudgeStore } from '../../core/support/support';
import { SupportNudge } from './support-nudge';

const KEY = 'nri.support.hiddenUntil';
const DAY = 86_400_000;

describe('SupportNudge (План 71)', () => {
  beforeEach(() => localStorage.removeItem(KEY));
  afterEach(() => localStorage.removeItem(KEY));

  function create(mode: 'game' | 'quiet', url: string | null = 'https://example.test/b') {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'uk' }),
        { provide: SUPPORT_PAGE_URL, useValue: url },
      ],
    });
    TestBed.inject(TranslateService).setTranslation('uk', uk);
    TestBed.inject(TranslateService).use('uk');
    const f: ComponentFixture<SupportNudge> = TestBed.createComponent(SupportNudge);
    f.componentRef.setInput('mode', mode);
    f.detectChanges();
    return f;
  }

  it('game mode: links to /support; «Сховати» hides it', () => {
    const f = create('game');
    const el: HTMLElement = f.nativeElement;
    expect(el.textContent).toContain('Сподобалась гра?');
    expect(el.querySelector('a.support-link')!.getAttribute('href')).toBe('/support');
    el.querySelector<HTMLButtonElement>('.support-hide')!.click();
    f.detectChanges();
    expect(el.querySelector('.support-nudge')).toBeNull();
    const until = Number(localStorage.getItem(KEY));
    expect(until - Date.now()).toBeGreaterThan(29 * DAY);
    expect(until - Date.now()).toBeLessThanOrEqual(30 * DAY);
  });

  it('quiet mode: always shown, without «Сховати»', () => {
    localStorage.setItem(KEY, String(Date.now() + DAY));
    const el: HTMLElement = create('quiet').nativeElement;
    expect(el.querySelector('.support-nudge')).not.toBeNull();
    expect(el.querySelector('.support-hide')).toBeNull();
  });

  it('nothing at all without the Base link', () => {
    expect(create('game', null).nativeElement.querySelector('.support-nudge')).toBeNull();
  });

  it('hidden only until the 30 days pass; a broken record shows it', () => {
    localStorage.setItem(KEY, String(Date.now() + DAY));
    const store = TestBed.inject(SupportNudgeStore);
    expect(store.hidden()).toBe(true);
    expect(store.hidden(Date.now() + 2 * DAY)).toBe(false);
    TestBed.resetTestingModule();
    localStorage.setItem(KEY, 'not-a-date');
    expect(TestBed.inject(SupportNudgeStore).hidden()).toBe(false);
  });
});
