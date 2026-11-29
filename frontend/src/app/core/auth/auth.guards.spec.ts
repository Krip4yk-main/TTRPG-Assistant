import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Subject } from 'rxjs';
import type { MeDto } from '@nri/shared';
import { SocketService } from '../realtime/socket.service';
import { AuthStore } from './auth.store';
import { guestGuard, pendingGuard } from './auth.guards';

const me = (status: MeDto['status']): MeDto => ({
  id: 1,
  publicId: 'abcdefghjk',
  nickname: 'Frodo',
  avatarUrl: null,
  birthDate: '1990-01-01',
  role: 'user',
  status,
  timezone: 'Europe/Kyiv',
  locale: 'uk',
  uiTheme: 'quest-board',
  availableThemes: ['quest-board'],
  uiPrefs: { tearAnimation: true, sendAnimation: true },
  myLimits: [],
  defaultView: 'player',
  avatarSource: 'auto',
  customAvatarUrl: null,
  avatarOptions: [],
  identities: [],
});

describe('returnTo in guards (PROD-11, pending)', () => {
  async function go(user: MeDto | null, url: string): Promise<string> {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([
          { path: 'login', canActivate: [guestGuard], children: [] },
          { path: 'complete-profile', canActivate: [pendingGuard], children: [] },
          { path: '**', children: [] },
        ]),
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
    TestBed.inject(AuthStore).setMe(user);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    return TestBed.inject(Router).url;
  }

  it('a pending user on /login keeps the returnTo of the login', async () => {
    expect(await go(me('pending'), '/login?returnTo=%2Fgames%2F7')).toBe(
      '/complete-profile?returnTo=%2Fgames%2F7',
    );
  });

  it('a pending user on /login with an unsafe returnTo gets the plain form', async () => {
    expect(await go(me('pending'), '/login?returnTo=%2F%2Fevil.com')).toBe('/complete-profile');
  });

  it('reload of complete-profile: pending stays, with the same address', async () => {
    expect(await go(me('pending'), '/complete-profile?returnTo=%2Fgames%2F7')).toBe(
      '/complete-profile?returnTo=%2Fgames%2F7',
    );
  });

  it('the session ended meanwhile → login with the same returnTo', async () => {
    expect(await go(null, '/complete-profile?returnTo=%2Fgames%2F7')).toBe(
      '/login?returnTo=%2Fgames%2F7',
    );
  });

  it('the profile was completed in another tab → straight to returnTo, unsafe → home', async () => {
    expect(await go(me('active'), '/complete-profile?returnTo=%2Fgames%2F7%3Fa%3D1')).toBe(
      '/games/7?a=1',
    );
    TestBed.resetTestingModule();
    expect(await go(me('active'), '/complete-profile?returnTo=%2F%2Fevil.com')).toBe('/');
    TestBed.resetTestingModule();
    expect(await go(me('active'), '/complete-profile')).toBe('/');
  });
});
