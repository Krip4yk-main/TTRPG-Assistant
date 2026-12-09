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
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import type {
  GameChangeScope,
  PlayerArchiveGameDto,
  PlayerGamesDto,
  PlayerSessionDto,
  RsvpStatus,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AuthStore } from '../../../core/auth/auth.store';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { formatDateTime, formatWindow, viewerTimeZone } from '../../../core/i18n/dates';
import { formatHours } from '../../../core/i18n/duration';
import { PlayerGamesApi } from '../../../core/player-games/player-games.api';
import { ChangeWatcher, type ChangeHandle } from '../../../core/realtime/change-watcher';
import { changedKeys, Highlighter } from '../../../core/realtime/highlight';
import { SessionsApi } from '../../../core/sessions/sessions.api';
import { ViewsService } from '../../../core/views/views.service';
import { UpdateBanner } from '../../../shared/update-banner/update-banner';
import { LoadMore } from '../../../shared/load-more/load-more';
import { Slot } from '../../../theming/slot';
import type { SlotLinkAction } from '../../../theming/slots';
import { GameCard } from '../../search/game-card/game-card';

const HEADER_ACTIONS: readonly SlotLinkAction[] = [
  {
    id: 'my-applications',
    labelKey: 'shell.myApplications',
    icon: 'assignment',
    link: '/my-applications',
    primary: false,
  },
];
const EMPTY_ACTION: SlotLinkAction = {
  id: 'find-game',
  labelKey: 'games.applications.my.find',
  icon: null,
  link: '/',
  primary: true,
};

/** Як часто оновлюється «зараз» (межа «ще не почалась»), мс. */
const CLOCK_MS = 60_000;
/** Скільки найближчих сесій видно одразу: решта — за «Показати всі», щоб ігри були поруч. */
const UPCOMING_SHOWN = 6;
/** На скільки ігор підписуємось (сервер приймає підписки не частіше 20 за 10 с). */
const MAX_WATCHED = 10;
const GAME_SCOPES: readonly GameChangeScope[] = ['sessions', 'members', 'details'];
const OWN_SCOPES: readonly GameChangeScope[] = ['applications', 'members'];

interface Message {
  kind: 'error' | 'info';
  key: string;
}

/**
 * «Мої ігри» у виді гравця: найближчі сесії з відповіддю просто в списку, поточні ігри й архів
 * сторінками. Зміни ігор (перенесення, склад) — банером «Є оновлення».
 */
