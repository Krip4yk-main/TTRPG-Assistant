import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import uk from '../../../assets/i18n/uk.json';
import { runtimeConfig } from '../../../environments/runtime-config';
import { PublicConfigStore } from '../../core/config/public-config.store';
import { About } from './about';

describe('About', () => {
  async function render() {
    await TestBed.configureTestingModule({
      imports: [About],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'uk' }),
      ],
    }).compileComponents();
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    const fixture = TestBed.createComponent(About);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture;
  }

  it('ends with the service version', async () => {
    const fixture = await render();
    const el = fixture.nativeElement as HTMLElement;
    const last = el.querySelector('section')!.lastElementChild!;
    expect(last.textContent!.trim()).toBe(`Версія ${runtimeConfig.version}`);
  });

  it('lists the project pages in social networks', async () => {
    const el = (await render()).nativeElement as HTMLElement;
    const links = [...el.querySelectorAll<HTMLAnchorElement>('.social a')];
    expect(links.map((a) => a.href)).toEqual([
      'https://www.instagram.com/ttrpg_assistant',
      'https://www.threads.com/@ttrpg_assistant',
      'https://www.tiktok.com/@ttrpg_assistant',
      'https://www.youtube.com/@ttrpg_assistant',
    ]);
    expect(links.every((a) => a.target === '_blank' && a.rel.includes('noopener'))).toBe(true);
    expect(el.textContent).not.toMatch(/about\./);
  });

  it('has no channel link until the config provides one', async () => {
    const fixture = await render();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('a[href^="https://t.me/nri"]'),
    ).toBe(null);
  });

  it('links the games channel when the config has it', async () => {
    const fixture = await render();
    const http = TestBed.inject(HttpTestingController);
    const loaded = TestBed.inject(PublicConfigStore).ensureLoaded();
    http.expectOne('/api/public-config').flush({
      telegramBotUsername: null,
      providers: { telegram: false, google: false, discord: false },
      gamesChannelEnabled: true,
      gamesChannelUrl: 'https://t.me/nri_games',
    });
    await loaded;
    fixture.detectChanges();
    const a = (fixture.nativeElement as HTMLElement).querySelector<HTMLAnchorElement>(
      'a[href="https://t.me/nri_games"]',
    )!;
    expect(a.textContent).toContain('Нові НРІ-ігри');
    expect(a.rel).toContain('noopener');
    expect(a.target).toBe('_blank');
  });
});
