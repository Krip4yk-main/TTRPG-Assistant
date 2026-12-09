import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { TranslatePipe } from '@ngx-translate/core';
import {
  FINISHED_GAME_STATUSES,
  GAME_TEXT_FIELDS,
  isRestrictedGame,
  type FinishedGameStatus,
  type GameAction,
  type GameStatus,
  type GameTextField,
  type MyGameCardDto,
  type MyGamesOverviewDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { TextAlertsBus } from '../../../core/text-alerts/text-alerts-bus';
import { AuthStore } from '../../../core/auth/auth.store';
import { GamesApi } from '../../../core/games/games.api';
import { ViewModeStore } from '../../../core/view-mode/view-mode.store';
import { ViewsService } from '../../../core/views/views.service';
import {
  toMyGameItemVm,
  type MyGameActionEvent,
  type MyGameItemVm,
} from '../../../core/games/my-game-item.vm';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';
import { confirmCloseDead } from '../dead-games/dead-game-close';
import { openPauseDialog, openResumeDialog, resumedNoticeKey } from '../pause/pause-flow';
import { viewerTimeZone } from '../../../core/i18n/dates';
import { openPinTime } from '../../scheduling/pin-time-dialog/open-pin-time';
import { Slot } from '../../../theming/slot';
import { LoadMore, type LoadMoreState } from '../../../shared/load-more/load-more';
import {
  type StatusCursors,
  mergeOverview,
  withCursor,
} from '../../../shared/load-more/status-pages';
import type { SlotLinkAction, SlotOutputEvent } from '../../../theming/slots';

/** Дії заголовка сторінки. */
const HEADER_ACTIONS: readonly SlotLinkAction[] = [
  {
    id: 'players',
    labelKey: 'players.title',
    icon: 'person_search',
    link: '/players',
    primary: false,
  },
  {
    id: 'blacklist',
    labelKey: 'games.my.blacklist',
    icon: 'block',
    link: '/blacklist',
    primary: false,
  },
  { id: 'new-game', labelKey: 'games.my.newGame', icon: 'add', link: '/games/new', primary: true },
];
const EMPTY_ACTION: SlotLinkAction = {
  id: 'new-game',
  labelKey: 'games.my.newGame',
  icon: null,
  link: '/games/new',
  primary: true,
};

/** Порядок груп «Моїх ігор»: те, що йде зараз, — першим, минуле — в кінці. */
export const MY_GAMES_GROUP_ORDER: readonly GameStatus[] = [
  'started',
  'recruiting',
  'paused',
  'draft',
  'finished',
  'cancelled',
];

interface Row {
  game: MyGameCardDto;
  vm: MyGameItemVm;
}

interface Group {
  status: GameStatus;
  rows: Row[];
}

/** Повідомлення сторінки: ключ i18n. */
interface Message {
  kind: 'error' | 'info';
  key: string;
  /**
   * Перехід відмовив через приблизний час сесії (409 `SESSION_TIME_APPROXIMATE`): кнопка
   * «Уточнити час» для цієї сесії.
   */
  pin?: { sessionId: number; action: GameAction };
  /** Публікацію відхилено через текст поля (422 `TEXT_LANGUAGE`): його назва й посилання до нього. */
  text?: { gameId: number; field: GameTextField };
}

/**
 * «Мої ігри»: ігри майстра в усіх статусах з діями за статусом. Позначки «давно не
 * проводилась» / «мертва» мають пояснення й дії «Все ок» і «Закрити»; «підозріла» — лише
 * пояснення (закрити гру можна звичайною дією). Що показати й які дії доступні — у
 * `toMyGameItemVm`; рядок малює слот `my-game-item` чинного дизайну.
 */
@Component({
  selector: 'nri-my-games',
  imports: [RouterLink, MatButtonModule, TranslatePipe, Slot, LoadMore],
  templateUrl: './my-games.html',
  styleUrl: './my-games.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MyGames {
  private readonly api = inject(GamesApi);
  private readonly auth = inject(AuthStore);
  private readonly textAlerts = inject(TextAlertsBus);
  private readonly viewMode = inject(ViewModeStore);
  private readonly dialog = inject(MatDialog);

  protected readonly games = signal<MyGameCardDto[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busyId = signal<number | null>(null);
  protected readonly message = signal<Message | null>(null);
  protected readonly seen = inject(ViewsService).tracker('game');
  protected readonly headerActions = HEADER_ACTIONS;
  protected readonly emptyAction = EMPTY_ACTION;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Рядки для слоту: гра + її view-model. */
  protected readonly items = computed<Row[] | null>(() => {
    const me = this.auth.me();
    const viewMode = this.viewMode.mode();
    return (
      this.games()?.map((game) => ({
        game,
        vm: toMyGameItemVm(game, { me, seen: this.seen.badge(game.id), viewMode }),
      })) ?? null
    );
  });

  /** Непорожні групи за станом гри (`MY_GAMES_GROUP_ORDER`); у групі — порядок сервера. */
  protected readonly groups = computed<Group[]>(() => {
    const rows = this.items() ?? [];
    return MY_GAMES_GROUP_ORDER.map((status) => ({
      status,
      rows: rows.filter((r) => r.game.status === status),
    })).filter((g) => g.rows.length > 0);
  });

  /** Завершені й скасовані ігри — сторінками з сервера (План 77): курсори, стан, повні лічильники. */
  private readonly cursors = signal<StatusCursors<FinishedGameStatus>>({});
  private readonly moreStates = signal<Partial<Record<string, LoadMoreState>>>({});
  private readonly totals = signal<StatusCursors<FinishedGameStatus>>({});

  protected total(group: Group): number {
    const s = group.status;
    return isFinishedGame(s)
      ? Math.max(this.totals()[s] ?? 0, group.rows.length)
      : group.rows.length;
  }

  protected hasMore(group: Group): boolean {
    const s = group.status;
    return isFinishedGame(s) && this.cursors()[s] !== undefined;
  }

  protected moreState(group: Group): LoadMoreState {
    return this.moreStates()[group.status] ?? 'idle';
  }

  /** Наступна сторінка минулих ігор групи. */
  protected async more(group: Group): Promise<void> {
    const s = group.status;
    const before = isFinishedGame(s) ? this.cursors()[s] : undefined;
    if (!isFinishedGame(s) || before === undefined || this.moreStates()[s] === 'loading') return;
    this.moreStates.update((m) => ({ ...m, [s]: 'loading' }));
    try {
      const page = await firstValueFrom(this.api.mineHistory(s, before));
      this.games.update((list) => {
        const known = new Set((list ?? []).map((g) => g.id));
        return [...(list ?? []), ...page.items.filter((g) => !known.has(g.id))];
      });
      this.seen.track(page.items);
      this.cursors.update((m) => withCursor(m, s, page.nextCursor));
      this.moreStates.update((m) => ({ ...m, [s]: 'idle' }));
    } catch (err) {
      const unauthenticated = toApiError(err).code === 'UNAUTHENTICATED';
      this.moreStates.update((m) => ({ ...m, [s]: unauthenticated ? 'idle' : 'error' }));
    }
  }

  /** Свіжий огляд: довантажені старіші сторінки минулих ігор лишаються. */
  private apply(fresh: MyGamesOverviewDto): void {
    const { items, cursors } = mergeOverview(
      this.games(),
      this.cursors(),
      fresh,
      FINISHED_GAME_STATUSES,
      (g) => g.status,
    );
    this.games.set(items);
    this.cursors.set(cursors);
    this.totals.set(fresh.totals);
  }

  private fetchOverview(): Promise<MyGamesOverviewDto> {
    return firstValueFrom(this.api.mine());
  }

  /** Швидкий перехід до групи: прокрутка й фокус на її заголовок. */
  protected jump(status: GameStatus): void {
    const h = this.host.nativeElement.querySelector<HTMLElement>(`#my-games-${status}`);
    h?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    h?.focus({ preventScroll: true });
  }

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const fresh = await this.fetchOverview();
      this.apply(fresh);
      this.seen.track(fresh.items);
    } catch (err) {
      if (toApiError(err).code !== 'UNAUTHENTICATED') this.loadFailed.set(true);
    }
  }

  /** Тихе оновлення карток; помилка лишає наявний список. */
  private async refresh(): Promise<void> {
    try {
      this.apply(await this.fetchOverview());
    } catch {
      // Список уже показано; лічильники оновляться при наступному відкритті.
    }
  }

  /** Подія зі слоту рядка: дія-кнопка над грою. */
  protected onItemOutput(game: MyGameCardDto, event: SlotOutputEvent): void {
    if (event.name !== 'action') return;
    const { action } = event.value as MyGameActionEvent;
    if (action === 'still-alive') void this.stillAlive(game);
    else if (action === 'close-dead') void this.closeDead(game);
    else if (action === 'pause') void this.pause(game);
    else if (action === 'resume' || action === 'recruit')
      void this.resume(game, action === 'recruit');
    else void this.run(game, action);
  }

  /** «Поставити на паузу»: діалог причини робить запит сам. */
  protected async pause(game: MyGameCardDto): Promise<void> {
    if (this.busyId() !== null) return;
    this.busyId.set(game.id);
    this.message.set(null);
    try {
      const dto = await openPauseDialog(this.dialog, { gameId: game.id, title: game.title });
      if (!dto) return;
      this.patch(game.id, {
        status: dto.status,
        nextSessionAt: dto.nextSessionAt,
        nextSessionWindowMinutes: dto.nextSessionWindowMinutes,
      });
      this.message.set({ kind: 'info', key: 'games.pause.done.pause' });
      void this.refresh();
    } finally {
      this.busyId.set(null);
    }
  }

  /**
   * «Відновити» / «Оголосити донабір»: діалогу потрібне правило розкладу гри, якого немає в
   * картці, — спершу беремо гру з сервера.
   */
  protected async resume(game: MyGameCardDto, recruit: boolean): Promise<void> {
    if (this.busyId() !== null) return;
    this.busyId.set(game.id);
    this.message.set(null);
    try {
      const full = await firstValueFrom(this.api.get(game.id));
      if (isRestrictedGame(full) || full.status !== 'paused') {
        void this.refresh();
        return;
      }
      const dto = await openResumeDialog(this.dialog, {
        game: full,
        recruit,
        firstStart: full.startedAt === null,
        viewerTimezone: viewerTimeZone(this.auth.me()),
      });
      if (!dto) return;
      this.patch(game.id, {
        status: dto.status,
        nextSessionAt: dto.nextSessionAt,
        nextSessionWindowMinutes: dto.nextSessionWindowMinutes,
      });
      this.message.set({ kind: 'info', key: resumedNoticeKey(dto, recruit) });
      void this.refresh();
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.message.set({ kind: 'error', key: `errors.${code}` });
    } finally {
      this.busyId.set(null);
    }
  }

  /** «Все ок»: позначку «давно не проводилась» / «мертва» знято на 14 днів. */
  protected async stillAlive(game: MyGameCardDto): Promise<void> {
    if (this.busyId() !== null) return;
    await this.act(game, 'stillAlive', async () => {
      const dto = await firstValueFrom(this.api.stillAlive(game.id));
      this.patch(game.id, { staleness: dto.state, suspicious: dto.suspicious });
    });
  }

  /** «Закрити» гру з позначкою: набір → скасована, почата → завершена. */
  protected async closeDead(game: MyGameCardDto): Promise<void> {
    if (this.busyId() !== null) return;
    if (!(await confirmCloseDead(this.dialog, game))) return;
    await this.act(game, 'close', async () => {
      const dto = await firstValueFrom(this.api.closeDead(game.id));
      this.patch(game.id, {
        status: dto.status,
        nextSessionAt: dto.nextSessionAt,
        nextSessionWindowMinutes: dto.nextSessionWindowMinutes,
        freeSlots: dto.freeSlots,
        staleness: 'ok',
        suspicious: false,
      });
      void this.refresh();
    });
  }

  private async act(
    game: MyGameCardDto,
    done: string,
    request: () => Promise<void>,
  ): Promise<void> {
    this.busyId.set(game.id);
    this.message.set(null);
    try {
      await request();
      this.message.set({ kind: 'info', key: `games.dead.done.${done}` });
    } catch (err) {
      const { status, code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      this.message.set({ kind: 'error', key: `errors.${code}` });
      // Стан гри вже інший (закрита, сесію відмічено) — показуємо актуальний.
      if (status === 409) void this.refresh();
    } finally {
      this.busyId.set(null);
    }
  }

  private patch(id: number, changes: Partial<MyGameCardDto>): void {
    this.games.update((list) => (list ?? []).map((g) => (g.id === id ? { ...g, ...changes } : g)));
  }

  /** Перехід статусу — лише після підтвердження в діалозі. */
  protected async run(game: MyGameCardDto, action: GameAction): Promise<void> {
    if (this.busyId() !== null) return;
    // Старт не має «пробного» режиму: попередження про мінімум — до запиту, за даними картки.
    const key = action === 'start' && game.memberCount < game.minPlayers ? 'startBelowMin' : action;
    const data: ConfirmDialogData = {
      title: `games.confirm.${key}.title`,
      text: `games.confirm.${key}.text`,
      confirm: `games.confirm.${key}.confirm`,
      params: { count: game.memberCount, min: game.minPlayers },
      danger: action === 'cancel' || action === 'finish',
    };
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data,
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return;
    this.busyId.set(game.id);
    this.message.set(null);
    try {
      const dto = await firstValueFrom(this.api.transition(game.id, action));
      this.games.update((list) =>
        (list ?? []).map((g) =>
          g.id === game.id
            ? {
                ...g,
                status: dto.status,
                nextSessionAt: dto.nextSessionAt,
                nextSessionWindowMinutes: dto.nextSessionWindowMinutes,
                freeSlots: dto.freeSlots,
              }
            : g,
        ),
      );
      this.message.set({ kind: 'info', key: `games.my.done.${action}` });
      if (action === 'publish') this.textAlerts.notifySaved();
      // Перехід змінює й лічильники (скасовані заявки, склад) — беремо їх із сервера.
      void this.refresh();
    } catch (err) {
      const { code, details } = toApiError(err);
      const sessionId = (details as { sessionId?: unknown } | undefined)?.sessionId;
      const field = (details as { field?: unknown } | undefined)?.field;
      if (code === 'SESSION_TIME_APPROXIMATE' && typeof sessionId === 'number') {
        // Почати гру / завершити ваншот не можна, поки час найближчої сесії приблизний.
        this.message.set({
          kind: 'error',
          key: `games.my.timeApproximate.${action === 'start' ? 'start' : 'finish'}`,
          pin: { sessionId, action },
        });
      } else if (
        code === 'TEXT_LANGUAGE' &&
        (GAME_TEXT_FIELDS as readonly unknown[]).includes(field)
      ) {
        this.message.set({
          kind: 'error',
          key: 'games.my.textLanguage',
          text: { gameId: game.id, field: field as GameTextField },
        });
      } else if (code !== 'UNAUTHENTICATED') {
        // 401 уже обробив authInterceptor.
        this.message.set({ kind: 'error', key: `errors.${code}` });
      }
    } finally {
      this.busyId.set(null);
    }
  }

  /** «Уточнити час» з повідомлення про відмову переходу; після уточнення — пояснення, що далі. */
  protected async pinTime(pin: NonNullable<Message['pin']>): Promise<void> {
    if (this.busyId() !== null) return;
    const dto = await openPinTime(this.dialog, {
      sessionId: pin.sessionId,
      viewerTimezone: viewerTimeZone(this.auth.me()),
    });
    if (!dto) return;
    this.message.set({
      kind: 'info',
      key: `games.my.pinned.${pin.action === 'start' ? 'start' : 'finish'}`,
    });
    void this.refresh();
  }
}

function isFinishedGame(s: GameStatus): s is FinishedGameStatus {
  return (FINISHED_GAME_STATUSES as readonly GameStatus[]).includes(s);
}
