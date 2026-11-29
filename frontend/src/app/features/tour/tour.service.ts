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
import { clearRun, readRun, writeRun } from '../../core/tour/tour-run-storage';
import { ViewModeRouting } from '../../core/view-mode/view-mode-routing';
import { ViewModeStore } from '../../core/view-mode/view-mode.store';
import { ThemeService } from '../../theming/theme.service';
import { TourDom } from './tour-dom';
import { TOUR_STEP_VIEWS, type TourStepView } from './tour-steps';
import { TOUR_TEXT_SOURCE, type TourTexts, loadTourTexts } from './tour-texts';

/** Пауза перед автозапуском (сторінка вже показана й спокійна) і між спробами, коли заважають. */
export const TOUR_START_DELAY_MS = 1200;
export const TOUR_RETRY_MS = 1000;
const REQUEST_TIMEOUT_MS = 10_000;
/** Повтор дії, що закінчує чи переносить навчання, якщо мережа підвела. */
const RETRY_ACTION_MS = 5_000;

/** Картка, яку видно зараз. */
export interface TourCardState {
  key: TourStepKey;
  /** Порядковий номер із `total`; `null` — ролі ще не вибрано, кроків не знаємо. */
  position: { n: number; total: number } | null;
  first: boolean;
  last: boolean;
  /** «Продовжимо навчання?» — крок на іншій сторінці чи в іншому виді: спершу згода. */
  resume: boolean;
}

interface Run {
  steps: readonly TourStepKey[];
  index: number;
}

/** Сторінки, де навчання саме не продовжується після перезавантаження. */
const QUIET_PAGES = /^\/(login|complete-profile|account\/restore|admin)(\/|$)/;

