import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { ReportPage } from './report-page';

describe('ReportPage', () => {
  async function open(page?: string) {
    await TestBed.configureTestingModule({
      imports: [ReportPage],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(ReportPage);
    if (page) fixture.componentRef.setInput('page', page);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const form = (fixture.componentInstance as unknown as { form: { patchValue(v: object): void } })
      .form;
    const send = async () => {
      el.querySelector('form')!.dispatchEvent(new Event('submit'));
      await new Promise((r) => setTimeout(r));
      fixture.detectChanges();
    };
    return { fixture, el, form, send, http: TestBed.inject(HttpTestingController) };
  }
  const filled = { reason: 'copyright', message: 'Це моя картинка', contact: 'a@b.example' };

  it('сторінка — зі шляху цього сайту; чужої адреси не підставляє', async () => {
    const { el } = await open('/games/7');
    expect(el.querySelector<HTMLInputElement>('[formControlName=pageUrl]')!.value).toBe(
      `${location.origin}/games/7`,
    );
    TestBed.resetTestingModule();
    const other = await open('//evil.example/x');
    expect(other.el.querySelector<HTMLInputElement>('[formControlName=pageUrl]')!.value).toBe('');
  });

  it('порожню не надсилає; надіслана — подяка замість форми', async () => {
    const { el, form, send, http } = await open('/games/7');
    await send();
    http.expectNone('/api/reports');
    form.patchValue(filled);
    await send();
    const req = http.expectOne('/api/reports');
    expect(req.request.body).toEqual({ ...filled, pageUrl: `${location.origin}/games/7` });
    req.flush({ ok: true });
    await new Promise((r) => setTimeout(r));
    TestBed.tick();
    expect(el.querySelector('.sent')).not.toBeNull();
    expect(el.querySelector('form')).toBeNull();
  });

  it('помилка лишає форму з текстом', async () => {
    const { el, form, send, http } = await open('/games/7');
    form.patchValue(filled);
    await send();
    http
      .expectOne('/api/reports')
      .flush({ error: { code: 'RATE_LIMITED' } }, { status: 429, statusText: 'x' });
    await new Promise((r) => setTimeout(r));
    TestBed.tick();
    expect(el.querySelector('[role=alert]')!.textContent).toContain('errors.RATE_LIMITED');
    expect(el.querySelector('form')).not.toBeNull();
  });
});
