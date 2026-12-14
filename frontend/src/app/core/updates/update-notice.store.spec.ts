import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import type { MeDto } from '@nri/shared';
import { Subject } from 'rxjs';
import { runtimeConfig } from '../../../environments/runtime-config';
import { AuthStore } from '../auth/auth.store';
import { SocketService } from '../realtime/socket.service';
import { UPDATES_SEEN_KEY, UpdateNoticeStore } from './update-notice.store';

const CURRENT = runtimeConfig.version.split('.').slice(0, 2).join('.');
const me = (status = 'active') => ({ publicId: 'p1', status }) as unknown as MeDto;
const saved = () => localStorage.getItem(UPDATES_SEEN_KEY);

describe('UpdateNoticeStore', () => {
  function load(user: MeDto | null | undefined) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: '**', children: [] }]),
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(),
            disconnect: vi.fn(),
            on: () => new Subject(),
            sessionLost$: new Subject(),
          },
        },
      ],
    });
    if (user !== undefined) TestBed.inject(AuthStore).setMe(user);
    const store = TestBed.inject(UpdateNoticeStore);
    TestBed.tick();
    return store;
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('новий гість: плашки немає, версію запам’ятовано — і після входу теж немає', () => {
    expect(load(null).version()).toBeNull();
    expect(saved()).toBe(CURRENT);
    expect(load(me()).version()).toBeNull();
  });

  it('людина з акаунтом без запису — бачить; закрита не повертається', () => {
    const store = load(me());
    expect(store.version()).toBe(CURRENT);
    store.markSeen();
    expect(store.version()).toBeNull();
    expect(load(me()).version()).toBeNull();
  });

  it.each([
    ['1.2', CURRENT],
    ['0.99', CURRENT],
    ['99.0', null],
    [CURRENT, null],
  ])('остання побачена %s → %s (і гостю)', (seen, expected) => {
    localStorage.setItem(UPDATES_SEEN_KEY, seen);
    expect(load(null).version()).toBe(expected);
    expect(load(me()).version()).toBe(expected);
  });

  it('сесія невідома чи реєстрація триває — немає, і нічого не записано', () => {
    expect(load(undefined).version()).toBeNull();
    expect(saved()).toBeNull();
    expect(load(me('pending')).version()).toBeNull();
    expect(saved()).toBeNull();
  });

  it('сторінка оновлень позначає версію побаченою', async () => {
    const store = load(me());
    await TestBed.inject(Router).navigateByUrl('/updates');
    TestBed.tick();
    expect(saved()).toBe(CURRENT);
    await TestBed.inject(Router).navigateByUrl('/about');
    expect(store.version()).toBeNull();
  });

  it('закрили в іншій вкладці — ховається й тут', () => {
    const store = load(me());
    localStorage.setItem(UPDATES_SEEN_KEY, CURRENT);
    window.dispatchEvent(new StorageEvent('storage', { key: UPDATES_SEEN_KEY }));
    expect(store.version()).toBeNull();
  });
});
