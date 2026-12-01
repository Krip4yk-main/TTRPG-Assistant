import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { MeDto, MyAchievementsDto } from '@nri/shared';
import { Subject } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { ACHIEVEMENT_STORAGE_KEY } from '../../../theming/moments/achievement';
import { ThemeService } from '../../../theming/theme.service';
import { MyAchievements } from './my-achievements';

const data = (over: Partial<MyAchievementsDto> = {}): MyAchievementsDto => ({
  items: [
    { key: 'sessions_150', earnedAt: '2026-05-01T10:00:00.000Z' },
    { key: 'first_session', earnedAt: '2026-01-01T10:00:00.000Z', rarity: 80 },
  ],
  progress: [
    { key: 'systems_3', have: 2 },
    { key: 'gm_first', have: 0 },
  ],
  pins: [],
  frame: null,
  visible: true,
  ...over,
});

describe('MyAchievements', () => {
  let fixture: ComponentFixture<MyAchievements>;
  let http: HttpTestingController;
  const play = vi.fn(() => Promise.resolve());
  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  async function open(d: MyAchievementsDto | null = data()) {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        {
          provide: ThemeService,
          useValue: { preloadEffect: vi.fn(), playEffect: play, effectEnabled: () => true },
        },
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
    TestBed.inject(AuthStore).setMe({ id: 1, publicId: 'me', status: 'active' } as MeDto);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MyAchievements);
    await settle();
    const req = http.expectOne('/api/me/achievements');
    if (d) req.flush(d);
    else req.flush(null, { status: 500, statusText: 'x' });
    await settle();
  }
  const put = (body: object, answer: MyAchievementsDto | null) => {
    const req = http.expectOne((r) => r.method === 'PUT');
    expect(req.request.body).toEqual(body);
    if (answer) req.flush(answer);
    else req.flush(null, { status: 500, statusText: 'x' });
  };

  beforeEach(() => {
    localStorage.removeItem(ACHIEVEMENT_STORAGE_KEY);
    play.mockClear();
  });
  afterEach(() => http.verify());

  it('earned first, then what is ahead with progress; the hidden one is «?»', async () => {
    await open();
    expect(el().querySelectorAll('[data-achievement]')).toHaveLength(2);
    expect(el().querySelectorAll('.ahead [role=progressbar]')).toHaveLength(1);
    expect(el().textContent).toContain('achievements.hiddenName');
    expect(el().textContent).not.toContain('achievements.names.nat_20');
  });

  it('the scene plays once, on the newest unseen one', async () => {
    await open();
    expect(play).toHaveBeenCalledTimes(1);
    const [name, mark] = play.mock.calls[0] as unknown as [string, HTMLElement];
    expect(name).toBe('achievement');
    expect(mark.closest('[data-achievement]')!.getAttribute('data-achievement')).toBe(
      'sessions_150',
    );
    TestBed.resetTestingModule();
    await open();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('showcase: pin, unpin, at most five', async () => {
    await open();
    const pin = (key: string) =>
      el().querySelector<HTMLButtonElement>(`[data-achievement="${key}"] .pin`)!;
    pin('first_session').click();
    put({ pins: ['first_session'] }, data({ pins: ['first_session'] }));
    await settle();
    expect(pin('first_session').getAttribute('aria-label')).toContain('achievements.unpin');
    pin('first_session').click();
    put({ pins: [] }, data());
    await settle();
    expect(pin('first_session').getAttribute('aria-label')).toContain('achievements.pin');
  });

  it('a full showcase says so and sends nothing', async () => {
    await open(data({ pins: ['a', 'b', 'c', 'd', 'e'] }));
    el().querySelector<HTMLButtonElement>('[data-achievement="first_session"] .pin')!.click();
    await settle();
    expect(el().querySelector('.full')!.textContent).toContain('achievements.pinsFull');
  });

  it('frames: only opened ones; chosen and removed', async () => {
    await open();
    expect(el().querySelectorAll('.frames .frame')).toHaveLength(1);
    el().querySelector<HTMLButtonElement>('.frames .frame')!.click();
    put({ frame: 'sessions_150' }, data({ frame: 'sessions_150' }));
    await settle();
    expect(el().querySelector('.frames .frame')!.getAttribute('aria-pressed')).toBe('true');
    el().querySelector<HTMLButtonElement>('.frames button')!.click();
    put({ frame: null }, data());
    await settle();
  });

  it('visibility: a failed save says so and the switch goes back', async () => {
    await open();
    const sw = () => el().querySelector<HTMLButtonElement>('.visible button[role=switch]')!;
    expect(sw().getAttribute('aria-checked')).toBe('true');
    sw().click();
    put({ visible: false }, null);
    await settle();
    expect(sw().getAttribute('aria-checked')).toBe('true');
    expect(el().querySelector('.message .nri-alert')).not.toBeNull();
    sw().click();
    put({ visible: false }, data({ visible: false }));
    await settle();
    expect(sw().getAttribute('aria-checked')).toBe('false');
  });

  it('nothing yet; an error with retry', async () => {
    await open(data({ items: [], progress: [] }));
    expect(el().querySelector('.empty')).not.toBeNull();
    expect(play).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    await open(null);
    expect(el().querySelector('[role=alert]')).not.toBeNull();
    el().querySelector<HTMLButtonElement>('[role=alert] button')!.click();
    await settle();
    http.expectOne('/api/me/achievements').flush(data());
    await settle();
    expect(el().querySelectorAll('[data-achievement]')).toHaveLength(2);
  });
});
