import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router, provideRouter } from '@angular/router';
import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { ScrollOnNavigate } from './scroll-on-navigate';

describe('ScrollOnNavigate', () => {
  let scrollTo: ReturnType<typeof vi.fn>;
  let router: Router;

  beforeEach(async () => {
    scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    TestBed.configureTestingModule({
      providers: [
        provideLocationMocks(),
        provideRouter([
          { path: '', children: [] },
          { path: 'games', children: [] },
          { path: 'games/:id', children: [] },
          { path: 'terms', children: [] },
        ]),
      ],
    });
    TestBed.inject(ScrollOnNavigate);
    router = TestBed.inject(Router);
    router.initialNavigation(); // слухає popstate, як у застосунку
    await router.navigateByUrl('/games');
    scrollTo.mockClear();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('a new page opens at the top', async () => {
    await router.navigateByUrl('/games/7');
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'instant' });
  });

  it('changing only the query (filters) keeps the scroll', async () => {
    await router.navigateByUrl('/games?kind=module');
    await router.navigateByUrl('/games?kind=campaign&sort=soon');
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('links with an anchor are scrolled by the page itself', async () => {
    await router.navigateByUrl('/terms#contacts');
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('Back / Forward keep the position the browser restores', async () => {
    await router.navigateByUrl('/games/7');
    scrollTo.mockClear();
    const done = new Promise<void>((resolve) => {
      const sub = router.events.subscribe((e) => {
        if (e instanceof NavigationEnd) {
          sub.unsubscribe();
          resolve();
        }
      });
    });
    TestBed.inject(Location).back();
    await done;
    expect(router.url).toBe('/games');
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
