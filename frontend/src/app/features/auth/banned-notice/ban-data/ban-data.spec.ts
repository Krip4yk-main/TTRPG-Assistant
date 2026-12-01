import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import type { BanDataDto } from '@nri/shared';
import { of } from 'rxjs';
import uk from '../../../../../assets/i18n/uk.json';
import { BanData } from './ban-data';

const URL = '/api/appeals/data';
const dto = (over: Partial<BanDataDto> = {}): BanDataDto => ({
  permanent: false,
  endsAt: '2026-12-10T10:00:00.000Z',
  wipeAt: null,
  wipePaused: false,
  actions: ['delete', 'erase'],
  ...over,
});

describe('BanData', () => {
  let fixture: ComponentFixture<BanData>;
  let http: HttpTestingController;
  const open = vi.fn();
  const el = () => fixture.nativeElement as HTMLElement;
  const btn = (cls: string) => el().querySelector<HTMLButtonElement>(`button.${cls}`);
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  };

  async function create(confirm = true) {
    open.mockReset().mockReturnValue({ afterClosed: () => of(confirm) });
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService({ fallbackLang: 'uk' }),
        { provide: MatDialog, useValue: { open } },
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(BanData);
    document.body.appendChild(el());
    await settle();
  }
  const answer = async (d: BanDataDto) => {
    http.expectOne(URL).flush(d);
    await settle();
  };

  afterEach(() => {
    http.verify();
    el().remove();
  });

  it('немає дозволу (404, зокрема старий сервер) — блоку немає', async () => {
    await create();
    http.expectOne(URL).flush(null, { status: 404, statusText: 'X' });
    await settle();
    expect(el().textContent!.trim()).toBe('');
  });

  it('збій — повтор лише за кнопкою', async () => {
    await create();
    http.expectOne(URL).flush(null, { status: 503, statusText: 'X' });
    await settle();
    expect(el().querySelector('[role=alert]')).not.toBeNull();
    el().querySelector('button')!.click();
    await settle();
    await answer(dto());
    expect(btn('erase')).not.toBeNull();
  });

  it('тимчасовий бан: кінець і обидві дії', async () => {
    await create();
    await answer(dto());
    expect(el().querySelector('.term')!.textContent).toContain('10 грудня 2026');
    expect([btn('delete'), btn('erase')].every(Boolean)).toBe(true);
  });

  it('постійний: дата стирання, лише «Стерти назавжди»', async () => {
    await create();
    await answer(
      dto({
        permanent: true,
        endsAt: null,
        wipeAt: '2026-12-29T10:00:00.000Z',
        actions: ['erase'],
      }),
    );
    expect(el().querySelector('.term')!.textContent).toContain('не раніше ніж 29 грудня 2026');
    expect(btn('delete')).toBeNull();
  });

  it.each([
    [true, 'призупинено'],
    [false, 'ще не визначено'],
  ])('постійний без дати (пауза %s)', async (wipePaused, text) => {
    await create();
    await answer(dto({ permanent: true, endsAt: null, wipePaused, actions: ['erase'] }));
    expect(el().querySelector('.term')!.textContent).toContain(text);
  });

  it('без доступних дій — лише строк', async () => {
    await create();
    await answer(dto({ actions: [] }));
    expect([btn('delete'), btn('erase')]).toEqual([null, null]);
  });

  it('видалення: підтвердження про блокування, запит, підсумок у фокусі', async () => {
    await create();
    await answer(dto());
    btn('delete')!.click();
    await settle();
    expect(open.mock.calls[0]![1].data).toMatchObject({ banned: true });
    const req = http.expectOne(URL);
    expect(req.request.body).toEqual({ action: 'delete', confirm: true });
    req.flush(null);
    await settle();
    const result = el().querySelector('.result')!;
    expect(result.textContent).toContain('Акаунт деактивовано');
    expect(document.activeElement).toBe(result);
    expect(btn('erase')).toBeNull();
  });

  it('стирання: слово замість ніка; подія для екрана', async () => {
    await create();
    const erased = vi.fn();
    fixture.componentInstance.erased.subscribe(erased);
    await answer(dto());
    btn('erase')!.click();
    await settle();
    expect(open.mock.calls[0]![1].data).toMatchObject({
      nickname: null,
      alreadyDeleted: true,
      banned: true,
    });
    http.expectOne(URL).flush(null);
    await settle();
    expect(erased).toHaveBeenCalled();
  });

  it('скасовано в діалозі — без запиту', async () => {
    await create(false);
    await answer(dto());
    btn('erase')!.click();
    await settle();
    http.expectNone(URL);
  });

  it.each([
    [404, 'NOT_FOUND', 'завершився'],
    [403, 'FORBIDDEN', 'недоступна'],
    [429, 'RATE_LIMITED', uk.errors.RATE_LIMITED],
    [500, 'UNKNOWN', 'Не вдалося'],
  ])('помилка дії %i', async (status, code, text) => {
    await create();
    await answer(dto());
    btn('delete')!.click();
    await settle();
    http.expectOne(URL).flush({ error: { code } }, { status, statusText: 'X' });
    await settle();
    expect(el().textContent).toContain(text);
  });

  it('спільний пристрій: дозвіл прибирається', async () => {
    await create();
    await answer(dto());
    btn('forget')!.click();
    const req = http.expectOne(URL);
    expect(req.request.method).toBe('DELETE');
    req.flush(null);
    await settle();
    expect(btn('erase')).toBeNull();
    expect(el().textContent).toContain('завершився');
  });
});
