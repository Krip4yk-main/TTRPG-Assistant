import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import { TEXT_CHECK_MAX, type MeDto } from '@nri/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { SocketService } from '../../core/realtime/socket.service';
import { TEXT_CHECK_DELAY_MS, TextCheck } from './text-check';

@Component({
  imports: [TextCheck],
  templateUrl: './text-check.spec.html',
})
class Host {
  readonly text = signal('початковий');
  readonly scope = signal<'public' | 'private'>('private');
}

const me = { id: 7, publicId: 'abcdefghjk', role: 'user', status: 'active' } as MeDto;

describe('TextCheck', () => {
  let fixture: ComponentFixture<Host>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const flush = async () => {
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  const type = (text: string) => {
    fixture.componentInstance.text.set(text);
    fixture.detectChanges();
  };
  const pause = async () => {
    await vi.advanceTimersByTimeAsync(TEXT_CHECK_DELAY_MS);
  };
  const answer = async (suspect: boolean) => {
    const req = http.expectOne('/api/text-check');
    req.flush({ suspect });
    await flush();
    return req.request.body as { text: string };
  };
  const warning = () => el.querySelector('.warning');

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        {
          provide: SocketService,
          useValue: { connect: vi.fn(), disconnect: vi.fn(), sessionLost$: new Subject() },
        },
      ],
    });
    TestBed.inject(AuthStore).setMe(me);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(Host);
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  it('початковий текст не перевіряє; введений — раз після паузи, а не на кожне натискання', async () => {
    await pause();
    http.expectNone('/api/text-check');
    type('а');
    await vi.advanceTimersByTimeAsync(TEXT_CHECK_DELAY_MS - 100);
    type('аб');
    await vi.advanceTimersByTimeAsync(TEXT_CHECK_DELAY_MS - 100);
    http.expectNone('/api/text-check');
    type('абв');
    await pause();
    expect(await answer(true)).toEqual({ text: 'абв' });
    expect(warning()!.textContent).toContain('textAlerts.check.private');
    expect(el.querySelector('[role="status"]')).not.toBeNull();
  });

  it('публічна форма — свій текст; чистий текст — без попередження', async () => {
    fixture.componentInstance.scope.set('public');
    type('абв');
    await pause();
    await answer(true);
    expect(warning()!.textContent).toContain('textAlerts.check.public');
    type('інше');
    await pause();
    await answer(false);
    expect(warning()).toBeNull();
  });

  it('«Закрити» ховає для цього тексту й повертає фокус у поле; зміна — нова перевірка', async () => {
    document.body.append(el);
    type('абв');
    await pause();
    await answer(true);
    el.querySelector<HTMLButtonElement>('.close')!.click();
    fixture.detectChanges();
    expect(warning()).toBeNull();
    expect(document.activeElement).toBe(el.querySelector('textarea'));

    type('абвг');
    await pause();
    await answer(true);
    expect(warning()).not.toBeNull();
    // Знову закритий текст — без запиту.
    type('абв');
    await pause();
    await flush();
    http.expectNone('/api/text-check');
    expect(warning()).toBeNull();
  });

  it('застаріла відповідь не показується; порожнє поле — без попередження й запиту', async () => {
    type('перший');
    await pause();
    const stale = http.expectOne('/api/text-check');
    type('другий');
    stale.flush({ suspect: true });
    await flush();
    expect(warning()).toBeNull();
    await pause();
    await answer(true);
    type('   ');
    fixture.detectChanges();
    expect(warning()).toBeNull();
    await pause();
    http.expectNone('/api/text-check');
  });

  it('збій чи ліміт — мовчки; наступна зміна перевіряється знову', async () => {
    type('абв');
    await pause();
    http
      .expectOne('/api/text-check')
      .flush({ error: { code: 'RATE_LIMITED' } }, { status: 429, statusText: 'X' });
    await flush();
    expect(warning()).toBeNull();
    type('абвг');
    await pause();
    await answer(true);
    expect(warning()).not.toBeNull();
  });

  it('довгий текст обрізається до межі сервера', async () => {
    type('а'.repeat(TEXT_CHECK_MAX + 50));
    await pause();
    expect((await answer(false)).text).toHaveLength(TEXT_CHECK_MAX);
  });

  it('гість — без запитів; знищення скасовує відкладену перевірку', async () => {
    type('абв');
    fixture.destroy();
    await pause();
    http.expectNone('/api/text-check');

    TestBed.inject(AuthStore).setMe(null);
    const guest = TestBed.createComponent(Host);
    guest.detectChanges();
    guest.componentInstance.text.set('абв');
    guest.detectChanges();
    await pause();
    http.expectNone('/api/text-check');
  });
});
