import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslateService } from '@ngx-translate/core';
import {
  ADMIN_USER_ROLE_FILTERS,
  ADMIN_USER_SORTS,
  ADMIN_USER_STATE_FILTERS,
  ADMIN_USER_TELEGRAM_FILTERS,
  type AdminUserListItemDto,
} from '@nri/shared';
import { Subject } from 'rxjs';
import { SocketService } from '../../../core/realtime/socket.service';
import { AdminUsers } from './users';

const user = (over: Partial<AdminUserListItemDto> = {}): AdminUserListItemDto => ({
  publicId: 'p1',
  nickname: 'Frodo',
  avatarUrl: null,
  role: 'user',
  status: 'active',
  isBanned: false,
  hasTelegram: true,
  createdAt: '2026-11-20T10:00:00.000Z',
  ...over,
});

describe('AdminUsers', () => {
  let harness: RouterTestingHarness;
  let http: HttpTestingController;
  const el = () => harness.routeNativeElement!;
  const settle = async () => {
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  const url = () => TestBed.inject(Router).url;
  /** Останній запит списку; повертає його параметри. */
  const answer = async (body: object = { items: [user()], nextCursor: null, total: 1 }) => {
    const reqs = http.match((r) => r.url === '/api/admin/users');
    expect(reqs).toHaveLength(1);
    const { params } = reqs[0]!.request;
    reqs[0]!.flush(body);
    await settle();
    return Object.fromEntries(params.keys().map((k) => [k, params.get(k)]));
  };
  const open = async (path: string) => {
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(path, AdminUsers);
    await settle();
  };
  const choose = async (cls: string, value: string) => {
    el().querySelector<HTMLElement>(`mat-select.${cls} .mat-mdc-select-trigger`)!.click();
    await settle();
    const option = [...document.querySelectorAll<HTMLElement>('mat-option')].find(
      (o) => o.textContent!.trim() === value,
    )!;
    option.click();
    await settle();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([
          { path: 'admin/users', component: AdminUsers },
          { path: '**', children: [] },
        ]),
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
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('opens with the newest first; rows, the total and no reset', async () => {
    await open('/admin/users');
    expect(await answer()).toEqual({ sort: 'newest' });
    expect(el().querySelector('.total')!.textContent).toContain('admin.users.total');
    expect(el().querySelector('[data-user="p1"] time')!.getAttribute('datetime')).toBe(
      '2026-11-20T10:00:00.000Z',
    );
    expect(el().querySelector('.reset')).toBeNull();
  });

  it('every row says whether Telegram is linked', async () => {
    await open('/admin/users');
    await answer({
      items: [user(), user({ publicId: 'p2', hasTelegram: false })],
      nextCursor: null,
    });
    const tg = (id: string) => el().querySelector(`[data-user="${id}"] .telegram-link`)!;
    expect(tg('p1').textContent).toContain('admin.users.telegramLinked');
    expect(tg('p2').textContent).toContain('admin.users.telegramNotLinked');
    expect(tg('p2').getAttribute('data-linked')).toBe('false');
  });

  it('a choice goes to the address together with the typed text, and from there to the server', async () => {
    await open('/admin/users');
    await answer();
    const q = el().querySelector<HTMLInputElement>('input.q')!;
    q.value = ' fro ';
    q.dispatchEvent(new Event('input'));
    await choose('role', 'admin.users.filter.staff');
    expect(url()).toBe('/admin/users?q=fro&role=staff');
    expect(await answer()).toEqual({ q: 'fro', role: 'staff', sort: 'newest' });
    await choose('sort', 'admin.users.sort.nickname');
    expect(url()).toBe('/admin/users?q=fro&role=staff&sort=nickname');
    expect(await answer()).toEqual({ q: 'fro', role: 'staff', sort: 'nickname' });
  });

  it('reset clears the filters but keeps the order', async () => {
    await open('/admin/users?q=x&state=banned&telegram=no&sort=oldest');
    expect(await answer()).toEqual({ q: 'x', state: 'banned', telegram: 'no', sort: 'oldest' });
    el().querySelector<HTMLButtonElement>('.reset')!.click();
    await settle();
    expect(url()).toBe('/admin/users?sort=oldest');
    expect(await answer()).toEqual({ sort: 'oldest' });
    expect(el().querySelector<HTMLInputElement>('input.q')!.value).toBe('');
  });

  it('unknown values in the address are ignored; the row keeps the filters for the way back', async () => {
    await open('/admin/users?role=god&state=x&sort=age&telegram=yes');
    expect(await answer()).toEqual({ telegram: 'yes', sort: 'newest' });
    expect(el().querySelector<HTMLAnchorElement>('a.name')!.getAttribute('href')).toContain(
      'telegram=yes',
    );
  });

  it('Back (another address) reloads the list and the form', async () => {
    await open('/admin/users?state=banned');
    await answer();
    await harness.navigateByUrl('/admin/users?role=owner');
    await settle();
    expect(await answer()).toEqual({ role: 'owner', sort: 'newest' });
  });

  it('the same search again just refreshes; the next page keeps the filters', async () => {
    await open('/admin/users?role=user');
    await answer({ items: [user()], nextCursor: 7, total: 2 });
    el().querySelector<HTMLButtonElement>('.load-more')!.click();
    await settle();
    expect(await answer({ items: [user({ publicId: 'p2' })], nextCursor: null })).toEqual({
      role: 'user',
      sort: 'newest',
      cursor: '7',
    });
    expect(el().querySelectorAll('.row')).toHaveLength(2);
    expect(el().querySelector('.total')!.textContent).toContain('admin.users.total');
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    await settle();
    expect(await answer()).toEqual({ role: 'user', sort: 'newest' });
  });

  it('an old backend: no total, no dates', async () => {
    await open('/admin/users');
    await answer({ items: [user({ createdAt: undefined })], nextCursor: null });
    expect(el().querySelector('.total')!.textContent!.trim()).toBe('');
    expect(el().querySelector('.registered')).toBeNull();
  });

  it('offers exactly the values the server knows', async () => {
    await open('/admin/users');
    await answer();
    const page = harness.routeDebugElement!.componentInstance as unknown as Record<
      'roles' | 'states' | 'telegram' | 'sorts',
      readonly string[]
    >;
    expect([...page.roles].sort()).toEqual([...ADMIN_USER_ROLE_FILTERS].sort());
    expect([...page.states].sort()).toEqual([...ADMIN_USER_STATE_FILTERS].sort());
    expect([...page.telegram].sort()).toEqual([...ADMIN_USER_TELEGRAM_FILTERS].sort());
    expect([...page.sorts].sort()).toEqual([...ADMIN_USER_SORTS].sort());
  });
});
