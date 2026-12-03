import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import {
  TOUR_WELCOME,
  applyTour,
  tourDto,
  type TourAction,
  type TourDto,
  type TourRole,
  type TourRoleChoice,
  type TourStepKey,
  type ViewMode,
} from '@nri/shared';
import { type Subscription, filter, firstValueFrom, timeout } from 'rxjs';
import { AuthStore } from '../../core/auth/auth.store';
import { TourApi } from '../../core/tour/tour.api';
import {
  type StoredRun,
  canResume,
  clearRun,
  readRun,
  writeRun,
} from '../../core/tour/tour-run-storage';
import { UnsavedChanges } from '../../core/unsaved/unsaved-changes';
import { ViewModeRouting } from '../../core/view-mode/view-mode-routing';
import { ViewModeStore } from '../../core/view-mode/view-mode.store';
import { ThemeService } from '../../theming/theme.service';
import { TourPreload } from './tour-preload';
import { TourDom } from './tour-dom';
import { TOUR_STEP_VIEWS, type TourStepView } from './tour-steps';
import { TOUR_TEXT_SOURCE, type TourTexts, loadTourTexts } from './tour-texts';
import { UsageHints } from '../../core/tour/usage-hints';

/** Пауза перед автозапуском (сторінка вже показана й спокійна) і між спробами, коли заважають. */
export const TOUR_START_DELAY_MS = 1200;
export const TOUR_RETRY_MS = 1000;
/** Щойно прочитаний стан при заході на головну не перечитуємо. */
const FRESH_MS = 5_000;
const REQUEST_TIMEOUT_MS = 10_000;
/** Повтор дії, що закінчує чи переносить навчання, якщо мережа підвела. */
const RETRY_ACTION_MS = 5_000;
/** Як часто перевіряти, чи незбережене ще є, доки про нього питаємо. */
export const LEAVE_CHECK_MS = 500;

/** Картка, яку видно зараз. */
export interface TourCardState {
  key: TourStepKey;
  /** Порядковий номер із `total`; `null` — ролі ще не вибрано, кроків не знаємо. */
  position: { n: number; total: number } | null;
  first: boolean;
  last: boolean;
  /** «Продовжимо навчання?» — крок на іншій сторінці чи в іншому виді: спершу згода. */
  resume: boolean;
  /** «Незбережене зникне» — крок, на сторінку якого треба піти; спершу згода. */
  leaveTo: TourStepKey | null;
  /** Змінилась сама, без дії людини в картці: фокус не забирає. */
  quiet?: boolean;
}

interface Run {
  steps: readonly TourStepKey[];
  index: number;
  /** Картку якогось кроку вже показано (є куди «Залишитись»). */
  shown: boolean;
  /** Остання показана картка — «Продовжимо?». */
  asking: boolean;
}

/** Що відкрити саме. */
interface Plan {
  dto: TourDto;
  key: TourStepKey | null;
  stored: StoredRun | null;
  here: () => boolean;
}

/** Сторінки, де навчання саме не продовжується після перезавантаження. */
const QUIET_PAGES = /^\/(login|complete-profile|account\/restore|admin)(\/|$)/;

