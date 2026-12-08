import { Component, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import uk from '../../../assets/i18n/uk.json';
import { CHAPTER_SECTIONS, FAQ_KEYS, NEWCOMER_CHAPTERS } from './newcomers-chapters';
import { NewcomersChapter } from './newcomers-chapter/newcomers-chapter';
import { NewcomersFaq } from './newcomers-faq/newcomers-faq';
import { NewcomersOverview } from './newcomers-overview/newcomers-overview';
import { chapterIndex, NewcomersShell } from './newcomers-shell/newcomers-shell';

/* eslint-disable-next-line no-restricted-syntax -- порожня сторінка-заглушка лише для тестів маршрутів */
@Component({ template: '<p class="stub">stub</p>' })
class Stub {}

describe('«Новачку» (План 73)', () => {
  function setup() {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: 'newcomers',

            children: NEWCOMER_CHAPTERS.map((c) => ({ path: c.path, component: Stub })),
          },
        ]),
        provideTranslateService({ fallbackLang: 'uk' }),
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
  }

  async function render<T>(cmp: Type<T>, inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(cmp);
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('chapterIndex: path, query and unknown paths', () => {
    expect(chapterIndex('/newcomers')).toBe(0);
    expect(chapterIndex('/newcomers/faq?x=1#a')).toBe(NEWCOMER_CHAPTERS.length - 1);
    expect(chapterIndex('/newcomers/first-game')).toBe(3);
    expect(chapterIndex('/newcomers/nope')).toBe(0);
  });

  it('shell: tabs for every chapter, current one marked, prev/next around it', async () => {
    setup();
    await TestBed.inject(Router).navigateByUrl('/newcomers/first-game');
    const fixture = TestBed.createComponent(NewcomersShell);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const tabs = [...el.querySelectorAll<HTMLAnchorElement>('.chapters a')];
    expect(tabs.map((a) => a.getAttribute('href'))).toEqual([
      '/newcomers',
      '/newcomers/what-is',
      '/newcomers/after-bg3',
      '/newcomers/first-game',
      '/newcomers/on-site',
      '/newcomers/faq',
    ]);
    expect(el.querySelector('[aria-current="page"]')!.getAttribute('data-chapter')).toBe(
      'firstGame',
    );
    expect(el.querySelector('.pager .prev')!.getAttribute('href')).toBe('/newcomers/after-bg3');
    expect(el.querySelector('.pager .next')!.textContent).toContain('Як знайти гру тут');
    expect(el.textContent).not.toMatch(/newcomers\./);
  });

  it('overview: three paths by experience, quick steps, every chapter listed', async () => {
    setup();
    const el = await render(NewcomersOverview);
    expect(el.querySelector('h1')!.textContent).toContain('Новачку');
    const paths = [...el.querySelectorAll('[data-path]')];
    expect(paths.map((p) => p.getAttribute('href'))).toEqual([
      '/newcomers/what-is',
      '/newcomers/first-game',
      '/newcomers/after-bg3',
    ]);
    expect(el.querySelectorAll('.quick li').length).toBe(3);
    expect(el.querySelector('.quick a')!.getAttribute('href')).toBe('/games?newcomers=1');
    expect(el.querySelectorAll('.all [data-chapter]').length).toBe(NEWCOMER_CHAPTERS.length - 1);
    expect(el.textContent).not.toMatch(/newcomers\./);
  });

  for (const chapter of Object.keys(CHAPTER_SECTIONS) as (keyof typeof CHAPTER_SECTIONS)[]) {
    it(`chapter ${chapter}: every part translated, lists filled, long parts folded`, async () => {
      setup();
      const el = await render(NewcomersChapter, { chapter });
      expect(
        [...el.querySelectorAll('[data-part]')].map((p) => p.getAttribute('data-part')),
      ).toEqual(CHAPTER_SECTIONS[chapter].map((s) => s.key));
      for (const s of CHAPTER_SECTIONS[chapter]) {
        const part = el.querySelector(`[data-part="${s.key}"]`)!;
        if (s.kind === 'list') expect(part.querySelectorAll('li').length).toBeGreaterThan(1);
        expect(!!part.querySelector('details:not([open])')).toBe(!!s.more);
        expect(part.querySelectorAll('.links a').length).toBe(s.links?.length ?? 0);
      }
      expect(el.textContent).not.toMatch(/newcomers\./);
    });
  }

  it('faq: folded answers and FAQPage markup in <head> only while open', async () => {
    setup();
    const fixture = TestBed.createComponent(NewcomersFaq);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('details.item:not([open])').length).toBe(FAQ_KEYS.length);
    const ld = document.getElementById('nri-newcomers-faq-ld')!;
    const data = JSON.parse(ld.textContent!);
    expect(data['@type']).toBe('FAQPage');
    expect(data.mainEntity).toHaveLength(FAQ_KEYS.length);
    expect(data.mainEntity[0].name).toBe('Чи треба знати правила?');
    expect(el.textContent).not.toMatch(/newcomers\./);
    fixture.destroy();
    expect(document.getElementById('nri-newcomers-faq-ld')).toBeNull();
  });
});
