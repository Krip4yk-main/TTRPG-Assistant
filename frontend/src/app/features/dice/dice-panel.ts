import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import {
  DICE_EXPR_MAX,
  DICE_CHANCE_MODES,
  chanceAtLeast,
  chanceOf,
  diceStats,
  type DiceChanceMode,
  parseDice,
  partsToTerms,
  type DiceRollPart,
  type GameChangedPing,
  type GameRollDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../core/api/api-error';
import { AuthStore } from '../../core/auth/auth.store';
import { formatDateTime, viewerTimeZone } from '../../core/i18n/dates';
import { GAME_CHANGED } from '../../core/realtime/change-watcher';
import { SocketService } from '../../core/realtime/socket.service';
import { ThemeService } from '../../theming/theme.service';
import { DiceApi, formatChance, formatMean, histogram } from './dice';
import { DICE_TRAY_ENABLED, DiceTray } from './dice-tray';

/** Який шанс показано біля кидків — пам'ятає браузер. */
const CHANCE_KEY = 'nri.dice.chance';

function readChanceMode(): DiceChanceMode {
  try {
    const v = localStorage.getItem(CHANCE_KEY);
    return (DICE_CHANCE_MODES as readonly string[]).includes(v ?? '')
      ? (v as DiceChanceMode)
      : 'atLeast';
  } catch {
    return 'atLeast';
  }
}

/** Кубики, що додаються кнопками. */
const QUICK = [4, 6, 8, 10, 12, 20, 100] as const;

/**
 * Кубики гри: майстер і учасники кидають вирази на кшталт `1d6+1d20+5`, усі бачать хто,
 * що й з яким результатом. Кидає сервер; стрічка оновлюється сама (пінг `rolls`). Прихований
 * кидок майстра бачить лише він, гравця — він і майстер; крит/провал — за правилами системи.
 */
@Component({
  selector: 'nri-dice-panel',
  imports: [MatButtonModule, TranslatePipe, DiceTray],
  templateUrl: './dice-panel.html',
  styleUrl: './dice-panel.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DicePanel {
  private readonly api = inject(DiceApi);
  private readonly socket = inject(SocketService);
  private readonly auth = inject(AuthStore);
  private readonly themes = inject(ThemeService);

  readonly gameId = input.required<number>();
  /** Глядач — майстер гри: прихований кидок бачить лише він. */
  readonly gm = input(false);

  protected readonly quick = QUICK;
  protected readonly exprMax = DICE_EXPR_MAX;
  protected readonly expression = signal('1d20');
  protected readonly target = signal<number | null>(null);
  protected readonly rolls = signal<GameRollDto[]>([]);
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  /** Є старіші кидки за останнім у стрічці — довантажуються при прокрутці до кінця. */
  protected readonly hasMore = signal(false);
  protected readonly moreState = signal<'idle' | 'loading' | 'error'>('idle');
  protected readonly busy = signal(false);
  /** Шанс біля кидків: «стільки або більше» → «або менше» → «рівно стільки» (натискання). */
  protected readonly chanceMode = signal<DiceChanceMode>(readChanceMode());
  /** Прихований кидок (План 55): майстрів — лише йому, гравця — йому й майстру. */
  protected readonly hidden = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Лоток: останній кидок кубиками й плашками; `fresh` — щойно з'явився, тож котиться. */
  protected readonly tray = signal<{ roll: GameRollDto; fresh: boolean } | null>(null);
  protected readonly trayEnabled: boolean = DICE_TRAY_ENABLED;
  /** Анімація кидка: налаштування вигляду (План 57) і системне «зменшення руху». */
  protected readonly animate = computed(
    () =>
      this.themes.uiPrefs().diceAnimation !== false &&
      !(typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches),
  );
  /** Кидки, що з'явилися після першого завантаження — підсвічуються. */
  protected readonly fresh = signal<ReadonlySet<number>>(new Set());
  /** Найновіший такий кидок — для озвучення (сама стрічка не «жива»: довантаження не зачитується). */
  protected readonly announced = computed(() => {
    const fresh = this.fresh();
    return this.rolls().find((r) => fresh.has(r.id)) ?? null;
  });

  protected readonly parsed = computed(() => parseDice(this.expression()));
  protected readonly stats = computed(() => {
    const p = this.parsed();
    return p.ok ? diceStats(p.terms) : null;
  });
  protected readonly bars = computed(() => {
    const s = this.stats();
    return s && s.max > s.min ? histogram(s) : [];
  });
  /** Шанс «не менше X» для поля «ціль». */
  protected readonly targetChance = computed(() => {
    const s = this.stats();
    const t = this.target();
    return s && t !== null ? formatChance(chanceAtLeast(s, t)) : null;
  });

  private readonly zone = computed(() => viewerTimeZone(this.auth.me()));
  private loadedFor: number | null = null;
  private readonly feedEl = viewChild<ElementRef<HTMLElement>>('feed');
  private readonly moreEl = viewChild<ElementRef<HTMLElement>>('more');
  private observer: IntersectionObserver | null = null;

  constructor() {
    // Нескінченна прокрутка: «маяк» у кінці стрічки видно в її власній прокрутці — довантажуємо.
    effect((onCleanup) => {
      const root = this.feedEl()?.nativeElement;
      const el = this.moreEl()?.nativeElement;
      if (!root || !el || typeof IntersectionObserver === 'undefined') return;
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting) && this.moreState() === 'idle')
            void this.loadMore();
        },
        { root, rootMargin: '0px 0px 160px 0px' },
      );
      observer.observe(el);
      this.observer = observer;
      onCleanup(() => {
        observer.disconnect();
        if (this.observer === observer) this.observer = null;
      });
    });
    effect(() => {
      const id = this.gameId();
      untracked(() => void this.load(id));
    });
    const subs = [
      this.socket.on<GameChangedPing>(GAME_CHANGED).subscribe((ping) => {
        if (ping?.scope === 'rolls' && ping.gameId === this.gameId()) void this.load(ping.gameId);
      }),
      // Пінги за час розриву втрачено — перечитуємо.
      this.socket.connected$.subscribe(() => void this.load(this.gameId())),
    ];
    inject(DestroyRef).onDestroy(() => subs.forEach((s) => s.unsubscribe()));
  }

  protected input(e: Event): void {
    this.expression.set((e.target as HTMLInputElement).value);
    this.error.set(null);
  }

  protected targetInput(e: Event): void {
    const raw = (e.target as HTMLInputElement).value.trim();
    const n = Number(raw);
    this.target.set(raw !== '' && Number.isInteger(n) ? n : null);
  }

  /** Кнопка кубика: `+1dN`, або на один більше, якщо такий уже є (`1d6` → `2d6`). */
  protected add(sides: number): void {
    const p = this.parsed();
    if (!p.ok) {
      this.expression.set(`1d${sides}`);
      return;
    }
    const terms = p.terms.map((t) => ({ ...t }));
    const same = terms.find((t) => t.kind === 'dice' && t.sign > 0 && t.sides === sides);
    if (same && same.kind === 'dice') same.count++;
    else terms.push({ kind: 'dice', sign: 1, count: 1, sides });
    // Числа — у кінець, як звично пишуть: `1d20 + 1d6 + 5`.
    terms.sort((a, b) => (a.kind === 'number' ? 1 : 0) - (b.kind === 'number' ? 1 : 0));
    const next = parseDice(
      terms
        .map(
          (t) =>
            `${t.sign < 0 ? '-' : '+'}${t.kind === 'dice' ? `${t.count}d${t.sides}` : t.value}`,
        )
        .join(''),
    );
    if (next.ok) this.expression.set(next.text);
  }

  protected async roll(): Promise<void> {
    const p = this.parsed();
    if (this.busy()) return;
    if (!p.ok) {
      this.error.set(`dice.errors.${p.error}`);
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      const roll = await firstValueFrom(this.api.roll(this.gameId(), p.text, this.hidden()));
      this.expression.set(p.text);
      this.rolls.update((list) => (list.some((r) => r.id === roll.id) ? list : [roll, ...list]));
      this.fresh.update((s) => new Set(s).add(roll.id));
      this.tray.set({ roll, fresh: true });
    } catch (err) {
      const e = toApiError(err);
      this.error.set(e.code === 'DICE_INVALID' ? 'errors.DICE_INVALID' : `errors.${e.code}`);
    } finally {
      this.busy.set(false);
    }
  }

  protected retry(): void {
    void this.load(this.gameId());
  }

  protected when(r: GameRollDto): string {
    return formatDateTime(r.createdAt, this.zone());
  }

  protected mean(n: number): string {
    return formatMean(n);
  }

  /** Шанс отримати те, що випало, тим самим виразом — у вибраному режимі. */
  protected chanceOf(r: GameRollDto): string {
    return formatChance(chanceOf(diceStats(partsToTerms(r.parts)), r.total, this.chanceMode()));
  }

  /** Наступний режим шансу (для всієї стрічки). */
  protected nextChanceMode(): void {
    const i = DICE_CHANCE_MODES.indexOf(this.chanceMode());
    const next = DICE_CHANCE_MODES[(i + 1) % DICE_CHANCE_MODES.length]!;
    this.chanceMode.set(next);
    try {
      localStorage.setItem(CHANCE_KEY, next);
    } catch {
      // Сховище недоступне — режим до перезавантаження.
    }
  }

  /** `2d6 (3, 5)`, `− 1d4 (2)`, `+ 5`. */
  protected partText(p: DiceRollPart, first: boolean): string {
    const sign = p.sign < 0 ? '− ' : first ? '' : '+ ';
    const body =
      p.kind === 'number'
        ? String(p.value)
        : `${p.values.length}d${p.sides} (${p.values.join(', ')})`;
    return sign + body;
  }

  /** Наступна сторінка старіших кидків (кнопка в кінці стрічки або прокрутка до неї). */
  protected async loadMore(): Promise<void> {
    const id = this.gameId();
    const last = this.rolls().at(-1);
    if (!this.hasMore() || !last || this.moreState() === 'loading') return;
    this.moreState.set('loading');
    try {
      const page = await firstValueFrom(this.api.list(id, last.id));
      if (id !== this.gameId()) return;
      this.rolls.update((list) => {
        const known = new Set(list.map((r) => r.id));
        return [...list, ...page.items.filter((r) => !known.has(r.id))];
      });
      this.hasMore.set(page.hasMore);
      this.moreState.set('idle');
      this.recheckMore();
    } catch {
      if (id === this.gameId()) this.moreState.set('error');
    }
  }

  /** Перепідписка — observer заново скаже, чи «маяк» досі видно (сторінка могла не заповнити стрічку). */
  private recheckMore(): void {
    const el = this.moreEl()?.nativeElement;
    if (!this.observer || !el) return;
    this.observer.unobserve(el);
    this.observer.observe(el);
  }

  private async load(id: number): Promise<void> {
    try {
      const { items, hasMore } = await firstValueFrom(this.api.list(id));
      if (id !== this.gameId()) return;
      // Уже довантажене нижче нової першої сторінки лишається (і його hasMore теж).
      const oldest = items.at(-1)?.id;
      const below =
        this.loadedFor === id && oldest !== undefined
          ? this.rolls().filter((r) => r.id < oldest)
          : [];
      if (this.loadedFor === id) {
        const known = new Set(this.rolls().map((r) => r.id));
        const added = items.filter((r) => !known.has(r.id)).map((r) => r.id);
        if (added.length) {
          this.fresh.update((s) => new Set([...s, ...added]));
          // Новий кидок іншого учасника — у лоток (свій уже там).
          const newest = items.find((r) => added.includes(r.id));
          if (newest && newest.id !== this.tray()?.roll.id)
            this.tray.set({ roll: newest, fresh: true });
        }
      } else if (items[0]) {
        this.tray.set({ roll: items[0], fresh: false });
      }
      if (this.loadedFor !== id) this.moreState.set('idle');
      this.loadedFor = id;
      this.rolls.set([...items, ...below]);
      if (!below.length) this.hasMore.set(hasMore);
      this.state.set('ready');
    } catch {
      if (this.state() === 'loading') this.state.set('error');
    }
  }
}
