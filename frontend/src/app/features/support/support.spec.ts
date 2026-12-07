import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { TitleStrategy, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { SUPPORT_FORBIDDEN_WORDS } from '@nri/shared';
import uk from '../../../assets/i18n/uk.json';
import { routes } from '../../app.routes';
import { TranslatedTitleStrategy } from '../../core/i18n/translated-title.strategy';
import { SUPPORT_PAGE_URL } from '../../core/support/support';
import { Support } from './support';

const URL = 'https://example.test/base-page';

describe('Support (План 71)', () => {
  function setup(url: string | null) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        provideTranslateService({ fallbackLang: 'uk' }),
        { provide: TitleStrategy, useExisting: TranslatedTitleStrategy },
        { provide: SUPPORT_PAGE_URL, useValue: url },
      ],
    });
    TestBed.inject(TranslateService).setTranslation('uk', uk);
    TestBed.inject(TranslateService).use('uk');
  }

  async function open() {
    const harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl('/support', Support);
    await new Promise((r) => setTimeout(r, 0));
    harness.detectChanges();
    return { page, el: harness.routeNativeElement! };
  }

  it('/support is a lazy public page; the button opens the Base page in a new tab', async () => {
    setup(URL);
    const route = routes.find((r) => r.path === 'support')!;
    expect(route.loadComponent).toBeDefined();
    expect(route.canActivate).toBeUndefined();
    const { page, el } = await open();
    expect(page).toBeInstanceOf(Support);
    expect(el.querySelector('h1')!.textContent).toContain('Підтримати проєкт');
    expect(TestBed.inject(Title).getTitle()).toBe('Підтримати проєкт — НРІ Асистент');
    const a = el.querySelector<HTMLAnchorElement>('a.support-button')!;
    expect(a.href).toBe(URL);
    expect(a.target).toBe('_blank');
    expect(a.rel).toContain('noopener');
    expect(el.querySelector('.not-ready')).toBeNull();
  });

  it('without the Base link the page does not exist yet (Сторінку не знайдено)', async () => {
    setup(null);
    const harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl('/support');
    await new Promise((r) => setTimeout(r, 0));
    harness.detectChanges();
    expect(page).not.toBeInstanceOf(Support);
    expect(harness.routeNativeElement!.querySelector('a.support-button')).toBeNull();
  });

  it('support texts avoid charity / pledge wording', () => {
    const texts = JSON.stringify([
      uk.support,
      uk.shell.support,
      uk.about.support,
      uk.titles.support,
    ]).toLowerCase();
    for (const w of SUPPORT_FORBIDDEN_WORDS) expect(texts).not.toContain(w);
  });
});
