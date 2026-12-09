import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import {
  APPLICATION_STATUSES,
  FINISHED_APPLICATION_STATUSES,
  isRestrictedGame,
  type ApplicationStatus,
  type FinishedApplicationStatus,
  type GameCardDto,
  type MyApplicationDto,
  type MyApplicationsOverviewDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { ApplicationsApi } from '../../../core/applications/applications.api';
import { AuthStore } from '../../../core/auth/auth.store';
import { ChangeWatcher } from '../../../core/realtime/change-watcher';
import { changedKeys, Highlighter } from '../../../core/realtime/highlight';
import { ViewsService } from '../../../core/views/views.service';
import { UpdateBanner } from '../../../shared/update-banner/update-banner';
import { LoadMore, type LoadMoreState } from '../../../shared/load-more/load-more';
import { Slot } from '../../../theming/slot';
import type { SlotLinkAction } from '../../../theming/slots';
import { GameCard } from '../../search/game-card/game-card';
import { formatDateTime, viewerTimeZone } from '../../../core/i18n/dates';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';

const HEADER_ACTIONS: readonly SlotLinkAction[] = [
  { id: 'my-games', labelKey: 'shell.myGames', icon: 'casino', link: '/my-games', primary: false },
];
const EMPTY_ACTION: SlotLinkAction = {
  id: 'find-game',
  labelKey: 'games.applications.my.find',
  icon: null,
  link: '/',
  primary: true,
};

/** Живі групи (усі вже на сторінці): скільки видно одразу й скільки додає прокрутка до кінця. */
export const APPLICATIONS_PAGE = 12;

/** Завершена заявка — її група приходить із сервера сторінками (План 77). */
export function isFinished(s: GroupKey): s is FinishedApplicationStatus {
  return (FINISHED_APPLICATION_STATUSES as readonly string[]).includes(s);
}

/** Повідомлення сторінки: ключ i18n. */
interface Message {
  kind: 'error' | 'info';
  key: string;
}

/** Група сторінки: статус заявки або `archive` — прийняті, що вже в минулому. */
export type GroupKey = ApplicationStatus | 'archive';

interface Group {
  status: GroupKey;
  items: MyApplicationDto[];
}

/** Порядок груп: архів прийнятих — останнім. */
const GROUP_ORDER: readonly GroupKey[] = [...APPLICATION_STATUSES, 'archive'];

/**
 * Прийнята заявка вже в минулому: гра завершена чи скасована, або людина більше не в ній
 * (вийшла, виключили, заблокували) — у «Архів», а не в «Зараз граю».
 */
export function isArchived(a: MyApplicationDto): boolean {
  if (a.status !== 'approved') return false;
  if (a.membership && a.membership !== 'active') return true;
  // Прихована гра (вік) статусу не має — лишається в «Зараз граю».
  const status = 'status' in a.game ? a.game.status : null;
  return status === 'finished' || status === 'cancelled';
}

/** Група заявки на сторінці. */
export function groupOf(a: MyApplicationDto): GroupKey {
  return isArchived(a) ? 'archive' : a.status;
}

/** «Статус змінено …» — лише коли рішення ухвалили пізніше за подання (а не тієї ж хвилини). */
export function decidedLater(a: MyApplicationDto): boolean {
  if (!a.decidedAt) return false;
  return Date.parse(a.decidedAt) - Date.parse(a.createdAt) >= 60_000;
}

/**
 * «Мої заявки» (`/my-applications`): заявки гравця за статусами (`pending` першими), дошкою, як
 * «Мої ігри»: тематична картка гри, під нею стан заявки й розгорнуті подробиці (у `pending`), відповіді майстра на мої обмеження,
 * причина скасування й «Відкликати» для `pending`.
 */
@Component({
  selector: 'nri-my-applications',
  imports: [MatButtonModule, MatIconModule, TranslatePipe, UpdateBanner, Slot, GameCard, LoadMore],
  templateUrl: './my-applications.html',
  styleUrl: './my-applications.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MyApplications {
  private readonly api = inject(ApplicationsApi);
  private readonly auth = inject(AuthStore);
  private readonly dialog = inject(MatDialog);

  protected readonly headerActions = HEADER_ACTIONS;
  protected readonly emptyAction = EMPTY_ACTION;
  protected readonly items = signal<MyApplicationDto[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busyId = signal<number | null>(null);
  /** Скільки заявок показано в живих групах (решта — при прокрутці до кінця групи). */
  private readonly limits = signal<Partial<Record<GroupKey, number>>>({});
  /** Завершені групи: курсор наступної сторінки, стан довантаження, скільки їх усього. */
  private readonly cursors = signal<MyApplicationsOverviewDto['more']>({});
  private readonly moreStates = signal<Partial<Record<FinishedApplicationStatus, LoadMoreState>>>(
    {},
  );
  private readonly totals = signal<MyApplicationsOverviewDto['totals']>({});
  protected readonly message = signal<Message | null>(null);
  protected readonly seen = inject(ViewsService).tracker('application');
  protected readonly flash = new Highlighter<number>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  /**
   * Пінги в особисту кімнату автора — будь-якої гри: `applications` і `members` (виключення чи
   * вихід змінюють другий бейдж).
   */
  private readonly watch = inject(ChangeWatcher).open({ scopes: ['applications', 'members'] });
  protected readonly hasUpdates = computed(() => this.watch.pending().size > 0);
  protected readonly refreshing = signal(false);

  protected readonly decidedLater = decidedLater;

  /** Непорожні групи в порядку `GROUP_ORDER`; у групі — новіші першими. */
  protected readonly groups = computed<Group[]>(() => {
    const list = this.items() ?? [];
    return GROUP_ORDER.map((status) => ({
      status,
      items: list
        .filter((a) => groupOf(a) === status)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    })).filter((g) => g.items.length > 0);
  });

  /** Скільки заявок у групі всього (завершені — за сервером: на сторінці може бути лише частина). */
  protected total(group: Group): number {
    const s = group.status;
    return isFinished(s) ? Math.max(this.totals()[s] ?? 0, group.items.length) : group.items.length;
  }

  /** Чи є в групі ще що показати: живі — уже на сторінці, завершені — на сервері. */
  protected hasMore(group: Group): boolean {
    const s = group.status;
    if (isFinished(s)) return this.cursors()[s] !== undefined;
    return group.items.length > this.shown(group).length;
  }

  protected moreState(group: Group): LoadMoreState {
    const s = group.status;
    return isFinished(s) ? (this.moreStates()[s] ?? 'idle') : 'idle';
  }

  /** Наступна порція групи: живі — показати ще, завершені — сторінка з сервера. */
  protected async more(group: Group): Promise<void> {
    const s = group.status;
    if (!isFinished(s)) {
      this.showMore(s);
      return;
    }
    const before = this.cursors()[s];
    if (before === undefined || this.moreStates()[s] === 'loading') return;
    this.moreStates.update((m) => ({ ...m, [s]: 'loading' }));
    try {
      const page = await firstValueFrom(this.api.history(s, before));
      this.items.update((list) => {
        const known = new Set((list ?? []).map((a) => a.id));
        return [...(list ?? []), ...page.items.filter((a) => !known.has(a.id))];
      });
      this.seen.track(page.items);
      this.cursors.update((m) => withCursor(m, s, page.nextCursor));
      this.moreStates.update((m) => ({ ...m, [s]: 'idle' }));
    } catch (err) {
      const unauthenticated = toApiError(err).code === 'UNAUTHENTICATED';
      this.moreStates.update((m) => ({ ...m, [s]: unauthenticated ? 'idle' : 'error' }));
    }
  }

  /** Видимі заявки групи; підсвічена (щойно змінена) видна завжди. */
  protected shown(group: Group): MyApplicationDto[] {
    // Завершені — усе, що вже прийшло з сервера (порціями по сторінці).
    if (isFinished(group.status)) return group.items;
    const n = this.limits()[group.status] ?? APPLICATIONS_PAGE;
    const flashed = this.flash.keys();
    return group.items.filter((a, i) => i < n || flashed.has(a.id));
  }

  protected showMore(status: GroupKey): void {
    this.limits.update((l) => ({
      ...l,
      [status]: (l[status] ?? APPLICATIONS_PAGE) + APPLICATIONS_PAGE,
    }));
  }

  /** Швидкий перехід до групи: прокрутка й фокус на її заголовок. */
  protected jump(status: GroupKey): void {
    const h = this.host.nativeElement.querySelector<HTMLElement>(`#group-${status}`);
    h?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    h?.focus({ preventScroll: true });
  }

  constructor() {
    void this.load();
    inject(DestroyRef).onDestroy(() => {
      this.watch.stop();
      this.flash.dispose();
    });
  }

  /** `silent` — помилка не замінює показаний список (оновлення за банером). */
  protected async load(silent = false): Promise<boolean> {
    if (!silent) this.loadFailed.set(false);
    try {
      const fresh = await firstValueFrom(this.api.overview());
      const { items, cursors } = mergeOverview(this.items(), this.cursors(), fresh);
      this.items.set(items);
      this.cursors.set(cursors);
      this.totals.set(fresh.totals);
      this.seen.track(fresh.items);
      return true;
    } catch (err) {
      if (!silent && toApiError(err).code !== 'UNAUTHENTICATED') this.loadFailed.set(true);
      return false;
    }
  }

  /** «Оновити» на банері: перечитати заявки й підсвітити нові та змінені. */
  protected async refreshUpdates(): Promise<void> {
    if (this.refreshing()) return;
    const scopes = this.watch.take();
    this.refreshing.set(true);
    const before = this.items();
    try {
      if (await this.load(true)) {
        const after = this.items();
        if (after && after !== before) this.flash.flash(changedKeys(before, after, (a) => a.id));
      } else {
        // Не вдалося перечитати — банер лишається.
        this.watch.restore(scopes);
      }
    } finally {
      this.refreshing.set(false);
    }
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>('h1')?.focus(), {
      injector: this.injector,
    });
  }

  /**
   * Пари «питання — відповідь» зі знімка заявки; без знімка (`null`) чинні питання гри картка не
   * містить — лише відповіді.
   */
  protected qa(a: MyApplicationDto): { question: string | null; answer: string }[] {
    return a.answers.map((answer, i) => ({ question: a.questions?.[i] ?? null, answer }));
  }

  /** Повна картка гри або `null` для обмеженої (16+/18+/21+, яку глядач не проходить). */
  protected fullGame(a: MyApplicationDto): GameCardDto | null {
    return isRestrictedGame(a.game) ? null : a.game;
  }

  protected when(iso: string): string {
    return formatDateTime(iso, viewerTimeZone(this.auth.me()));
  }

  /** Відкликати `pending`-заявку — лише після підтвердження. */
  protected async withdraw(a: MyApplicationDto): Promise<void> {
    if (this.busyId() !== null) return;
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data: {
        title: 'games.applications.confirmWithdraw.title',
        text: 'games.applications.confirmWithdraw.text',
        confirm: 'games.applications.confirmWithdraw.confirm',
        danger: true,
      },
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return;
    this.busyId.set(a.id);
    this.message.set(null);
    this.watch.quiet(['applications']);
    try {
      const dto = await firstValueFrom(this.api.withdraw(a.id));
      this.items.update((list) =>
        (list ?? []).map((x) => (x.id === a.id ? { ...dto, game: x.game, seen: x.seen } : x)),
      );
      this.message.set({ kind: 'info', key: 'games.applications.my.withdrawn' });
    } catch (err) {
      const { code } = toApiError(err);
      // 401 уже обробив authInterceptor.
      if (code !== 'UNAUTHENTICATED') {
        this.message.set({ kind: 'error', key: `errors.${code}` });
        // Стан заявки міг змінитись (затверджено/скасовано) — тихо оновлюємо список.
        void this.load();
      }
    } finally {
      this.busyId.set(null);
    }
  }
}

function withCursor(
  m: MyApplicationsOverviewDto['more'],
  s: FinishedApplicationStatus,
  next: number | null,
): MyApplicationsOverviewDto['more'] {
  const copy = { ...m };
  if (next === null) delete copy[s];
  else copy[s] = next;
  return copy;
}

/**
 * Свіжий огляд замість старого списку, але вже довантажені старіші сторінки завершених груп
 * лишаються (разом зі своїм курсором) — оновлення за банером не скидає прокручене.
 */
export function mergeOverview(
  prev: readonly MyApplicationDto[] | null,
  prevCursors: MyApplicationsOverviewDto['more'],
  fresh: MyApplicationsOverviewDto,
): { items: MyApplicationDto[]; cursors: MyApplicationsOverviewDto['more'] } {
  const items = [...fresh.items];
  let cursors = { ...fresh.more };
  const ids = new Set(items.map((a) => a.id));
  for (const s of FINISHED_APPLICATION_STATUSES) {
    const page = fresh.items.filter((a) => a.status === s);
    if (!page.length || fresh.more[s] === undefined) continue;
    const oldest = Math.min(...page.map((a) => a.id));
    const below = (prev ?? []).filter((a) => a.status === s && a.id < oldest && !ids.has(a.id));
    if (!below.length) continue;
    items.push(...below);
    cursors = withCursor(cursors, s, prevCursors[s] ?? null);
  }
  return { items, cursors };
}
