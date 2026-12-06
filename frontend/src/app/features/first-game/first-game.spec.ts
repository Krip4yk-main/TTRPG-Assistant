import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import uk from '../../../assets/i18n/uk.json';
import { FirstGame } from './first-game';

describe('FirstGame (План 69)', () => {
  async function render() {
    await TestBed.configureTestingModule({
      imports: [FirstGame],
      providers: [provideRouter([]), provideTranslateService({ fallbackLang: 'uk' })],
    }).compileComponents();
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    const fixture = TestBed.createComponent(FirstGame);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('five parts in order, every text translated, and the way to beginner games', async () => {
    const el = await render();
    expect(el.querySelector('h1')!.textContent).toContain('Як проходить перша гра');
    expect([...el.querySelectorAll('[data-part]')].map((p) => p.getAttribute('data-part'))).toEqual(
      ['what', 'bring', 'length', 'gm', 'stop'],
    );
    expect(el.textContent).not.toMatch(/firstGame\./);
    const find = el.querySelector<HTMLAnchorElement>('.next a[href^="/games"]')!;
    expect(find.getAttribute('href')).toBe('/games?newcomers=1');
  });
});