@Component({
  selector: 'nri-player-games',
  imports: [
    RouterLink,
    MatButtonModule,
    MatIconModule,
    TranslatePipe,
    GameCard,
    Slot,
    UpdateBanner,
    LoadMore,
  ],
  templateUrl: './player-games.html',
  styleUrl: './player-games.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlayerGames {
  private readonly api = inject(PlayerGamesApi);
  private readonly sessionsApi = inject(SessionsApi);
  private readonly auth = inject(AuthStore);
  private readonly watcher = inject(ChangeWatcher);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly headerActions = HEADER_ACTIONS;
  protected readonly emptyAction = EMPTY_ACTION;
  protected readonly rsvpStatuses: readonly RsvpStatus[] = ['going', 'not_going'];

  protected readonly data = signal<PlayerGamesDto | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly message = signal<Message | null>(null);
  protected readonly rsvpBusy = signal<number | null>(null);
  protected readonly archiveState = signal<'idle' | 'loading' | 'error'>('idle');
  protected readonly refreshing = signal(false);
  protected readonly seen = inject(ViewsService).tracker('session');
  protected readonly flash = new Highlighter<number>();
  private readonly now = signal(Date.now());
  private readonly viewerZone = computed(() => viewerTimeZone(this.auth.me()));
  private readonly allUpcoming = signal(false);
  protected readonly upcoming = computed(() => {
    const list = this.data()?.upcoming ?? [];
    return this.allUpcoming() ? list : list.slice(0, UPCOMING_SHOWN);
  });
  protected readonly hiddenUpcoming = computed(
    () => (this.data()?.upcoming.length ?? 0) - this.upcoming().length,
  );
  /** Номер перечитування: сторінка архіву, запитана раніше, не застосовується. */
  private generation = 0;
  private destroyed = false;

  /** Кнопки швидкого переходу: найближчі сесії, поточні ігри й архів (коли він є). */
  protected readonly jumps = computed(() => {
    const d = this.data();
    if (!d) return [];
    const all = [
      { id: 'upcoming-title', label: 'games.player.upcoming', count: d.upcoming.length },
      { id: 'current-title', label: 'games.player.current', count: d.current.length },
      { id: 'archive-title', label: 'games.player.archive', count: d.archive.items.length },
    ];
    return all.filter((j) => j.id !== 'archive-title' || j.count > 0);
  });

  /** Прокрутка до розділу й фокус на його заголовок. */
  protected jump(id: string): void {
    const h = this.host.nativeElement.querySelector<HTMLElement>(`#${id}`);
    h?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    h?.focus({ preventScroll: true });
  }

  protected readonly isEmpty = computed(() => {
    const d = this.data();
    return !!d && !d.upcoming.length && !d.current.length && !d.archive.items.length;
  });

  /** Особисті пінги (прийнято, виключено) і підписки на показані ігри. */
  private readonly own = this.watcher.open({ scopes: OWN_SCOPES });
  private readonly gameWatches = signal<ReadonlyMap<number, ChangeHandle>>(new Map());
  protected readonly hasUpdates = computed(
    () =>
      this.own.pending().size > 0 ||
      [...this.gameWatches().values()].some((w) => w.pending().size > 0),
  );

  constructor() {
    void inject(CatalogStore).load();
    void this.load();
    const clock = setInterval(() => this.now.set(Date.now()), CLOCK_MS);
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      clearInterval(clock);
      this.own.stop();
      for (const w of this.gameWatches().values()) w.stop();
      this.flash.dispose();
    });
  }

  /** `silent` — помилка не замінює показаний список. */
  protected async load(silent = false): Promise<boolean> {
    if (!silent) this.loadFailed.set(false);
    try {
      const fresh = await firstValueFrom(this.api.get());
      if (this.destroyed) return true;
      this.generation++;
      this.archiveState.set('idle');
      this.data.update((old) => ({ ...fresh, archive: keepArchive(old, fresh) }));
      this.now.set(Date.now());
      this.seen.track(fresh.upcoming.map((u) => u.session));
      this.watchGames(fresh);
      return true;
    } catch (err) {
      if (!silent && toApiError(err).code !== 'UNAUTHENTICATED') this.loadFailed.set(true);
      return false;
    }
  }

  private watchGames(d: PlayerGamesDto): void {
    const ids = [...d.upcoming.map((u) => u.game.id), ...d.current.map((g) => g.id)];
    const keep = new Set([...new Set(ids)].slice(0, MAX_WATCHED));
    const next = new Map(this.gameWatches());
    for (const [id, w] of next) {
      if (keep.has(id)) continue;
      w.stop();
      next.delete(id);
    }
    for (const gameId of keep) {
      if (!next.has(gameId)) {
        next.set(gameId, this.watcher.open({ gameId, scopes: GAME_SCOPES, watch: true }));
      }
    }
    this.gameWatches.set(next);
  }

  /** «Оновити» на банері: перечитати й підсвітити нові та змінені сесії. */
  protected async refreshUpdates(): Promise<void> {
    if (this.refreshing()) return;
    const handles = [this.own, ...this.gameWatches().values()];
    const taken = handles.map((w) => w.take());
    this.refreshing.set(true);
    const before = this.data()?.upcoming ?? null;
    if (await this.load(true)) {
      const after = this.data()?.upcoming ?? [];
      this.flash.flash(changedKeys(before, after, (u) => u.session.id));
    } else {
      // Не вдалося перечитати — банер лишається.
      handles.forEach((w, i) => w.restore(taken[i]!));
    }
    this.refreshing.set(false);
    this.focus('h1');
  }

  /** «Показати всі» сесії; фокус — на першу з доданих. */
  protected showAllUpcoming(): void {
    const first = this.data()?.upcoming[UPCOMING_SHOWN];
    this.allUpcoming.set(true);
    if (first) this.focus(`[data-session-id="${first.session.id}"] a`);
  }

  protected when(u: PlayerSessionDto): string {
    return formatWindow(u.session.startsAt, u.session.startWindowMinutes, this.viewerZone());
  }

  protected hours(u: PlayerSessionDto): string {
    return formatHours(u.session.durationMinutes);
  }

  protected date(a: PlayerArchiveGameDto): string {
    return formatDateTime(a.endedAt, this.viewerZone());
  }

  /** Сервер приймає відповідь лише до початку. */
  protected started(u: PlayerSessionDto): boolean {
    return Date.parse(u.session.startsAt) <= this.now();
  }

  /** Оптимістично: вибір видно одразу, при помилці — повертається попередній. */
  protected async rsvp(u: PlayerSessionDto, status: RsvpStatus): Promise<void> {
    const { id, gameId, myRsvp } = u.session;
    if (this.rsvpBusy() !== null || myRsvp === status) return;
    this.rsvpBusy.set(id);
    this.message.set(null);
    this.patch(id, { myRsvp: status });
    const quiet = () => this.gameWatches().get(gameId)?.quiet(['sessions', 'details']);
    quiet();
    try {
      const dto = await firstValueFrom(this.sessionsApi.rsvp(id, status));
      // Ще раз: пінг міг прийти вже після вікна тиші, відкритого до запиту.
      quiet();
      this.patch(id, dto);
      this.message.set({ kind: 'info', key: `sessions.rsvp.saved.${status}` });
    } catch (err) {
      this.patch(id, { myRsvp });
      const { status: http, code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      this.message.set({ kind: 'error', key: `errors.${code}` });
      // Сесію скасовано, перенесено чи вона вже почалась — показуємо справжній список.
      if (http === 403 || http === 404 || http === 409) void this.load(true);
    } finally {
      this.rsvpBusy.set(null);
    }
  }

  private patch(id: number, changes: Partial<PlayerSessionDto['session']>): void {
    this.data.update(
      (d) =>
        d && {
          ...d,
          upcoming: d.upcoming.map((u) =>
            u.session.id === id ? { ...u, session: { ...u.session, ...changes } } : u,
          ),
        },
    );
  }

  /** «Показати ще» в архіві; фокус — на першу з доданих ігор. */
  protected async moreArchive(): Promise<void> {
    const archive = this.data()?.archive;
    if (!archive?.nextCursor || this.archiveState() === 'loading') return;
    this.archiveState.set('loading');
    const generation = this.generation;
    try {
      const page = await firstValueFrom(this.api.archive(archive.nextCursor));
      if (generation !== this.generation) return;
      const items = unique([...archive.items, ...page.items]);
      this.data.update((d) => d && { ...d, archive: { items, nextCursor: page.nextCursor } });
      this.archiveState.set('idle');
      const first = items[archive.items.length];
      this.focus(first ? `[data-archived="${first.game.id}"] a` : '#archive-title');
    } catch (err) {
      if (generation !== this.generation) return;
      this.archiveState.set(toApiError(err).code === 'UNAUTHENTICATED' ? 'idle' : 'error');
    }
  }

  private focus(selector: string): void {
    afterNextRender(
      () => {
        const el = this.host.nativeElement.querySelector<HTMLElement>(selector);
        if (el?.tagName === 'H1' && !el.hasAttribute('tabindex')) el.tabIndex = -1;
        el?.focus();
      },
      { injector: this.injector },
    );
  }
}

function unique(items: PlayerArchiveGameDto[]): PlayerArchiveGameDto[] {
  return [...new Map(items.map((a) => [a.game.id, a])).values()];
}

/**
 * Після перечитування лишаються вже довантажені сторінки архіву (порядок сталий); гра, до якої
 * гравець повернувся, з архіву зникає.
 */
function keepArchive(old: PlayerGamesDto | null, fresh: PlayerGamesDto): PlayerGamesDto['archive'] {
  const { items, nextCursor } = fresh.archive;
  if (!old || !nextCursor || old.archive.items.length <= items.length) return fresh.archive;
  const current = new Set(fresh.current.map((g) => g.id));
  const listed = new Set(items.map((a) => a.game.id));
  const kept = old.archive.items.filter((a) => !current.has(a.game.id) && !listed.has(a.game.id));
  return { items: [...items, ...kept], nextCursor: old.archive.nextCursor };
}