const pathOf = (url: string) => url.split(/[?#]/, 1)[0]!;

/**
 * Навчання нового користувача (План 35): коли відкрити, який крок показати, перехід на його
 * сторінку й вид, «Далі / Назад / Перенести / Відмовитись». Людина сама пішла на іншу сторінку —
 * навчання відкладається. Стан — на акаунті (`/api/me/tour`),
 * час — лише серверний. Будь-який збій — тихо: сайт працює й без навчання. Доки показувати
 * нічого (пройдено, відмова, наявний користувач), слухачів немає.
 */
@Injectable({ providedIn: 'root' })
export class TourService {
  private readonly api = inject(TourApi);
  private readonly usageHints = inject(UsageHints);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly viewMode = inject(ViewModeStore);
  private readonly viewRouting = inject(ViewModeRouting);
  private readonly theme = inject(ThemeService);
  private readonly source = inject(TOUR_TEXT_SOURCE);
  private readonly dom = inject(TourDom);
  private readonly unsaved = inject(UnsavedChanges);
  private readonly preload = inject(TourPreload);
  private readonly win = inject(DOCUMENT).defaultView;

  private readonly dtoState = signal<TourDto | null>(null);
  private readonly cardState = signal<TourCardState | null>(null);
  private readonly busyState = signal(false);
  private readonly textsState = signal<TourTexts | null>(null);
  /** Роль, на вид якої людина щойно сама перемкнулась (чи відкрила «Нова гра»). */
  private readonly armed = signal<TourRole | null>(null);

  readonly dto = this.dtoState.asReadonly();
  readonly card = this.cardState.asReadonly();
  /** Перехід до кроку чи збереження вибору ще триває. */
  readonly busy = this.busyState.asReadonly();
  /** Тексти голосом чинного дизайну. */
  readonly texts = this.textsState.asReadonly();
  /** Навчання якої ролі запропонувати рядком. */
  readonly offer = computed<TourRole | null>(() => {
    const role = this.dtoState()?.roleOffer ?? null;
    return role && role === this.armed() && !this.cardState() && this.textsState() ? role : null;
  });

  private readonly userId = computed(() => (this.auth.isActive() ? this.auth.me()!.id : null));

  private started = false;
  private lastUser: number | null | undefined;
  private loading: Promise<boolean> | null = null;
  private pendingIndex = 0;
  private leaveCheck: ReturnType<typeof setInterval> | null = null;
  private loadedAt = -Infinity;
  private run: Run | null = null;
  /** Скасовує переходи й відповіді, що належать попередньому показу чи користувачу. */
  private token = 0;
  private loadSeq = 0;
  private textsTheme: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nav: Subscription | null = null;
  private lastPath = '';
  /** Перехід робить саме навчання. */
  private moving = false;
  private knownMode: ViewMode | null = null;
  private viewBefore: ViewMode | null = null;
  private viewSet: ViewMode | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor() {
    effect(() => {
      const id = this.userId();
      untracked(() => {
        if (this.started) this.onUser(id);
      });
    });
    effect(() => {
      const mode = this.viewMode.mode();
      untracked(() => this.onMode(mode));
    });
    // Дизайн змінили посеред навчання (чи рядка-пропозиції) — одразу інший провідник.
    effect(() => {
      const theme = this.theme.theme();
      const needed = this.cardState() !== null || this.armed() !== null;
      untracked(() => {
        if (needed && this.textsTheme !== theme) void this.loadTexts();
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.listen(false);
      this.stopLeaveCheck();
      this.cancelTimer();
      this.nav?.unsubscribe();
    });
  }

  /** Викликає хост навчання, коли сторінка вже показана. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.onUser(this.userId());
  }

  /** Для налаштувань: стан, якщо його ще немає (збій — лишається `null`, розділу немає). */
  async ensureLoaded(): Promise<void> {
    this.start();
    if (!this.dtoState() && this.userId() !== null) await this.load();
  }

  // ---- Дії картки ----

  async chooseRole(role: TourRoleChoice): Promise<void> {
    const token = this.token;
    if (!this.run || this.busyState()) return;
    this.busyState.set(true);
    const action: TourAction = { type: 'start', role };
    const dto = (await this.post(action)) ?? this.applyLocally(action);
    if (token !== this.token) return;
    this.busyState.set(false);
    const index = dto.step ? dto.steps.indexOf(dto.step) : -1;
    if (index < 0) {
      this.close();
      return;
    }
    // Доки кроку не відкрито, «зараз» — вітання.
    this.run.steps = dto.steps;
    this.run.index = 0;
    await this.enter(index);
  }

  async next(): Promise<void> {
    if (!this.run || this.busyState()) return;
    if (this.cardState()?.leaveTo) await this.enter(this.pendingIndex, true);
    else if (this.cardState()?.resume) await this.enter(this.run.index);
    else if (this.run.index + 1 < this.run.steps.length) await this.enter(this.run.index + 1);
    else this.end({ type: 'finish' });
  }

  async back(): Promise<void> {
    if (!this.run || this.busyState() || this.run.index === 0) return;
    await this.enter(this.run.index - 1);
  }

  /** «Залишитись» на сторінці з незбереженим. */
  stay(): void {
    if (!this.run) return;
    if (this.run.shown) this.show(this.run.asking);
    else this.postpone();
  }

  postpone(): void {
    this.end({ type: 'postpone' });
  }

  decline(): void {
    this.end({ type: 'decline' });
  }

  /** Кнопки налаштувань і рядка: відкрити одразу. `false` — не вдалося зберегти. */
  async open(
    action:
      | { type: 'reset' }
      | { type: 'resume' }
      | { type: 'startNew' }
      | { type: 'startRole'; role: TourRole },
  ): Promise<boolean> {
    if (this.run) this.close();
    this.cancelTimer();
    if (action.type === 'reset') this.usageHints.reset();
    const token = this.token;
    const dto = await this.post(action);
    if (!dto) return false;
    return token !== this.token || dto.steps.length === 0 || this.begin(dto, dto.step, null);
  }

  showOffer(): Promise<boolean> {
    const role = this.offer();
    return role ? this.open({ type: 'startRole', role }) : Promise.resolve(false);
  }

  dismissOffer(): void {
    this.armed.set(null);
    this.finishAction({ type: 'dismissRoleOffer' });
  }

  // ---- Коли відкривати ----

  private onUser(id: number | null): void {
    if (id === this.lastUser) return;
    this.lastUser = id;
    this.loading = null;
    if (this.run) this.close(false);
    this.cancelTimer();
    this.token++;
    this.loadSeq++;
    this.dtoState.set(null);
    this.armed.set(null);
    this.knownMode = this.viewMode.mode();
    this.watchNavigation();
    if (id !== null) void this.load().then((ok) => ok && this.consider(this.router.url === '/'));
  }

  private load(): Promise<boolean> {
    if (this.loading) return this.loading;
    const request = this.fetchDto().finally(() => {
      if (this.loading === request) this.loading = null;
    });
    this.loading = request;
    return request;
  }

  /** Перечитати стан; `false` — збій (зокрема бекенд без навчання) чи застаріла відповідь. */
  private async fetchDto(): Promise<boolean> {
    const seq = ++this.loadSeq;
    try {
      const dto = await firstValueFrom(this.api.get().pipe(timeout(REQUEST_TIMEOUT_MS)));
      if (seq !== this.loadSeq || !isTourDto(dto)) return false;
      this.loadedAt = performance.now();
      this.setDto(dto);
      return true;
    } catch {
      return false;
    }
  }

  private setDto(dto: TourDto): void {
    this.dtoState.set(dto);
    this.watchNavigation();
  }

  /** Роутер слухаємо, лише доки навчання чи пропозиція ще можуть відкритись. */
  private watchNavigation(): void {
    const dto = this.dtoState();
    const needed = !!dto && (dto.steps.length > 0 || dto.roleOffer !== null);
    if (!needed) {
      this.nav?.unsubscribe();
      this.nav = null;
      return;
    }
    if (this.nav) return;
    this.lastPath = pathOf(this.router.url);
    this.nav = this.router.events
      .pipe(filter((e) => e instanceof NavigationEnd))
      .subscribe((e) => this.onNavigated(e.urlAfterRedirects));
  }

  private onNavigated(url: string): void {
    const path = pathOf(url);
    // Захід на головну — з іншої сторінки й без параметрів: фільтри пошуку в адресі й посилання
    // з ними (зокрема `returnTo`) — не захід.
    const homeVisit = url === '/' && this.lastPath !== '/';
    const samePage = path === this.lastPath;
    this.lastPath = path;
    if (path === '/games/new' && this.dtoState()?.roleOffer === 'gm') this.arm('gm');
    if (this.run) {
      if (samePage || this.moving || this.ownPage(path)) this.recheckLeave();
      else this.end({ type: 'leave' });
      return;
    }
    if (path !== '/') this.cancelTimer();
    if (homeVisit) {
      this.cancelTimer();
      if (performance.now() - this.loadedAt < FRESH_MS) this.consider(true);
      else void this.load().then((ok) => ok && this.consider(true));
    }
  }

  /** Сторінка показаного кроку (чи того, про який питає картка). */
  private ownPage(path: string): boolean {
    const run = this.run!;
    const index = this.cardState()?.leaveTo ? this.pendingIndex : run.index;
    return TOUR_STEP_VIEWS[run.steps[index]!].route === path;
  }

  private consider(homeVisit: boolean): void {
    if (this.run || this.timer) return;
    const plan = this.plan(homeVisit);
    if (plan) this.schedule(plan, homeVisit);
  }

  private plan(homeVisit: boolean): Plan | null {
    const dto = this.dtoState();
    const id = this.userId();
    if (!dto || id === null) return null;
    const stored = readRun(id);
    if (stored) {
      const key = dto.steps.find((k) => k === stored.step);
      if (key && canResume(stored)) {
        const here = () => !QUIET_PAGES.test(pathOf(this.router.url));
        return { dto, key, stored, here };
      }
      // Закінчено деінде, вкладку відкрито знову чи скопійовано: далі вирішує сервер.
      clearRun();
      this.restoreView(stored.viewBefore, stored.viewSet);
    }
    if (!dto.due || !homeVisit || dto.steps.length === 0) return null;
    return { dto, key: dto.step, stored: null, here: () => pathOf(this.router.url) === '/' };
  }

  private schedule(first: Plan, homeVisit: boolean): void {
    let plan: Plan | null = first;
    let waited = false;
    const attempt = async () => {
      this.timer = null;
      if (!plan?.here()) return;
      if (!this.interrupted() && waited) {
        // Поки чекали, навчання могли показати чи закінчити деінде.
        waited = false;
        const user = this.lastUser;
        if (!(await this.load()) || user !== this.lastUser || this.run || this.timer) return;
        plan = this.plan(homeVisit);
        if (!plan?.here()) return;
      }
      if (this.interrupted()) {
        waited = true;
        this.timer = setTimeout(() => void attempt(), TOUR_RETRY_MS);
        return;
      }
      await this.begin(plan.dto, plan.key, plan);
    };
    this.timer = setTimeout(() => void attempt(), TOUR_START_DELAY_MS);
  }

  private interrupted(): boolean {
    return (
      this.router.currentNavigation() !== null ||
      this.dom.hidden() ||
      this.dom.overlayOpen() ||
      this.dom.typing()
    );
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ---- Показ ----

  /** `auto` — відкривається саме. `false` — тексти не завантажились. */
  private async begin(dto: TourDto, key: TourStepKey | null, auto: Plan | null): Promise<boolean> {
    if (this.run || dto.steps.length === 0) return true;
    const token = ++this.token;
    if (!(await this.loadTexts())) return false;
    if (token !== this.token) return true;
    const index = Math.max(0, key ? dto.steps.indexOf(key) : 0);
    this.viewBefore = auto?.stored?.viewBefore ?? null;
    this.viewSet = auto?.stored?.viewSet ?? null;
    this.run = { steps: dto.steps, index, shown: false, asking: false };
    this.listen(true);
    if (auto && this.mustMove(TOUR_STEP_VIEWS[dto.steps[index]!])) this.show(true);
    else await this.enter(index);
    return true;
  }

  private mustMove(step: TourStepView): boolean {
    return (
      (!!step.route && step.route !== pathOf(this.router.url)) ||
      (!!step.view && step.view !== this.viewMode.mode())
    );
  }

  /** Чи веде крок на іншу сторінку. */
  private leavesPage(step: TourStepView): boolean {
    if (step.route) return step.route !== pathOf(this.router.url);
    return !!step.view && !this.viewRouting.canSwitchInPlace(step.view);
  }

  private async enter(index: number, agreed = false): Promise<void> {
    const run = this.run;
    if (!run) return;
    const token = this.token;
    const cancelled = () => token !== this.token;
    const key = run.steps[index]!;
    const step = TOUR_STEP_VIEWS[key];
    if (!agreed && this.leavesPage(step) && this.unsaved.any()) {
      this.pendingIndex = index;
      this.cardState.set({ ...this.describe(run), resume: false, leaveTo: key });
      // Редактори не всі на сигналах: доки питаємо, перевіряємо, чи є ще що губити.
      this.leaveCheck ??= setInterval(() => this.recheckLeave(), LEAVE_CHECK_MS);
      return;
    }
    this.stopLeaveCheck();
    this.busyState.set(true);
    this.dom.closeMenu();
    await this.prepare(step, cancelled);
    if (!cancelled()) await this.dom.reveal(step, cancelled);
    if (cancelled()) return;
    run.index = index;
    this.busyState.set(false);
    this.show(false);
  }

  /** Сторінка й вид кроку. Перехід скасовано чи не вдався — картка покажеться тут, без підсвітки. */
  private async prepare(step: TourStepView, cancelled: () => boolean): Promise<void> {
    this.moving = true;
    try {
      if (step.route && step.route !== pathOf(this.router.url)) {
        if ((await this.router.navigateByUrl(step.route)) === false) return;
      }
      if (cancelled() || !step.view || step.view === this.viewMode.mode()) return;
      const before = this.viewMode.mode();
      this.knownMode = step.view;
      if (await this.viewRouting.switchTo(step.view)) {
        this.viewBefore ??= before;
        this.viewSet = step.view;
      }
    } catch {
      // Сторінка не завантажилась — крок лишається карткою.
    } finally {
      this.moving = false;
    }
  }

  private describe(run: Run): Omit<TourCardState, 'resume' | 'leaveTo'> {
    const key = run.steps[run.index]!;
    return {
      key,
      position: run.steps.length > 1 ? { n: run.index + 1, total: run.steps.length } : null,
      first: run.index === 0,
      last: key !== TOUR_WELCOME && run.index === run.steps.length - 1,
    };
  }

  /** Збережено чи людина вже пішла зі сторінки — питати нема про що: назад до кроку. */
  private recheckLeave(): void {
    const run = this.run;
    if (!run || !this.cardState()?.leaveTo) {
      this.stopLeaveCheck();
      return;
    }
    const step = TOUR_STEP_VIEWS[run.steps[this.pendingIndex]!];
    if (this.leavesPage(step) && this.unsaved.any()) return;
    if (run.shown) {
      this.show(run.asking, true);
    } else {
      // Ще нічого не показано: «Продовжимо?» замість переходу без дії людини.
      run.index = this.pendingIndex;
      this.show(true, true);
    }
  }

  private stopLeaveCheck(): void {
    if (this.leaveCheck) clearInterval(this.leaveCheck);
    this.leaveCheck = null;
  }

  private show(resume: boolean, quiet = false): void {
    this.stopLeaveCheck();
    const run = this.run!;
    const card = this.describe(run);
    const { key } = card;
    run.shown = true;
    run.asking = resume;
    this.cardState.set({ ...card, resume, leaveTo: null, quiet });
    this.remember(key, false);
    this.preloadNext(run);
    const token = this.token;
    void this.post({ type: 'see', key }).then((dto) => {
      // Закінчено в іншій вкладці.
      if (dto && token === this.token && this.run === run && dto.steps.length === 0) this.close();
    });
  }

  /** Сторінки наступних кроків; на вітанні роль ще не обрана — всі, що в навчанні є. */
  private preloadNext(run: Run): void {
    const key = run.steps[run.index]!;
    const next =
      key === TOUR_WELCOME
        ? (Object.keys(TOUR_STEP_VIEWS) as TourStepKey[])
        : run.steps.slice(run.asking ? run.index : run.index + 1);
    const here = pathOf(this.router.url);
    const routes = next.map((k) => TOUR_STEP_VIEWS[k].route).filter((r) => r !== undefined);
    this.preload.ahead([...new Set(routes)].filter((r) => r !== here));
  }

  private end(action: TourAction): void {
    if (!this.run) return;
    this.finishAction(action);
    this.close();
  }

  private close(restoreView = true): void {
    this.token++;
    this.run = null;
    this.listen(false);
    this.stopLeaveCheck();
    this.dom.closeMenu();
    this.busyState.set(false);
    this.cardState.set(null);
    clearRun();
    const { viewBefore, viewSet } = this;
    this.viewBefore = this.viewSet = null;
    if (restoreView) this.restoreView(viewBefore, viewSet);
  }

  /**
   * Вид до навчання — лише якщо його відтоді не перемкнула сама людина й для цього не треба
   * йти зі сторінки.
   */
  private restoreView(before: ViewMode | null, set: ViewMode | null): void {
    const mode = this.viewMode.mode();
    if (!before || before === mode || set !== mode) return;
    if (!this.viewRouting.canSwitchInPlace(before)) return;
    this.knownMode = before;
    this.viewRouting.switchTo(before).catch(() => undefined);
  }

  private remember(step: TourStepKey, left: boolean): void {
    const u = this.userId();
    if (u === null) return;
    const { viewBefore, viewSet } = this;
    writeRun({ u, step, viewBefore, viewSet, at: Date.now(), left });
  }

  /**
   * Сторінку залишають: на сервері — перенесено, у вкладці — позначка часу. Перезавантаження чи
   * швидке повернення продовжує показ; перенесений стан йому не заважає — кроки рахуються.
   */
  private readonly onPageHide = () => {
    const run = this.run;
    if (!run) return;
    this.remember(run.steps[run.index]!, true);
    this.api.actAndLeave({ type: 'leave', tab: true });
  };

  /** Сторінку повернуто з кешу браузера (bfcache): вона знову відкрита, запис — не «залишено». */
  private readonly onPageShow = (e: PageTransitionEvent) => {
    const run = this.run;
    if (e.persisted && run) this.remember(run.steps[run.index]!, false);
  };

  private listen(on: boolean): void {
    if (on) {
      this.win?.addEventListener('pagehide', this.onPageHide);
      this.win?.addEventListener('pageshow', this.onPageShow);
    } else {
      this.win?.removeEventListener('pagehide', this.onPageHide);
      this.win?.removeEventListener('pageshow', this.onPageShow);
    }
  }

  // ---- Вид і пропозиція ----

  private onMode(mode: ViewMode): void {
    const known = this.knownMode;
    this.knownMode = mode;
    if (known === null || known === mode || this.run) return;
    if (this.armed() && this.armed() !== mode) {
      // Рядок бачили й пішли з виду, не відповівши: більше не пропонуємо.
      if (this.offer()) this.dismissOffer();
      else this.armed.set(null);
      return;
    }
    const role = this.dtoState()?.roleOffer;
    if (role === mode) this.arm(role);
  }

  private arm(role: TourRole): void {
    this.armed.set(role);
  }

  // ---- Запити й тексти ----

  /** Дії йдуть по черзі; `null` — не вдалося чи тим часом змінився користувач. */
  private post(action: TourAction): Promise<TourDto | null> {
    const id = this.userId();
    const result = this.queue.then(async () => {
      if (id === null || id !== this.userId()) return null;
      try {
        const dto = await firstValueFrom(this.api.act(action).pipe(timeout(REQUEST_TIMEOUT_MS)));
        if (id !== this.userId() || !isTourDto(dto)) return null;
        this.loadSeq++; // відповідь на раніший GET уже застаріла
        this.setDto(dto);
        return dto;
      } catch {
        return null;
      }
    });
    this.queue = result;
    return result;
  }

  /** Дія, після якої навчання тут уже не показуємо: збій — локально й один повтор згодом. */
  private finishAction(action: TourAction): void {
    const id = this.userId();
    void this.post(action).then((dto) => {
      if (dto || id === null || id !== this.userId()) return;
      this.applyLocally(action);
      setTimeout(() => {
        if (id === this.userId() && !this.run) void this.post(action);
      }, RETRY_ACTION_MS);
    });
  }

  /** Немає зв'язку: той самий перехід стану на місці, щоб навчання йшло далі. */
  private applyLocally(action: TourAction): TourDto {
    const now = new Date();
    const dto = tourDto(applyTour(this.dtoState()?.state ?? null, action, now), now);
    this.setDto(dto);
    return dto;
  }

  private async loadTexts(): Promise<boolean> {
    const theme = this.theme.theme();
    if (this.textsTheme === theme && this.textsState()) return true;
    this.textsTheme = theme;
    try {
      const texts = await loadTourTexts(this.source, theme);
      if (this.textsTheme === theme) this.textsState.set(texts);
      return true;
    } catch {
      if (this.textsTheme === theme) this.textsTheme = null;
      return this.textsState() !== null;
    }
  }
}

/** Відповідь інакшої форми (проксі, старий чи новіший бекенд) — навчання просто немає. */
function isTourDto(v: unknown): v is TourDto {
  const d = v as Partial<TourDto> | null;
  return (
    !!d &&
    Array.isArray(d.steps) &&
    Array.isArray(d.roleTraining) &&
    d.steps.every((k) => Object.hasOwn(TOUR_STEP_VIEWS, k))
  );
}
