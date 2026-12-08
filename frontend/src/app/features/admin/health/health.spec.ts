import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import {
  ADMIN_HEALTH_UNWATCH_EVENT,
  ADMIN_HEALTH_WATCH_EVENT,
  HEALTH_CHANGED_EVENT,
  type HealthServicesResponse,
} from '@nri/shared';
import uk from '../../../../assets/i18n/uk.json';
import { SocketService } from '../../../core/realtime/socket.service';
import { AdminHealth } from './health';

const SNAP: HealthServicesResponse = {
  schemaVersion: 1,
  status: 'degraded',
  env: 'dev',
  version: '0.76',
  checkedAt: '2026-12-08T10:00:00.000Z',
  services: [
    {
      id: 'mysql',
      kind: 'internal',
      required: true,
      status: 'ok',
      latencyMs: 3,
      checkedAt: '2026-12-08T10:00:00.000Z',
      message: null,
    },
    {
      id: 'bot',
      kind: 'internal',
      required: false,
      status: 'down',
      latencyMs: null,
      checkedAt: null,
      message: 'no heartbeat received',
    },
    {
      id: 'discord_api',
      kind: 'external',
      required: false,
      status: 'ok',
      latencyMs: 120,
      checkedAt: '2026-12-08T10:00:00.000Z',
      message: null,
      provider: { status: 'operational', url: 'https://discordstatus.com', checkedAt: null },
    },
  ],
};

describe('AdminHealth (План 75)', () => {
  const events = new Map<string, Subject<unknown>>();
  const socket = {
    on: (e: string) => {
      if (!events.has(e)) events.set(e, new Subject());
      return events.get(e)!.asObservable();
    },
    connected$: new Subject<void>(),
    sessionLost$: new Subject<unknown>(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    request: vi.fn(async () => ({ ok: true })),
    send: vi.fn(),
  };

  async function render() {
    TestBed.configureTestingModule({
      imports: [AdminHealth],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService({ fallbackLang: 'uk' }),
        { provide: SocketService, useValue: socket },
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(AdminHealth);
    fixture.detectChanges();
    http.expectOne('/api/admin/health').flush(SNAP);
    await fixture.whenStable();
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement, http, fixture };
  }

  it('ours and theirs, problems first; live after the server accepted the watch', async () => {
    const { el } = await render();
    expect(socket.request).toHaveBeenCalledWith(ADMIN_HEALTH_WATCH_EVENT, {});
    expect(el.querySelector('.live.on')!.textContent).toContain('Наживо');
    expect(el.querySelector('.overall')!.textContent).toContain('Є проблеми');
    const ours = [...el.querySelectorAll('[data-group="ours"] [data-service]')].map((s) =>
      s.getAttribute('data-service'),
    );
    expect(ours).toEqual(['bot', 'mysql']);
    expect(el.querySelector('[data-service="bot"] .status')!.textContent).toContain('Не працює');
    expect(el.querySelector('[data-service="discord_api"] .provider a')!.getAttribute('href')).toBe(
      'https://discordstatus.com',
    );
    expect(el.textContent).not.toMatch(/admin\.health\./);
  });

  it('health.changed reloads the snapshot; leaving the page unwatches', async () => {
    const { http, fixture } = await render();
    events.get(HEALTH_CHANGED_EVENT)!.next({});
    http.expectOne('/api/admin/health').flush({ ...SNAP, status: 'ok' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.overall')!.textContent).toContain(
      'Усе працює',
    );
    fixture.destroy();
    expect(socket.send).toHaveBeenCalledWith(ADMIN_HEALTH_UNWATCH_EVENT, {});
  });

  it('«Перевірити зараз» posts and shows the fresh snapshot', async () => {
    const { el, http, fixture } = await render();
    el.querySelector<HTMLButtonElement>('button.check')!.click();
    const req = http.expectOne('/api/admin/health/check');
    expect(req.request.method).toBe('POST');
    req.flush({ ...SNAP, status: 'down' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('.overall')!.textContent).toContain('Не працює важливе');
  });
});
