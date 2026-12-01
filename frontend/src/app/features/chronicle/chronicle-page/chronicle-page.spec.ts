import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type { ChronicleDto, ChronicleSessionDto, MeDto } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { drawYearImage } from '../year-image';
import { ChroniclePage } from './chronicle-page';

const session = (p: Partial<ChronicleSessionDto> = {}): ChronicleSessionDto => ({
  id: 1,
  gameId: 5,
  title: 'Тіні',
  startsAt: '2026-03-31T22:30:00.000Z',
  minutes: 210,
  role: 'player',
  system: { id: 1, name: 'D&D 5e' },
  systemOther: null,
  format: 'online',
  gm: { publicId: 'gm1', nickname: 'Майстер', avatarUrl: null },
  players: 3,
  summary: null,
  achievements: [],
  ...p,
});

const data = (p: Partial<ChronicleDto> = {}): ChronicleDto => ({
  years: [2026, 2025],
  year: 2026,
  recap: {
    year: 2026,
    played: 2,
    led: 0,
    minutes: 420,
    games: 1,
    people: 4,
    systems: [{ name: 'D&D 5e', sessions: 2 }],
    topGame: { gameId: 5, title: 'Тіні', sessions: 2 },
    months: [0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0],
    achievements: ['first_session'],
  },
  sessions: [session(), session({ id: 2, startsAt: '2026-03-20T18:00:00.000Z', role: 'gm' })],
  ...p,
});

describe('ChroniclePage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ChroniclePage>;
  let el: HTMLElement;
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r));
    await fixture.whenStable();
  };

  async function open(year?: string) {
    TestBed.configureTestingModule({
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
            sessionLost$: new Subject(),
            on: () => new Subject(),
          },
        },
      ],
    });
    TestBed.inject(AuthStore).setMe({
      id: 1,
      nickname: 'Ада',
      status: 'active',
      timezone: 'Europe/Kyiv',
    } as unknown as MeDto);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ChroniclePage);
    fixture.componentRef.setInput('year', year);
    el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
  }

  it('the recap without zero facts; months in the person zone; achievements', async () => {
    await open();
    http.expectOne('/api/me/chronicle').flush(data());
    await settle();
    const facts = [...el.querySelectorAll('.fact')].map((f) => f.getAttribute('data-fact'));
    expect(facts).toEqual(['played', 'hours', 'games', 'people', 'systems']);
    expect(el.querySelector('[data-fact="hours"] dd')!.textContent).toBe('7');
    expect(el.querySelectorAll('.months li')).toHaveLength(12);
    // 22:30 UTC 31 березня — у Києві вже квітень.
    expect([...el.querySelectorAll('.month h2')].map((h) => h.textContent)).toEqual([
      expect.stringContaining('квітень'),
      expect.stringContaining('березень'),
    ]);
    expect(el.querySelector('.marks')!.textContent).toContain('achievements.names.first_session');
    expect(el.querySelectorAll('.years a')).toHaveLength(2);
  });

  it('the year comes from the address; a wrong one means the latest', async () => {
    await open('2025');
    http.expectOne('/api/me/chronicle?year=2025').flush(data({ year: 2025 }));
    await settle();
    fixture.componentRef.setInput('year', 'x');
    await fixture.whenStable();
    http.expectOne('/api/me/chronicle').flush(data());
    await settle();
    expect(el.querySelector('.years [aria-current]')!.textContent).toContain('2026');
  });

  it('nothing yet, an empty year, an error with a retry', async () => {
    await open();
    http.expectOne('/api/me/chronicle').flush(null, { status: 500, statusText: 'x' });
    await settle();
    el.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    await fixture.whenStable();
    http
      .expectOne('/api/me/chronicle')
      .flush(data({ years: [], year: null, recap: null, sessions: [] }));
    await settle();
    expect(el.textContent).toContain('chronicle.empty');
    fixture.componentRef.setInput('year', '2020');
    await fixture.whenStable();
    http
      .expectOne('/api/me/chronicle?year=2020')
      .flush(data({ year: 2020, recap: null, sessions: [] }));
    await settle();
    expect(el.textContent).toContain('chronicle.emptyYear');
  });

  it('the picture has numbers, the year and the nick only — no games, no people', () => {
    const drawn: string[] = [];
    const context = new Proxy(
      { fillText: (t: string) => drawn.push(t) },
      {
        get: (o, k) => (k === 'fillText' ? o.fillText : () => undefined),
        set: () => true,
      },
    );
    const canvas = { getContext: () => context } as unknown as HTMLCanvasElement;
    drawYearImage(
      canvas,
      data().recap!,
      'Ада',
      { title: 'T', site: 'S', facts: [{ value: '2', label: 'сесії' }], months: [] },
      getComputedStyle(document.body),
      'serif',
    );
    expect(drawn).toEqual(expect.arrayContaining(['T', '2026', 'Ада', '2', 'сесії', 'S']));
    expect(drawn.join()).not.toContain('Тіні');
    expect(drawn.join()).not.toContain('D&D');
  });
});
