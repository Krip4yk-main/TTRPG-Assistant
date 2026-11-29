import { TestBed } from '@angular/core/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { isAppVersion } from '@nri/shared';
import uk from '../../../assets/i18n/uk.json';
import { runtimeConfig } from '../../../environments/runtime-config';
import { AppVersion } from './app-version';

describe('AppVersion', () => {
  async function create(version?: string) {
    await TestBed.configureTestingModule({
      imports: [AppVersion],
      providers: [provideTranslateService({ fallbackLang: 'uk' })],
    }).compileComponents();
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    const fixture = TestBed.createComponent(AppVersion);
    if (version) fixture.componentRef.setInput('version', version);
    fixture.detectChanges();
    await fixture.whenStable();
    return (fixture.nativeElement as HTMLElement).querySelector('span')!;
  }

  it('shows v{version} with a spoken name', async () => {
    const el = await create('0.31.4-beta');
    expect(el.textContent).toBe('v0.31.4-beta');
    expect(el.getAttribute('aria-label')).toBe('Версія 0.31.4-beta');
  });

  it('takes the version of the build by default', async () => {
    expect(isAppVersion(runtimeConfig.version)).toBe(true);
    expect((await create()).textContent).toBe(`v${runtimeConfig.version}`);
  });
});