const pathOf = (url: string) => url.split(/[?#]/, 1)[0]!;

/**
 * Навчання нового користувача (План 35): коли відкрити, який крок показати, перехід на його
 * сторінку й вид, «Далі / Назад / Перенести / Відмовитись». Стан — на акаунті (`/api/me/tour`),
 * час — лише серверний. Будь-який збій — тихо: сайт працює й без навчання. Доки показувати
 * нічого (пройдено, відмова, наявний користувач), слухачів немає.
 */
@Injectable({ providedIn: 'root' })
export class TourService {
  private readonly api = inject(TourApi);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly viewMode = inject(ViewModeStore);
  private readonly viewRouting = inject(ViewModeRouting);
  private readonly theme = inject(ThemeService);
  private readonly source = inject(TOUR_TEXT_SOURCE);
  private readonly dom = inject(TourDom);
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
  private run: Run | null = null;
  /** Скасовує переходи й відповіді, що належать попередньому показу чи користувачу. */
  private token = 0;
  private loadSeq = 0;
  private textsTheme: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nav: Subscription | null = null;
  private lastPath = '';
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
      this.win?.removeEventListener('pagehide', this.onPageHide);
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
    this.run = { steps: dto.steps, index };
    await this.enter(index);
  }

  async next(): Promise<void> {
    if (!this.run || this.busyState()) return;
    if (this.cardState()?.resume) await this.enter(this.run.index);
    else if (this.run.index + 1 < this.run.steps.length) await this.enter(this.run.index + 1);
    else this.end({ type: 'finish' });
  }

  async back(): Promise<void> {
    if (!this.run || this.busyState() || this.run.index === 0) return;
    await this.enter(this.run.index - 1);
  }

  postpone(): void {
    this.end({ type: 'postpone' });
  }

  decline(): void {
    this.end({ type: 'decline' });
  }

  /** Кнопки налаштувань і рядка: відкрити одразу. `false` — не вдалося зберегти. */
  async open(
    action: { type: 'reset' } | { type: 'startNew' } | { type: 'startRole'; role: TourRole },
  ): Promise<boolean> {
    if (this.run) this.close();
    this.cancelTimer();
    const token = this.token;
    const dto = await this.post(action);
    if (!dto) return false;
    if (token === this.token) await this.begin(dto, dto.step, false);
    return true;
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

  /** Перечитати стан; `false` — збій (зокрема бекенд без навчання) чи застаріла відповідь. */
  private async load(): Promise<boolean> {
    const seq = ++this.loadSeq;
    try {
      const dto = await firstValueFrom(this.api.get().pipe(timeout(REQUEST_TIMEOUT_MS)));
      if (seq !== this.loadSeq || !isTourDto(dto)) return false;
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
    this.lastPath = path;
    if (path === '/games/new' && this.dtoState()?.roleOffer === 'gm') this.arm('gm');
    if (this.run) return;
    if (path !== '/') this.cancelTimer();
    if (homeVisit) {
      this.cancelTimer();
      void this.load().then((ok) => ok && this.consider(true));
    }
  }

  private consider(homeVisit: boolean): void {
    const dto = this.dtoState();
    const id = this.userId();
    if (!dto || id === null || this.run || this.timer) return;
    const stored = readRun(id);
    const resumeAt = stored ? dto.steps.find((k) => k === stored.step) : undefined;
    if (stored && !resumeAt) clearRun(); // закінчено в іншій вкладці
    if (stored && resumeAt) {
      this.viewBefore = stored.viewBefore;
      this.viewSet = stored.viewSet;
      this.schedule(dto, resumeAt, () => !QUIET_PAGES.test(pathOf(this.router.url)));
    } else if (dto.due && homeVisit && dto.steps.length > 0) {
      this.schedule(dto, dto.step, () => pathOf(this.router.url) === '/');
    }
  }

  private schedule(dto: TourDto, key: TourStepKey | null, here: () => boolean): void {
    const attempt = () => {
      this.timer = null;
      if (!here()) return;
      const blocked =
        this.router.currentNavigation() !== null ||
        this.dom.hidden() ||
        this.dom.overlayOpen() ||
        this.dom.typing();
      if (blocked) this.timer = setTimeout(attempt, TOUR_RETRY_MS);
      else void this.begin(dto, key, true);
    };
    this.timer = setTimeout(attempt, TOUR_START_DELAY_MS);
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ---- Показ ----

  private async begin(dto: TourDto, key: TourStepKey | null, auto: boolean): Promise<void> {
    if (this.run || dto.steps.length === 0) return;
    const token = ++this.token;
    if (!(await this.loadTexts()) || token !== this.token) return;
    const index = Math.max(0, key ? dto.steps.indexOf(key) : 0);
    this.run = { steps: dto.steps, index };
    this.win?.addEventListener('pagehide', this.onPageHide);
    if (auto && this.mustMove(TOUR_STEP_VIEWS[dto.steps[index]!])) this.show(true);
    else await this.enter(index);
  }

  private mustMove(step: TourStepView): boolean {
    return (
      (!!step.route && step.route !== pathOf(this.router.url)) ||
      (!!step.view && step.view !== this.viewMode.mode())
    );
  }

  private async enter(index: number): Promise<void> {
    const run = this.run;
    if (!run) return;
    const token = this.token;
    const cancelled = () => token !== this.token;
    const step = TOUR_STEP_VIEWS[run.steps[index]!];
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
    }
  }

  private show(resume: boolean): void {
    const run = this.run!;
    const key = run.steps[run.index]!;
    this.cardState.set({
      key,
      position: run.steps.length > 1 ? { n: run.index + 1, total: run.steps.length } : null,
      first: run.index === 0,
      last: key !== TOUR_WELCOME && run.index === run.steps.length - 1,
      resume,
    });
    const u = this.userId();
    if (u !== null) {
      writeRun({ u, step: key, viewBefore: this.viewBefore, viewSet: this.viewSet });
    }
    const token = this.token;
    void this.post({ type: 'see', key }).then((dto) => {
      // Закінчено в іншій вкладці.
      if (dto && token === this.token && this.run === run && dto.steps.length === 0) this.close();
    });
  }

  private end(action: TourAction): void {
    if (!this.run) return;
    this.finishAction(action);
    this.close();
  }

  private close(restoreView = true): void {
    this.token++;
    this.run = null;
    this.win?.removeEventListener('pagehide', this.onPageHide);
    this.dom.closeMenu();
    this.busyState.set(false);
    this.cardState.set(null);
    clearRun();
    const { viewBefore, viewSet } = this;
    this.viewBefore = this.viewSet = null;
    // Вид повертаємо, лише якщо відтоді його не перемкнула сама людина.
    const mode = this.viewMode.mode();
    if (!restoreView || !viewBefore || viewBefore === mode || viewSet !== mode) return;
    this.knownMode = viewBefore;
    this.viewRouting.switchTo(viewBefore).catch(() => undefined);
  }

  /**
   * Вкладку закривають (чи перезавантажують): на сервері — «Перенести». Після перезавантаження
   * показ продовжується із `sessionStorage`; перенесений стан йому не заважає — кроки рахуються.
   */
  private readonly onPageHide = () => this.api.actAndLeave({ type: 'postpone' });

  // ---- Вид і пропозиція ----

  private onMode(mode: ViewMode): void {
    const known = this.knownMode;
    this.knownMode = mode;
    if (known === null || known === mode || this.run) return;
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
