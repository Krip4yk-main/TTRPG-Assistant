import { DOCUMENT } from '@angular/common';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { trafficInterceptor } from './traffic.interceptor';
import { referrerSource, TrafficOrigin } from './traffic-origin';
import { TrafficVisit } from './traffic-visit';

function origin(search: string, referrer = '', type = 'navigate'): TrafficOrigin {
  const fake = {
    location: { search },
    referrer,
    defaultView: { performance: { getEntriesByType: () => [{ type }] } },
  };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      { provide: DOCUMENT, useValue: fake },
      provideHttpClient(withInterceptors([trafficInterceptor])),
      provideHttpClientTesting(),
    ],
  });
  return TestBed.inject(TrafficOrigin);
}
const brief = (o: TrafficOrigin) => [o.source, o.visit];

describe('TrafficOrigin', () => {
  it('a tagged link is a visit; a reload and «back» are not', () => {
    expect(brief(origin('?utm_source=threads'))).toEqual(['threads', true]);
    expect(brief(origin('?utm_source=threads', '', 'reload'))).toEqual(['threads', false]);
    expect(brief(origin('?utm_source=threads', '', 'back_forward'))).toEqual(['threads', false]);
    expect(brief(origin(''))).toEqual([null, false]);
  });

  it('without a tag — the previous site; sign-in pages are not a source', () => {
    expect(brief(origin('', 'https://www.google.com/'))).toEqual(['search', true]);
    expect(referrerSource('https://google.com.ua/')).toBe('search');
    expect(referrerSource('https://l.instagram.com/?u=x')).toBe('ig');
    expect(referrerSource('https://accounts.google.com/')).toBeNull();
    expect(referrerSource('https://oauth.telegram.org/')).toBeNull();
    expect(referrerSource('https://notinstagram.com/')).toBeNull();
    expect(referrerSource('')).toBeNull();
  });

  it('back from sign-in: the source is kept, the visit is not counted twice', () => {
    expect(brief(origin('?utm_via=ig'))).toEqual(['ig', false]);
    const nested = `?returnTo=${encodeURIComponent('/games/7?utm_via=tiktok')}`;
    expect(brief(origin(nested))).toEqual(['tiktok', false]);
    expect(brief(origin('?returnTo=%2Fgames'))).toEqual([null, false]);
  });

  it('withVia keeps the query and the hash', () => {
    const o = origin('?utm_source=ig');
    expect(o.withVia('/')).toBe('/?utm_via=ig');
    expect(o.withVia('/games?city=1&utm_source=ig#a')).toBe('/games?city=1&utm_via=ig#a');
    expect(origin('').withVia('/games')).toBe('/games');
  });

  it('reports the visit once and marks actions, not reads or foreign addresses', () => {
    origin('?utm_source=yt');
    const ctrl = TestBed.inject(HttpTestingController);
    TestBed.inject(TrafficVisit).report();
    const visit = ctrl.expectOne('/api/visits');
    expect(visit.request.body).toEqual({ source: 'yt' });
    visit.flush(null, { status: 429, statusText: 'Too Many Requests' });
    const http = TestBed.inject(HttpClient);
    http.post('/api/time-polls', {}).subscribe();
    http.get('/api/me').subscribe();
    http.post('https://example.com/', {}).subscribe();
    expect(ctrl.expectOne('/api/time-polls').request.headers.get('x-nri-source')).toBe('yt');
    expect(ctrl.expectOne('/api/me').request.headers.has('x-nri-source')).toBe(false);
    expect(ctrl.expectOne('https://example.com/').request.headers.has('x-nri-source')).toBe(false);
  });

  it('no source — no request', () => {
    origin('');
    TestBed.inject(TrafficVisit).report();
    TestBed.inject(HttpTestingController).verify();
  });
});
