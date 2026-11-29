import { TestBed } from '@angular/core/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import uk from '../../../assets/i18n/uk.json';
import { runtimeConfig } from '../../../environments/runtime-config';
import { About } from './about';

describe('About', () => {
  it('ends with the service version', async () => {
    await TestBed.configureTestingModule({
      imports: [About],
      providers: [provideTranslateService({ fallbackLang: 'uk' })],
    }).compileComponents();
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    const fixture = TestBed.createComponent(About);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const last = el.querySelector('section')!.lastElementChild!;
    expect(last.textContent!.trim()).toBe(`Версія ${runtimeConfig.version}`);
  });
});
