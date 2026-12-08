import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import type { ReplacementStatusDto } from '@nri/shared';
import uk from '../../../../assets/i18n/uk.json';
import { ReplacementCall } from './replacement-call';

describe('ReplacementCall (План 74)', () => {
  async function render(status: ReplacementStatusDto) {
    TestBed.configureTestingModule({
      imports: [ReplacementCall],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService({ fallbackLang: 'uk' }),
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(ReplacementCall);
    fixture.componentRef.setInput('sessionId', 5);
    fixture.detectChanges();
    await Promise.resolve();
    http.expectOne('/api/sessions/5/replacement').flush(status);
    await fixture.whenStable();
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement, http, fixture };
  }

  it('available: button with the explanation; a call shows how many were invited', async () => {
    const { el, http, fixture } = await render({ available: true, block: null, call: null });
    const btn = el.querySelector<HTMLButtonElement>('button.call')!;
    expect(btn.textContent).toContain('Покликати на заміну');
    expect(el.textContent).toContain('до 10 людям');
    btn.click();
    const req = http.expectOne('/api/sessions/5/replacement');
    expect(req.request.method).toBe('POST');
    req.flush({
      invited: 3,
      status: {
        available: false,
        block: 'called',
        call: { at: '2026-12-08T10:00:00Z', invited: 3 },
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('button.call')).toBeNull();
    expect(el.querySelector('[data-result="called"]')!.textContent).toContain(
      'Покликано на заміну: 3',
    );
  });

  it('nobody found: a note, the button stays', async () => {
    const { el, http, fixture } = await render({ available: true, block: null, call: null });
    el.querySelector<HTMLButtonElement>('button.call')!.click();
    http
      .expectOne('/api/sessions/5/replacement')
      .flush({ invited: 0, status: { available: true, block: null, call: null } });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('[data-result="none"]')).not.toBeNull();
    expect(el.querySelector('button.call')).not.toBeNull();
  });

  it('not available (no gap): nothing shown', async () => {
    const { el } = await render({ available: false, block: 'no_gap', call: null });
    expect(el.textContent!.trim()).toBe('');
  });
});
