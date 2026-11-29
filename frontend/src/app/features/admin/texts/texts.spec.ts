import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type { AdminTextAlertDto, MeDto } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { AdminTexts } from './texts';

const me = { id: 1, publicId: 'abcdefghjk', role: 'moderator', status: 'active' } as MeDto;
const author = { publicId: 'user000001', nickname: 'Ярема', role: 'user' as const };

const alert = (id: number, over: Partial<AdminTextAlertDto> = {}): AdminTextAlertDto => ({
  id,
  source: 'game',
  field: 'description',
  author,
  game: { id: 5, title: 'Туман' },
  text: 'Знімок тексту',
  reasons: [
    { category: 'russian', match: 'аа' },
    { category: 'russian', match: 'бб' },
  ],
  erased: false,
  own: false,
  userFalseAt: null,
  state: 'open',
  decidedBy: null,
  decidedAt: null,
  supersededAt: null,
  createdAt: '2026-11-24T10:00:00.000Z',
  ...over,
});

describe('AdminTexts', () => {
  let fixture: ComponentFixture<AdminTexts>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const listReq = (state: 'open' | 'history') =>
    http.expectOne(
      (r) => r.url === '/api/admin/text-alerts' && r.params.get('state') === state,
      `list ${state}`,
    );
  const row = (id: number) => el.querySelector<HTMLElement>(`[data-alert="${id}"]`)!;
  const actions = (id: number) =>
    [...row(id).querySelectorAll<HTMLElement>('[data-action]')].map((b) => b.dataset['action']);
  const act = async (id: number, action: string) => {
    row(id).querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!.click();
    await settle();
    return http.expectOne(`/api/admin/text-alerts/${id}`);
  };
  async function open(items: AdminTextAlertDto[]) {
    listReq('open').flush({ items, nextCursor: null });
    await settle();
  }
  async function history(items: AdminTextAlertDto[]) {
    await open([]);
    el.querySelectorAll<HTMLButtonElement>('mat-button-toggle button')[1]!.click();
    await settle();
    listReq('history').flush({ items, nextCursor: null });
    await settle();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AdminTexts],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(),
            disconnect: vi.fn(),
            on: () => new Subject(),
            connected$: new Subject(),
            sessionLost$: new Subject(),
          },
        },
      ],
    }).compileComponents();
    TestBed.inject(AuthStore).setMe(me);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminTexts);
    el = fixture.nativeElement as HTMLElement;
    await settle();
  });

  afterEach(() => http.verify());

  it('картка: поле, знімок, причини словами, автор, посилання на вміст, позначка автора', async () => {
    await open([
      alert(1, { userFalseAt: '2026-11-25T10:00:00.000Z' }),
      alert(2, { source: 'nickname', field: 'nickname', game: null }),
    ]);
    const r = row(1);
    expect(r.querySelector('h2')!.textContent).toContain('textAlerts.fields.description');
    expect(r.querySelector('.snapshot')!.textContent).toBe('Знімок тексту');
    expect(r.querySelector('[data-action="handled"]')!.getAttribute('aria-label')).toBe(
      'admin.texts.actions.handled: textAlerts.fields.description, Ярема',
    );
    expect(r.querySelector('.reasons')!.textContent).toContain(
      'admin.texts.reasons.russian: «аа», «бб»',
    );
    expect(r.querySelector('.author a')!.getAttribute('href')).toBe('/admin/users/user000001');
    expect(r.querySelector('.where a')!.getAttribute('href')).toBe('/games/5');
    expect(r.querySelector('.user-mark')!.textContent).toContain('admin.texts.userFalse');
    expect(row(2).querySelector('.where a')!.getAttribute('href')).toBe('/users/user000001');
    expect(row(2).querySelector('.user-mark')!.textContent).toContain('admin.texts.userNone');
    expect(actions(1)).toEqual(['false_alarm', 'handled']);
  });

  it('слова, що спрацювали, виділено; розмітка знімка — лише текст', async () => {
    const text = 'Перший <b>аа</b>\n  другий ббб';
    await open([alert(1, { text })]);
    const snapshot = row(1).querySelector('.snapshot')!;
    expect(snapshot.textContent).toBe(text);
    expect([...snapshot.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['аа']);
    expect(snapshot.querySelector('b')).toBeNull();
  });

  it('«Хибна тривога» прибирає з відкритих, фокус — на повідомлення', async () => {
    await open([alert(1), alert(2)]);
    document.body.append(el);
    const req = await act(1, 'false_alarm');
    expect(req.request.body).toEqual({ action: 'false_alarm' });
    req.flush(alert(1, { state: 'false_alarm' }));
    await settle();
    expect(row(1)).toBeNull();
    expect(row(2)).not.toBeNull();
    expect(el.querySelector('.notice-area')!.textContent).toContain('admin.texts.done.false_alarm');
    expect(document.activeElement).toBe(el.querySelector('.notice-area'));
  });

  it('історія: «Повернути» знімає позначку; хто й коли позначив видно', async () => {
    await history([
      alert(1, { state: 'handled', decidedBy: author, decidedAt: '2026-11-25T10:00:00.000Z' }),
    ]);
    expect(row(1).querySelector('.decided a')!.textContent).toContain('Ярема');
    expect(actions(1)).toEqual(['reopen']);
    (await act(1, 'reopen')).flush(alert(1));
    await settle();
    expect(el.querySelector('.notice-area')!.textContent).toContain('admin.texts.done.reopen');
  });

  it('без дій: власна, змінена й стерта; прихований текст відгуку пояснено', async () => {
    await history([
      alert(1, { own: true }),
      alert(2, { supersededAt: '2026-11-25T10:00:00.000Z' }),
      alert(3, { erased: true, author: null, text: '', reasons: [], game: null }),
      alert(4, { source: 'rating', field: 'comment', text: '', reasons: [] }),
    ]);
    for (const id of [1, 2, 3]) expect(actions(id)).toEqual([]);
    const statuses = [1, 2, 3].map((id) =>
      row(id).querySelector('.status')!.textContent.replace('admin.texts.state.', '').trim(),
    );
    expect(statuses).toEqual(['open', 'superseded', 'erased']);
    expect(row(1).querySelector('.own')).not.toBeNull();
    expect(row(2).querySelector('.superseded')).not.toBeNull();
    expect(row(3).querySelector('.erased')).not.toBeNull();
    expect(row(3).querySelector('.author')!.textContent).toContain('admin.texts.erasedAuthor');
    expect(row(4).querySelector('.hidden-text')).not.toBeNull();
    expect(row(4).querySelector('.reasons')).toBeNull();
  });

  it('409: хтось випередив — пояснення й перечитування', async () => {
    await open([alert(1)]);
    (await act(1, 'handled')).flush(
      { error: { code: 'TEXT_ALERT_RESOLVED' } },
      { status: 409, statusText: 'X' },
    );
    await settle();
    listReq('open').flush({ items: [], nextCursor: null });
    await settle();
    expect(el.querySelector('.notice-area')!.textContent).toContain('errors.TEXT_ALERT_RESOLVED');
    expect(row(1)).toBeNull();
  });

  it('відмова прав — пояснення, список на місці', async () => {
    await open([alert(1)]);
    (await act(1, 'handled')).flush(
      { error: { code: 'MODERATION_FORBIDDEN' } },
      { status: 403, statusText: 'X' },
    );
    await settle();
    expect(el.querySelector('.notice-area')!.textContent).toContain('errors.MODERATION_FORBIDDEN');
    expect(actions(1)).toEqual(['false_alarm', 'handled']);
  });
});
