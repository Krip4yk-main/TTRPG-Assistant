import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpTestingController } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import type { TourAction, TourDto } from '@nri/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { bothViewsPage } from '../../core/view-mode/view-mode-routing';
import { ViewModeStore } from '../../core/view-mode/view-mode.store';
import { type FakeTourDom, tourDtoOf, tourMe, tourProviders } from '../../../testing/tour-testing';
import { TOUR_RETRY_MS, TOUR_START_DELAY_MS, TourService } from './tour.service';

const leave = signal(true);
const PLAYER = [
  'welcome',
  'search',
  'gameCard',
  'myGames',
  'calendar',
  'notifications',
  'profile',
] as const;

describe('TourService', () => {
  let http: HttpTestingController;
  let router: Router;
  let tour: TourService;
  let dom: FakeTourDom;
  let setup: ReturnType<typeof tourProviders>;

  const flush = () => vi.advanceTimersByTimeAsync(0);
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const card = () => tour.card();
  /** Відповідь на GET. */
  const answerGet = async (dto: TourDto | null, status = 200) => {
    const req = http.expectOne((r) => r.method === 'GET' && r.url === '/api/me/tour');
    if (dto) req.flush(dto);
    else req.flush(null, { status, statusText: 'x' });
    await flush();
  };
  /** Відповіді на POST по черзі; повертає дії. */
  const answerPosts = async (dto: TourDto | number) => {
    const actions: TourAction[] = [];
    for (;;) {
      await flush();
      const reqs = http.match((r) => r.method === 'POST' && r.url === '/api/me/tour');
      if (reqs.length === 0) return actions;
      for (const r of reqs) {
        actions.push((r.request.body as { action: TourAction }).action);
        if (typeof dto === 'number') r.flush(null, { status: dto, statusText: 'x' });
        else r.flush(dto);
      }
    }
  };
  const go = async (url: string) => {
    const done = router.navigateByUrl(url);
    await flush();
    await done;
    await flush();
  };
  /** Відкрита картка `key` показу гравця. */
  const openAt = async (key: (typeof PLAYER)[number]) => {
    const dto = key === 'welcome' ? tourDtoOf([key]) : tourDtoOf([...PLAYER], { step: key });
    tour.start();
    await answerGet(dto);
    await pass(TOUR_START_DELAY_MS);
    await answerPosts(dto);
    return dto;
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    sessionStorage.clear();
    leave.set(true);
    setup = tourProviders({ 'night-city': { guide: 'Диспетчер' } });
    dom = setup.dom;
    TestBed.configureTestingModule({
      providers: [
        ...setup.providers,
        provideRouter([
          { path: '', pathMatch: 'full', children: [], data: bothViewsPage() },
          { path: 'account', children: [] },
          { path: 'login', children: [] },
          { path: 'calendar', children: [], canDeactivate: [() => leave()] },
          { path: 'my-games', children: [], data: bothViewsPage() },
          { path: 'settings/notifications', children: [] },
          { path: 'games/:id', children: [] },
        ]),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
    TestBed.inject(AuthStore).setMe(tourMe);
    tour = TestBed.inject(TourService);
    await go('/');
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  describe('автозапуск', () => {
    it('на головній після паузи, з кроку сервера; показану картку записує', async () => {
      tour.start();
      await answerGet(tourDtoOf(['welcome']));
      expect(card()).toBeNull();
      await pass(TOUR_START_DELAY_MS);
      expect(card()).toMatchObject({ key: 'welcome', position: null, resume: false });
      expect(await answerPosts(tourDtoOf(['welcome']))).toEqual([{ type: 'see', key: 'welcome' }]);
    });

    it('не раніше, ніж пустить сервер, і не для наявних користувачів', async () => {
      tour.start();
      await answerGet(tourDtoOf(['welcome'], { due: false }));
      await pass(60_000);
      expect(card()).toBeNull();
    });

    it('пройдено або стану немає — не слухає роутер', async () => {
      tour.start();
      await answerGet(tourDtoOf([], { state: null, due: false }));
      await go('/account');
      await go('/');
      http.expectNone('/api/me/tour');
    });

    it.each([404, 500])('збій %i — тихо, нічого не показує', async (status) => {
      tour.start();
      await answerGet(null, status);
      await pass(60_000);
      expect(card()).toBeNull();
      expect(tour.dto()).toBeNull();
    });

    it('відповідь чужої форми чи невідомий крок — навчання немає', async () => {
      tour.start();
      await answerGet({ ...tourDtoOf(['welcome']), steps: ['future'] } as unknown as TourDto);
      await pass(60_000);
      expect(tour.dto()).toBeNull();
    });

    it('прихід за посиланням (returnTo) — лише при наступному заході на головну', async () => {
      await go('/games/7');
      tour.start();
      await answerGet(tourDtoOf(['welcome']));
      await pass(10_000);
      expect(card()).toBeNull();
      await go('/');
      await answerGet(tourDtoOf(['welcome']));
      await pass(TOUR_START_DELAY_MS);
      expect(card()?.key).toBe('welcome');
      await answerPosts(tourDtoOf(['welcome']));
    });

    it('головна з параметрами (посилання з фільтрами) — не захід', async () => {
      await go('/account');
      await go('/?q=dnd');
      tour.start();
      await answerGet(tourDtoOf(['welcome']));
      await pass(10_000);
      expect(card()).toBeNull();
      await go('/'); // скинули фільтри — теж не захід
      await pass(10_000);
      expect(card()).toBeNull();
    });

    it.each(['busy', 'isTyping', 'isHidden'] as const)('чекає, доки %s', async (flag) => {
      dom[flag] = true;
      tour.start();
      await answerGet(tourDtoOf(['welcome']));
      await pass(TOUR_START_DELAY_MS + 5 * TOUR_RETRY_MS);
      expect(card()).toBeNull();
      dom[flag] = false;
      await pass(TOUR_RETRY_MS);
      expect(card()?.key).toBe('welcome');
      await answerPosts(tourDtoOf(['welcome']));
    });

    it('пішли з головної до показу — скасовано', async () => {
      tour.start();
      await answerGet(tourDtoOf(['welcome']));
      await go('/account');
      await pass(10_000);
      expect(card()).toBeNull();
    });

    it('продовження кроку іншої сторінки спершу питає згоди', async () => {
      await openAt('calendar');
      expect(card()).toMatchObject({ key: 'calendar', resume: true });
      expect(router.url).toBe('/');
      void tour.next();
      await answerPosts(tourDtoOf([...PLAYER]));
      expect(router.url).toBe('/calendar');
      expect(card()).toMatchObject({
        key: 'calendar',
        resume: false,
        position: { n: 5, total: 7 },
      });
    });

    it('гість і незавершений профіль не питають', async () => {
      TestBed.inject(AuthStore).setMe({ ...tourMe, status: 'pending' });
      tour.start();
      await flush();
      http.expectNone('/api/me/tour');
    });
  });

  describe('кроки', () => {
    it('вибір ролі відкриває перший крок; «Далі» веде на сторінку кроку, «Назад» — повертає', async () => {
      await openAt('welcome');
      void tour.chooseRole('player');
      expect(await answerPosts(tourDtoOf([...PLAYER], { step: 'search' }))).toEqual([
        { type: 'start', role: 'player' },
        { type: 'see', key: 'search' },
      ]);
      expect(card()).toMatchObject({ key: 'search', position: { n: 2, total: 7 } });
      for (let i = 0; i < 3; i++) {
        void tour.next();
        await answerPosts(tourDtoOf([...PLAYER]));
      }
      expect(card()?.key).toBe('calendar');
      expect(router.url).toBe('/calendar');
      void tour.back();
      await answerPosts(tourDtoOf([...PLAYER]));
      expect(card()?.key).toBe('myGames');
    });

    it('скасований перехід (незбережені зміни) — крок без переходу', async () => {
      await openAt('welcome');
      void tour.chooseRole('player');
      await answerPosts(tourDtoOf([...PLAYER], { step: 'calendar' }));
      leave.set(false);
      void tour.next();
      await answerPosts(tourDtoOf([...PLAYER]));
      expect(router.url).toBe('/calendar');
      expect(card()?.key).toBe('notifications');
      leave.set(true);
    });

    it('без мережі вибір ролі й далі діють на місці', async () => {
      await openAt('welcome');
      void tour.chooseRole('player');
      await answerPosts(503);
      expect(card()).toMatchObject({ key: 'search', position: { n: 2, total: 7 } });
    });

    it('останній крок — «Готово»: finish, картки немає', async () => {
      await openAt('profile');
      void tour.next();
      await answerPosts(tourDtoOf([...PLAYER]));
      expect(card()).toMatchObject({ key: 'profile', last: true });
      void tour.next();
      expect(card()).toBeNull();
      expect(await answerPosts(tourDtoOf([]))).toEqual([{ type: 'finish' }]);
      expect(sessionStorage.getItem('nri.tour')).toBeNull();
    });

    it.each(['postpone', 'decline'] as const)('%s закриває й записує', async (type) => {
      await openAt('welcome');
      tour[type]();
      expect(card()).toBeNull();
      expect(await answerPosts(tourDtoOf([]))).toEqual([{ type }]);
    });

    it('збій запису — один повтор, знову не відкриває', async () => {
      await openAt('welcome');
      tour.decline();
      await answerPosts(503);
      await pass(5_000);
      expect(await answerPosts(tourDtoOf([]))).toEqual([{ type: 'decline' }]);
      await pass(60_000);
      expect(card()).toBeNull();
    });

    it('закінчено в іншій вкладці — картка закривається', async () => {
      const dto = tourDtoOf([...PLAYER], { step: 'search' });
      tour.start();
      await answerGet(dto);
      await pass(TOUR_START_DELAY_MS);
      expect(card()?.key).toBe('search');
      await answerPosts(tourDtoOf([]));
      expect(card()).toBeNull();
    });

    it('вихід посеред навчання — закрито без запитів', async () => {
      await openAt('welcome');
      TestBed.inject(AuthStore).setMe(null);
      TestBed.tick();
      expect(card()).toBeNull();
      http.expectNone('/api/me/tour');
    });

    it('зміна дизайну — інший голос, без голосу — спільний', async () => {
      await openAt('welcome');
      expect(tour.texts()?.guide).toBe('Провідник');
      setup.theme.set('night-city');
      TestBed.tick();
      await flush();
      expect(tour.texts()?.guide).toBe('Диспетчер');
      expect(tour.texts()?.ui.next).toBe('Далі');
      setup.theme.set('dungeon');
      TestBed.tick();
      await flush();
      expect(tour.texts()?.guide).toBe('Провідник');
    });
  });

  describe('вид майстра', () => {
    const GM = ['viewSwitch', 'createGame', 'applications', 'sessions'] as const;
    const openGm = async () => {
      tour.start();
      await answerGet(tourDtoOf([], { due: false }));
      void tour.open({ type: 'startRole', role: 'gm' });
      await answerPosts(tourDtoOf([...GM]));
    };

    it('«Далі» після перемикача вмикає вид майстра, наприкінці повертає попередній', async () => {
      const view = TestBed.inject(ViewModeStore);
      await openGm();
      expect(card()?.key).toBe('viewSwitch');
      expect(view.mode()).toBe('player');
      void tour.next();
      await answerPosts(tourDtoOf([...GM]));
      expect(card()?.key).toBe('createGame');
      expect(view.mode()).toBe('gm');
      tour.postpone();
      await answerPosts(tourDtoOf([...GM]));
      expect(view.mode()).toBe('player');
    });

    it('вид, який посеред навчання перемкнула людина, не чіпає', async () => {
      const view = TestBed.inject(ViewModeStore);
      // Навчання перемкнуло на вид майстра й «Назад» — на вид гравця; далі людина — сама.
      tour.start();
      await answerGet(tourDtoOf([], { due: false }));
      void tour.open({ type: 'reset' });
      await answerPosts(tourDtoOf(['myGames', 'createGame']));
      void tour.next();
      await answerPosts(tourDtoOf(['myGames', 'createGame']));
      expect(view.mode()).toBe('gm');
      void tour.back();
      await answerPosts(tourDtoOf(['myGames', 'createGame']));
      expect(view.mode()).toBe('player');
      view.setMode('gm');
      tour.decline();
      await answerPosts(tourDtoOf([]));
      expect(view.mode()).toBe('gm');
    });

    it('скасований перехід на сторінку кроку виду не міняє', async () => {
      await go('/calendar');
      tour.start();
      await answerGet(tourDtoOf([], { due: false }));
      void tour.open({ type: 'reset' });
      await answerPosts(tourDtoOf(['viewSwitch', 'applications']));
      leave.set(false);
      void tour.next();
      await answerPosts(tourDtoOf(['viewSwitch', 'applications']));
      expect(card()?.key).toBe('applications');
      expect(router.url).toBe('/calendar');
      expect(TestBed.inject(ViewModeStore).mode()).toBe('player');
    });

    it('рядок-пропозиція — при перемиканні на вид іншої ролі, раз; власне перемикання навчання не рахується', async () => {
      const view = TestBed.inject(ViewModeStore);
      tour.start();
      await answerGet(tourDtoOf([], { due: false, roleOffer: 'gm' }));
      TestBed.tick();
      expect(tour.offer()).toBeNull();
      view.setMode('gm');
      TestBed.tick();
      await flush();
      expect(tour.offer()).toBe('gm');
      tour.dismissOffer();
      expect(tour.offer()).toBeNull();
      expect(await answerPosts(tourDtoOf([]))).toEqual([{ type: 'dismissRoleOffer' }]);
    });

    it('«Показати» відкриває навчання ролі', async () => {
      tour.start();
      await answerGet(tourDtoOf([], { due: false, roleOffer: 'gm' }));
      TestBed.inject(ViewModeStore).setMode('gm');
      TestBed.tick();
      await flush();
      void tour.showOffer();
      expect((await answerPosts(tourDtoOf([...GM])))[0]).toEqual({ type: 'startRole', role: 'gm' });
      expect(card()?.key).toBe('viewSwitch');
    });
  });

  describe('перезавантаження вкладки', () => {
    it('закриття вкладки надсилає postpone запитом, що переживає сторінку', async () => {
      const fetchSpy = vi.spyOn(window, 'fetch').mockResolvedValue(new Response());
      await openAt('welcome');
      window.dispatchEvent(new Event('pagehide'));
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0]!;
      expect(url).toBe('/api/me/tour');
      expect(init).toMatchObject({ method: 'POST', keepalive: true });
      expect(JSON.parse(String(init!.body))).toEqual({ action: { type: 'postpone' } });
      expect(Object.keys(init!.headers!)).toContain('X-CSRF-Token');
      tour.decline();
      await answerPosts(tourDtoOf([]));
      window.dispatchEvent(new Event('pagehide'));
      expect(fetchSpy).toHaveBeenCalledTimes(1); // слухача вже немає
    });

    it('у тій самій вкладці продовжується попри due:false; закінчення повертає вид', async () => {
      const view = TestBed.inject(ViewModeStore);
      view.setMode('gm');
      sessionStorage.setItem(
        'nri.tour',
        JSON.stringify({ u: 1, step: 'myGames', viewBefore: 'player', viewSet: 'gm' }),
      );
      await go('/account');
      tour.start();
      const dto = tourDtoOf([...PLAYER], { due: false }, { status: 'postponed' });
      await answerGet(dto);
      await pass(TOUR_START_DELAY_MS);
      // myGames — у виді гравця, а зараз вид майстра: спершу згода.
      expect(card()).toMatchObject({ key: 'myGames', resume: true });
      await answerPosts(dto);
      tour.postpone();
      await answerPosts(dto);
      expect(view.mode()).toBe('player');
    });

    it('показ іншого користувача чи закінчений деінде — ні', async () => {
      sessionStorage.setItem('nri.tour', JSON.stringify({ u: 2, step: 'search' }));
      tour.start();
      await answerGet(tourDtoOf([...PLAYER], { due: false }));
      await pass(10_000);
      expect(card()).toBeNull();
      sessionStorage.setItem('nri.tour', JSON.stringify({ u: 1, step: 'search' }));
      await go('/account');
      await go('/');
      await answerGet(tourDtoOf([], { due: false }));
      await pass(10_000);
      expect(card()).toBeNull();
      expect(sessionStorage.getItem('nri.tour')).toBeNull();
    });

    it('на сторінці входу не відкривається', async () => {
      sessionStorage.setItem('nri.tour', JSON.stringify({ u: 1, step: 'search' }));
      await go('/login');
      tour.start();
      await answerGet(tourDtoOf([...PLAYER], { due: false }));
      await pass(10_000);
      expect(card()).toBeNull();
    });
  });

  it('налаштування: збій не відкриває нічого', async () => {
    tour.start();
    await answerGet(tourDtoOf([], { due: false }));
    const opened = tour.open({ type: 'reset' });
    await answerPosts(500);
    expect(await opened).toBe(false);
    expect(card()).toBeNull();
  });
});
