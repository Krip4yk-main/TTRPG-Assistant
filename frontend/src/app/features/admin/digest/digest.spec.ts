import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideTranslateService } from '@ngx-translate/core';
import type { WeeklyDigestDto } from '@nri/shared';
import { AdminDigest } from './digest';

const digest: WeeklyDigestDto = {
  from: '2026-12-11T10:00:00.000Z',
  to: '2026-12-18T10:00:00.000Z',
  count: 1,
  text: 'Відкриті ігри на тиждень\n\n• Гра — D&D 5e\nhttps://x.example/games/1?utm_source=digest',
};

describe('AdminDigest', () => {
  let fixture: ComponentFixture<AdminDigest>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideTranslateService()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminDigest);
    el = fixture.nativeElement;
    await settle();
  });
  afterEach(() => {
    http.verify();
    vi.unstubAllGlobals();
  });

  it('asks the server only on the button, shows the count and the text', async () => {
    expect(el.querySelector('textarea')).toBeNull();
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http.expectOne('/api/admin/digest').flush(digest);
    await settle();
    expect(el.querySelector('textarea')!.value).toBe(digest.text);
    expect(el.querySelector('h2')!.textContent).toContain('admin.digest.count');
    expect(el.querySelector('button.make')!.textContent).toContain('admin.digest.remake');
  });

  it('copies the text and says so', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http.expectOne('/api/admin/digest').flush(digest);
    await settle();
    el.querySelector<HTMLButtonElement>('button.copy')!.click();
    await settle();
    expect(writeText).toHaveBeenCalledWith(digest.text);
    expect(el.querySelector('.nri-notice')!.textContent).toContain('admin.digest.copied');
  });

  it('a failed request says why and keeps the button', async () => {
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http
      .expectOne('/api/admin/digest')
      .flush({ error: { code: 'X' } }, { status: 500, statusText: 'x' });
    await settle();
    expect(el.querySelector('[role="alert"]')!.textContent).toContain('admin.digest.failed');
    expect(el.querySelector<HTMLButtonElement>('button.make')!.disabled).toBe(false);
  });
});
