import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TourPreload } from './tour-preload';
import { TOUR_STEP_VIEWS } from './tour-steps';
import { routes } from '../../app.routes';

class Page {}

describe('TourPreload', () => {
  const loads: string[] = [];
  let fail = false;
  const route = (path: string) => ({
    path,
    loadComponent: async () => {
      loads.push(path);
      if (fail) throw new Error('offline');
      return Page;
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 10));

  beforeEach(() => {
    loads.length = 0;
    fail = false;
    TestBed.configureTestingModule({
      providers: [provideRouter([route(''), route('calendar'), route('account')])],
    });
  });

  it('loads the pages in order, each once; an unknown path is skipped', async () => {
    const preload = TestBed.inject(TourPreload);
    preload.ahead(['/calendar', '/nowhere', '/account']);
    preload.ahead(['/account', '/']);
    await settle();
    expect(loads).toEqual(['calendar', 'account', '']);
  });

  it('a failed one is tried again next time', async () => {
    const preload = TestBed.inject(TourPreload);
    fail = true;
    preload.ahead(['/calendar']);
    await settle();
    fail = false;
    preload.ahead(['/calendar']);
    await settle();
    expect(loads).toEqual(['calendar', 'calendar']);
  });

  it('every page of the tour is a lazy route of the site', () => {
    for (const { route: path } of Object.values(TOUR_STEP_VIEWS)) {
      if (!path) continue;
      expect(routes.find((r) => r.path === path.slice(1))?.loadComponent, path).toBeTruthy();
    }
  });
});
