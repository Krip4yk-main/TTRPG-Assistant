import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  isRestrictedGame,
  ageOn,
  localDate,
  oneshotPhase,
  windowEnd,
  type ApplicationConstraintDto,
  type GameChangeScope,
  type GameDto,
  type GameStatus,
  type GameTransitionDto,
  type GameViewDto,
  type GameViewerDto,
  type PublicGameDto,
  type RestrictedGameDto,
  type Weekday,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { ApplicationsApi } from '../../../core/applications/applications.api';
import { AuthStore } from '../../../core/auth/auth.store';
import { NO_START_DATE_KEY } from '../../../core/games/game-card.vm';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { GamesApi } from '../../../core/games/games.api';
import { RatingsApi } from '../../../core/ratings/ratings.api';
import { SeoService } from '../../../core/seo/seo.service';
import { gameEventLd, putJsonLd } from '../../../core/seo/json-ld';
import {
  formatDateTime,
  formatWindow,
  viewerTimeZone,
  weeklyInZone,
} from '../../../core/i18n/dates';
import { PageDesign } from '../../../theming/page-design';
import { PageDesignNote } from '../../../theming/page-design-note/page-design-note';
import { PlayAgain } from '../../chronicle/play-again/play-again';
import { InviteBanner } from '../../player-requests/invite-banner/invite-banner';
import { BlockMark } from '../../../shared/block-mark/block-mark';
import { WarningChip } from '../../../shared/warning-chip/warning-chip';
import { SafetySummary } from '../safety/safety-summary';
import { toSafetyView } from '../safety/safety-view';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';
import {
  APPLY_BLOCKED_ID,
  ApplyDialog,
  type ApplyDialogData,
  type ApplyDialogResult,
} from '../../applications/apply-dialog/apply-dialog';
import { LeaveDialog, type LeaveDialogData } from '../../members/leave-dialog/leave-dialog';
import { MembersPanel } from '../../members/members-panel/members-panel';
import {
  ScheduleRuleDialog,
  type ScheduleRuleDialogData,
} from '../../sessions/schedule-rule-dialog/schedule-rule-dialog';
import { SessionsList } from '../../sessions/sessions-list/sessions-list';
import { PollsPanel, type PollsPanelHandle } from '../../scheduling/polls-panel/polls-panel';
import { DicePanel } from '../../dice/dice-panel';
import { openPauseDialog, openResumeDialog, resumedNoticeKey } from '../pause/pause-flow';
import { ChannelPostPanel } from '../channel-post/channel-post-panel';
import { PausePanel, type PauseAction } from '../pause/pause-panel';
import { CalendarPin } from '../../calendar/calendar-pin/calendar-pin';
import { NoteEditor } from '../../notes/note-editor/note-editor';
import { SharedPlayerNotes } from '../../notes/shared-player-notes/shared-player-notes';
import { NotesApi } from '../../../core/notes/notes.api';
import { ChangeWatcher, type ChangeHandle } from '../../../core/realtime/change-watcher';
import { HIGHLIGHT_MS } from '../../../core/realtime/highlight';
import { UpdateBanner } from '../../../shared/update-banner/update-banner';
import { GameShare, type GameShareResult } from '../game-share/game-share';
import { SimilarGames } from '../similar-games/similar-games';
import { ShopKit } from '../shop-kit/shop-kit';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { GmRating } from '../../ratings/gm-rating/gm-rating';
import { BlockedBadge } from '../../../shared/blocked-badge/blocked-badge';
import { NewcomersBadge } from '../../../shared/newcomers-badge/newcomers-badge';
import { SessionZero } from '../../../shared/session-zero/session-zero';
import {
  ComplaintDialog,
  type ComplaintDialogData,
} from '../../moderation/complaint-dialog/complaint-dialog';
import { formatHours } from '../../../core/i18n/duration';

const EDITABLE = new Set<GameStatus>(['draft', 'recruiting', 'started', 'paused']);
const NOINDEX_STATUSES = new Set<GameStatus>(['draft', 'cancelled', 'paused']);
/** Розмітка schema.org `Event` гри (одна на сторінку). */
const EVENT_LD_ID = 'nri-game-event-ld';
/** Дії майстра з паузи, які можна відкрити посиланням (`?action=…`, з нагадування). */
const PAUSE_LINK_ACTIONS: readonly PauseAction[] = ['resume', 'recruit', 'finish'];

/** Повідомлення про дію із заявкою: ключ i18n. */
interface Notice {
  kind: 'error' | 'info';
  key: string;
  /** Підстановки в текст. */
  params?: Record<string, string>;
  /** Показати посилання на «Мої заявки». */
  link?: boolean;
  /** Не озвучувати (те саме вже озвучено інакше, напр. на старті ефекту заявки). */
  silent?: boolean;
}

/** Повна гра для показу; приватні поля — лише для майстра й учасників. */
type FullGame = PublicGameDto &
  Partial<
    Pick<
      GameDto,
      'address' | 'channelLinks' | 'pauseReason' | 'pauseNote' | 'showInChannel' | 'channelPost'
    >
  >;

/**
 * Сторінка гри (`/games/:id`, публічна). Обмежена гра (16+/18+/21+ для гостя чи молодшого) —
 * лише назва, майстер і вікова позначка під блюром; опис та інші поля не рендеряться.
 */
@Component({
  selector: 'nri-game-details',
  imports: [
    NgTemplateOutlet,
    RouterLink,
    MatButtonModule,
    MatIconModule,
    TranslatePipe,
    WarningChip,
    SafetySummary,
    MembersPanel,
    SessionsList,
    CalendarPin,
    NoteEditor,
    SharedPlayerNotes,
    UpdateBanner,
    GmRating,
    BlockMark,
    BlockedBadge,
    NewcomersBadge,
    SessionZero,
    PausePanel,
    ChannelPostPanel,
    PollsPanel,
    DicePanel,
    GameShare,
    PageDesignNote,
    InviteBanner,
    PlayAgain,
    SimilarGames,
    ShopKit,
  ],
  templateUrl: './game-details.html',
  styleUrl: './game-details.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GameDetails {
  private readonly api = inject(GamesApi);
  protected readonly auth = inject(AuthStore);
  private readonly catalog = inject(CatalogStore);
  private readonly seo = inject(SeoService);
  private readonly doc = inject(DOCUMENT);
  private readonly applications = inject(ApplicationsApi);
  private readonly ratings = inject(RatingsApi);
  private readonly dialog = inject(MatDialog);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly notes = inject(NotesApi);
  private readonly router = inject(Router);
  private readonly announcer = inject(LiveAnnouncer);
  private readonly translate = inject(TranslateService);
  private readonly sessionsList = viewChild(SessionsList);
  private readonly membersPanel = viewChild(MembersPanel);
  /** Панель «Спільний час» вантажиться відкладено (@defer) — без посилання на клас. */
  private readonly pollsPanel = viewChild<PollsPanelHandle>('polls');
  private readonly watcher = inject(ChangeWatcher);
  /** Підписка на кімнати поточної гри (лише автентифікованим). */
  private readonly watch = signal<ChangeHandle | null>(null);
  /** Банер «Є оновлення» — є пінги, які сторінка ще не перечитала. */
  protected readonly hasUpdates = computed(() => (this.watch()?.pending().size ?? 0) > 0);
  protected readonly refreshing = signal(false);
  /** Підсвітити шапку гри після оновлення деталей. */
  protected readonly flashDetails = signal(false);
  private flashTimer: ReturnType<typeof setTimeout> | null = null;

  /** `:id` з маршруту. */
  readonly id = input.required<string>();
  /**
   * `?action=resume|recruit|finish` — відкрити діалог майстра для кампейну на паузі (посилання
   * з нагадування про довгу паузу). Після відкриття параметр прибирається з адреси.
   */
  readonly action = input<string | undefined>();
  private actionHandled: string | null = null;
  /** `?poll=` — голосування зі сповіщення (фокус на ньому). */
  readonly poll = input<string | undefined>();
  /** `?session=` — майстру альтернативи сесії (сповіщення «не буду»). */
  readonly session = input<string | undefined>();

  protected readonly view = signal<GameViewDto | null>(null);
  /** Обкладинка, що не завантажилась (битий URL): ховаємо, як гру без обкладинки. */
  protected readonly brokenCover = signal<string | null>(null);
  protected readonly state = signal<'loading' | 'ready' | 'notFound' | 'error'>('loading');
  protected readonly notice = signal<Notice | null>(null);
  /** Іде подання/відкликання заявки — захист від подвійного кліку. */
  protected readonly busy = signal(false);
  private seq = 0;

  protected readonly signedIn = this.auth.isAuthenticated;
  /** Немає 18 (за поясом людини). */
  private readonly isMinor = computed(() => {
    const me = this.auth.me();
    return !!me?.birthDate && ageOn(me.birthDate, localDate(new Date(), me.timezone)) < 18;
  });

  protected readonly restricted = computed<RestrictedGameDto | null>(() => {
    const g = this.view();
    if (!g || !isRestrictedGame(g)) return null;
    return { id: g.id, title: g.title, gm: g.gm, ageRating: g.ageRating, restricted: true };
  });
  protected readonly game = computed<FullGame | null>(() => {
    const g = this.view();
    return g && !isRestrictedGame(g) ? g : null;
  });

  protected readonly isGm = computed(() => {
    const g = this.view();
    const me = this.auth.me();
    return !!g && !!me && g.gm.publicId === me.publicId;
  });
  /** «Поскаржитися» на гру — будь-якому активному глядачеві, крім її майстра. */
  protected readonly canComplain = computed(
    () => this.auth.isActive() && !!this.view() && !this.isGm(),
  );
  /** Копію можна зробити з будь-якої власної гри, крім закритої адміністрацією. */
  protected readonly canClone = computed(() => {
    const g = this.game();
    return this.isGm() && !!g && !g.closedByAdmin;
  });
  protected readonly canEdit = computed(() => {
    const g = this.game();
    return this.isGm() && !!g && EDITABLE.has(g.status);
  });

  /** Склад гри бачать майстер (крім чернетки) і активні учасники — як на бекенді. */
  protected readonly showMembers = computed(() => {
    const g = this.game();
    if (!g) return false;
    return this.isGm() ? g.status !== 'draft' : this.relation() === 'member';
  });
  /** Приватна нотатка на гру (майстру й учасникам). */
  protected readonly privateNote = computed(() => {
    const id = this.game()?.id;
    return id ? this.notes.gamePrivate(id) : null;
  });
  /** Відповіді майстра на обмеження з моєї затвердженої заявки (лише учаснику). */
  protected readonly myConstraints = signal<ApplicationConstraintDto[] | null>(null);
  /**
   * Є відкриті підсумкові чи «вихідні» оцінки (кінець гри, хтось вийшов) — кнопка
   * «Оцінити учасників». Запит лише майстру, учасникам і колишнім учасникам.
   */
  protected readonly canRateMembers = signal(false);
  private ratingKey: string | null = null;
  /** Гра, для якої вже запитано мою заявку (щоб тихе оновлення не повторювало запит). */
  private constraintsFor: number | null = null;

  /** Майстер може виключати й банити, поки гра набирає чи триває. */
  /** Глядач — співмайстер (План 70): керує розкладом (сесії, голосування). */
  protected readonly coGm = computed(() => !!this.game()?.viewer?.coGm);
  /** Є крамниці-партнери з «Що потрібно для гри» (План 83) — інакше блок навіть не запитуємо. */
  protected readonly shopKitOn = inject(PublicConfigStore).shopKit;
  /** Минулі сесії, зіграні поза сайтом, додають у модуль чи кампанію — навіть завершені (План 81). */
  protected readonly pastAddable = computed(() => {
    const g = this.game();
    return (
      !!g && this.isGm() && g.kind !== 'oneshot' && g.status !== 'draft' && g.status !== 'cancelled'
    );
  });
  protected readonly manageable = computed(() => {
    const s = this.game()?.status;
    return s === 'recruiting' || s === 'started';
  });

  /** Склад (вихід, виключення, бан) змінюється й під час паузи (як на бекенді). */
  protected readonly membersManageable = computed(
    () => this.manageable() || this.game()?.status === 'paused',
  );

  /** Учасник може вийти, поки гра набирає, триває чи на паузі (як на бекенді). */
  protected readonly canLeave = computed(
    () =>
      this.signedIn() && !this.isGm() && this.relation() === 'member' && this.membersManageable(),
  );

  protected readonly canWithdraw = computed(
    () => this.signedIn() && !this.isGm() && this.relation() === 'pending',
  );
  /**
   * Ділитися можна опублікованою грою (і гостю); чернеткою (і скасованою чернеткою) та закритою
   * адміністрацією — ні.
   */
  protected readonly canShare = computed(() => {
    const g = this.game();
    return !!g && !!g.publishedAt && g.status !== 'draft' && !g.closedByAdmin;
  });

  protected readonly paused = computed(() => this.game()?.status === 'paused');
  /**
   * «Схожі відкриті ігри» (план кампанії, п. 20): опублікована гра, до якої сторонньому вже не
   * потрапити — набір не йде, місць немає чи гру завершено або скасовано. Майстру й учасникам — ні.
   */
  protected readonly showSimilar = computed(() => {
    const g = this.game();
    if (!g || !this.canShare() || this.isGm()) return false;
    if (this.relation() === 'member') return false;
    return !this.accepting() || ('freeSlots' in g && g.freeSlots === 0);
  });
  /** «Створити копію»: нова чернетка майстра → одразу її форма редагування. */
  protected async clone(): Promise<void> {
    const g = this.game();
    if (!g || this.busy() || !this.canClone()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      const copy = await firstValueFrom(this.api.clone(g.id));
      void this.announcer.announce(this.translate.instant('games.details.cloned'), 'polite');
      await this.router.navigate(['/games', copy.id, 'edit']);
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') {
        this.notice.set({ kind: 'error', key: `errors.${code}` });
        this.focusNotice();
      }
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Плашка «Наступної сесії ще немає» (План 68): майстру модуля чи кампанії, що набирає чи йде, без
   * жодної майбутньої сесії.
   */
  protected readonly noNextSession = computed(() => {
    const g = this.game();
    return !!g && this.isGm() && g.kind !== 'oneshot' && this.manageable() && !g.nextSessionAt;
  });

  /**
   * «Сесія нуль» (План 69): майстру модуля чи кампанії, що ще набирає гравців (до першої сесії), —
   * згорнутий чекліст очікувань.
   */
  protected readonly sessionZero = computed(() => {
    const g = this.game();
    return !!g && this.isGm() && g.kind !== 'oneshot' && g.status === 'recruiting';
  });

  /** «Підібрати час» з плашки: той самий діалог, що й у панелі голосувань (вона вантажиться ліниво). */
  protected async addSession(): Promise<void> {
    await this.sessionsList()?.addNew();
  }

  protected async pickTime(): Promise<void> {
    const panel = this.pollsPanel();
    if (panel) {
      await panel.findTimes();
      return;
    }
    this.host.nativeElement.querySelector('.polls')?.scrollIntoView({ block: 'start' });
  }

  /** «Поставити на паузу» — лише майстру кампейну, що набирає чи триває. */
  protected readonly canPause = computed(
    () => this.isGm() && this.game()?.kind !== 'oneshot' && this.manageable(),
  );
  /** Панель «Кампейн на паузі»: з якого моменту (у поясі глядача, без назви поясу) і причина. */
  protected readonly pauseInfo = computed(() => {
    const g = this.game();
    if (!g || g.status !== 'paused') return null;
    return {
      since: g.pausedAt ? formatDateTime(g.pausedAt, viewerTimeZone(this.auth.me())) : null,
      reasonKey: g.pauseReason ? `games.pause.reasons.${g.pauseReason}` : null,
      note: g.pauseNote ?? null,
    };
  });

  /** Стосунок глядача до гри (сервер віддає лише автентифікованому). */
  protected readonly relation = computed(() => this.game()?.viewer?.relation ?? null);
  /** Статус дозволяє заявки: `recruiting` або `started` з `showWhenFull` (як на бекенді). */
  private readonly openStatus = computed(() => {
    const g = this.game();
    return !!g && (g.status === 'recruiting' || (g.status === 'started' && g.showWhenFull));
  });
  /** Переоцінити час без зміни гри (натиск «Подати заявку»). */
  private readonly timeCheck = signal(0);
  /**
   * Стан ваншота за часом (як на бекенді); поза набором — `open`. «Зараз» — момент отримання гри
   * чи натиску кнопки: таймера немає.
   */
  private readonly phase = computed(() => {
    this.timeCheck();
    const g = this.game();
    return g && this.openStatus() ? oneshotPhase(g, new Date()) : 'open';
  });
  /** Ваншот почався чи минув: замість кнопки — пояснення. */
  protected readonly held = computed(() => this.phase() !== 'open');
  protected readonly accepting = computed(() => this.openStatus() && !this.held());
  /** Чому заявок немає в нікого (ключ i18n). */
  protected readonly closedKey = computed(() => {
    if (this.paused()) return 'games.details.pausedHint';
    const phase = this.phase();
    if (phase === 'started') return 'games.details.startedHint';
    return phase === 'ended' ? 'games.details.heldHint' : 'games.details.closedHint';
  });
  /** Чому подати заявку не можна (ключ i18n) або `null`. */
  protected readonly applyBlock = computed<string | null>(() => {
    const rel = this.relation();
    if (rel === 'banned') return 'games.details.bannedHint';
    if (rel === 'blacklisted') return 'games.details.blacklistedHint';
    return this.accepting() ? null : this.closedKey();
  });

  /** Хто може подати заявку — міг отримати й запрошення. */
  protected readonly canBeInvited = computed(
    () => this.auth.isActive() && !this.isGm() && this.relation() === 'none' && this.accepting(),
  );

  protected readonly systemName = computed(() => {
    const g = this.game();
    return g ? (g.system?.name ?? g.systemOther ?? '') : '';
  });
  protected readonly genreKey = computed(() => {
    const g = this.game();
    return g ? this.catalog.genreKey(g.genreId) : null;
  });
  /** Слаги каталожних попереджень (невідомі id пропускаються). */
  protected readonly warningSlugs = computed(() => {
    const g = this.game();
    const list = this.catalog.catalog()?.contentWarnings ?? [];
    if (!g) return [];
    return g.contentWarningIds
      .map((id) => list.find((w) => w.id === id)?.slug)
      .filter((s): s is string => !!s);
  });
  /** Безпека гри для показу; майстер нічого не заповнив — `null` (блоку немає). */
  protected readonly safety = computed(() => {
    const g = this.game();
    return g ? toSafetyView(g, this.catalog.catalog()?.contentWarnings ?? []) : null;
  });
  /** Є що показати в «Про гру» (опис, вимоги, попередження, безпека). */
  protected readonly hasAbout = computed(() => {
    const g = this.game();
    if (!g) return false;
    return !!(
      g.description ||
      g.requirements ||
      this.warningSlugs().length ||
      g.customWarnings.length ||
      this.safety()
    );
  });
  /** Найближча сесія має приблизний час (вікно цієї сесії з сервера). */
  protected readonly nextSessionApprox = computed(() => {
    const g = this.game();
    return !!g?.nextSessionAt && g.nextSessionWindowMinutes !== null;
  });
  /** Найближча сесія — у поясі глядача, без назви поясу (як на картці пошуку). */
  protected readonly nextSession = computed(() => {
    const g = this.game();
    if (!g?.nextSessionAt) return null;
    return formatWindow(
      g.nextSessionAt,
      g.nextSessionWindowMinutes,
      viewerTimeZone(this.auth.me()),
    );
  });
  /** Підпис, коли найближчої сесії немає: чернетка без дати — «Дату ще не визначено». */
  protected readonly noNextKey = computed(() =>
    this.game()?.startsAt === null ? NO_START_DATE_KEY : 'search.card.noNext',
  );
  /**
   * Тижневий розклад (дні й час) — теж у поясі глядача: дні задані в поясі гри й
   * переводяться кожен окремо (сесія може припасти на сусідній день).
   */
  protected readonly schedule = computed(
    (): {
      weekdays: Weekday[];
      time: string | null;
      end: string | null;
      nextDay: boolean;
    } | null => {
      const g = this.game();
      if (!g) return null;
      // Без дати старту (чернетка) часу ще немає — лише дні тижня в поясі гри.
      if (g.startsAt === null) {
        return { weekdays: [...g.weekdays], time: null, end: null, nextDay: false };
      }
      const viewer = viewerTimeZone(this.auth.me());
      const weekly = weeklyInZone(g.startsAt, g.timezone, g.weekdays, viewer);
      if (!g.startWindowMinutes) return { ...weekly, end: null, nextDay: false };
      // Вікно початку: кінець — той самий розрахунок від кінця вікна першої сесії; через
      // північ (у поясі глядача) — «наступного дня», як у списку «до».
      const start = new Date(g.startsAt);
      const endAt = windowEnd(start, g.startWindowMinutes);
      const end = weeklyInZone(endAt.toISOString(), g.timezone, g.weekdays, viewer).time;
      return { ...weekly, end, nextDay: localDate(endAt, viewer) !== localDate(start, viewer) };
    },
  );
  protected readonly durationHours = computed(() => formatHours(this.game()?.durationMinutes ?? 0));
  protected readonly returnTo = computed(() => `/games/${this.id()}`);

  constructor() {
    void this.catalog.load();
    const design = inject(PageDesign);
    effect(() => {
      const id = this.game()?.uiTheme;
      if (this.state() !== 'loading') untracked(() => design.offer(id));
    });
    effect(() => {
      const id = Number(this.id());
      void this.load(id);
    });
    // Кімнати гри: підписка на вході на сторінку, відписка на виході чи зміні гри.
    effect((onCleanup) => {
      const id = Number(this.id());
      if (!this.signedIn() || !Number.isInteger(id) || id <= 0) return;
      const handle = untracked(() =>
        this.watcher.open({
          gameId: id,
          watch: true,
          scopes: ['details', 'sessions', 'members', 'polls'],
        }),
      );
      this.watch.set(handle);
      onCleanup(() => {
        handle.stop();
        this.watch.set(null);
      });
    });
    // Стосунок глядача змінився (вступ, вихід, виключення) — сервер переоцінює кімнати.
    let relationKey: string | null = null;
    effect(() => {
      const key = `${this.game()?.id ?? ''}:${this.relation() ?? ''}:${this.isGm()}`;
      const handle = untracked(() => this.watch());
      if (relationKey !== null && key !== relationKey) handle?.rewatch();
      relationKey = key;
    });
    inject(DestroyRef).onDestroy(() => {
      if (this.flashTimer) clearTimeout(this.flashTimer);
      this.removeEventLd();
    });
    effect(() => {
      const g = this.game();
      const involved = this.isGm() || this.relation() === 'member' || g?.viewer?.wasMember === true;
      const key = g && involved && g.status !== 'draft' ? `${g.id}:${g.status}` : null;
      untracked(() => {
        if (key === this.ratingKey) return;
        this.ratingKey = key;
        this.canRateMembers.set(false);
        if (key) void this.loadRatingTargets(g!.id, key);
      });
    });
    // `?action=…` з нагадування про довгу паузу — відкриваємо діалог майстру один раз на
    // перехід; параметр прибираємо, тож повторне посилання на тій самій сторінці спрацює знову.
    // Кампейн уже не на паузі — коротке пояснення замість мовчання.
    effect(() => {
      const action = this.action();
      const g = this.game();
      if (!action) {
        this.actionHandled = null;
        return;
      }
      if (!g || !this.isGm()) return;
      const key = `${g.id}:${action}`;
      if (key === this.actionHandled) return;
      this.actionHandled = key;
      if (!(PAUSE_LINK_ACTIONS as readonly string[]).includes(action)) return;
      untracked(() => {
        void this.router.navigate([], {
          queryParams: { action: null },
          queryParamsHandling: 'merge',
          replaceUrl: true,
        });
        if (g.status === 'paused') {
          void this.runPauseAction(action as PauseAction);
        } else {
          this.notice.set({ kind: 'info', key: 'games.pause.linkStale' });
          this.focusNotice();
        }
      });
    });
    // Учасник бачить відповіді майстра на свої обмеження.
    effect(() => {
      const g = this.game();
      const member = !this.isGm() && this.relation() === 'member';
      untracked(() => {
        if (!g || !member) {
          this.myConstraints.set(null);
          this.constraintsFor = null;
        } else if (this.constraintsFor !== g.id) {
          this.constraintsFor = g.id;
          void this.loadMyConstraints(g.id);
        }
      });
    });
  }

  /** Склад чи сесії змінились — тихо оновлюємо вільні місця й найближчу сесію. */
  protected async membersChanged(): Promise<void> {
    this.quiet();
    await this.load(Number(this.id()), true);
    this.refreshRatingTargets();
  }

  /** Голосування застосовано чи сесію перенесено з панелі «Спільний час». */
  protected async scheduleChanged(): Promise<void> {
    this.quiet();
    await this.load(Number(this.id()), true);
    await this.sessionsList()?.reload();
  }

  /** Склад змінився (вихід, виключення) — могли з'явитися «вихідні» оцінки. */
  private refreshRatingTargets(): void {
    const g = this.game();
    const key = this.ratingKey;
    if (g && key) void this.loadRatingTargets(g.id, key);
  }

  /** Власна дія глядача: її ж пінги не мають піднімати банер. */
  protected quiet(scopes?: GameChangeScope[]): void {
    this.watch()?.quiet(scopes);
  }

  /**
   * «Оновити» на банері: перечитати лише змінені частини й підсвітити те, що змінилось.
   * Деталі перечитуються завжди: склад і сесії впливають на вільні місця й найближчу сесію.
   */
  protected async refreshUpdates(): Promise<void> {
    const handle = this.watch();
    if (!handle || this.refreshing()) return;
    const scopes = handle.take();
    this.refreshing.set(true);
    try {
      const before = this.game();
      const ok = await this.load(Number(this.id()), true);
      const after = this.game();
      const failed: GameChangeScope[] = ok ? [] : ['details'];
      if (scopes.has('details') && before && after) {
        // Стосунок глядача й позначка перегляду — не зміни гри.
        const print = (g: FullGame) => JSON.stringify({ ...g, viewer: null, seen: null });
        if (print(before) !== print(after)) this.flashHead();
      }
      const [sessionsOk, membersOk, pollsOk] = await Promise.all([
        scopes.has('sessions') ? this.sessionsList()?.reload(true) : true,
        scopes.has('members') ? this.membersPanel()?.reload(true) : true,
        scopes.has('polls') ? this.pollsPanel()?.reload(true) : true,
      ]);
      if (sessionsOk === false) failed.push('sessions');
      if (membersOk === false) failed.push('members');
      if (pollsOk === false) failed.push('polls');
      if (scopes.has('members')) this.refreshRatingTargets();
      // Не вдалося перечитати — області повертаються, банер лишається.
      handle.restore(failed.filter((s) => scopes.has(s)));
    } finally {
      this.refreshing.set(false);
    }
    // Кнопка банера зникла — фокус на заголовок гри, а не в нікуди.
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>('.game h1, h1')?.focus(),
      { injector: this.injector },
    );
  }

  private flashHead(): void {
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashDetails.set(true);
    this.flashTimer = setTimeout(() => this.flashDetails.set(false), HIGHLIGHT_MS);
  }

  /** «Вийти з гри»: діалог робить запит сам; після виходу приватне зникає зі сторінки. */
  protected async leave(): Promise<void> {
    const g = this.game();
    if (!g || this.busy() || !this.canLeave()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      const ref = this.dialog.open<LeaveDialog, LeaveDialogData, boolean>(LeaveDialog, {
        data: { gameId: g.id, title: g.title },
        autoFocus: 'first-tabbable',
        restoreFocus: true,
        width: '560px',
        maxWidth: 'calc(100vw - 32px)',
      });
      if (!(await firstValueFrom(ref.afterClosed()))) return;
      this.quiet();
      await this.load(g.id, true);
      this.refreshRatingTargets();
      this.notice.set({ kind: 'info', key: 'games.details.left' });
      this.focusNotice();
    } finally {
      this.busy.set(false);
    }
  }

  /** «Змінити розклад» (кампанія) чи «Перетворити на кампанію» (ваншот). */
  protected async changeRule(mode: ScheduleRuleDialogData['mode']): Promise<void> {
    const g = this.game();
    if (!g || this.busy() || !this.isGm() || !this.manageable()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      const ref = this.dialog.open<ScheduleRuleDialog, ScheduleRuleDialogData, GameDto>(
        ScheduleRuleDialog,
        {
          data: { game: g, mode },
          autoFocus: 'first-tabbable',
          restoreFocus: true,
          width: '600px',
          maxWidth: 'calc(100vw - 32px)',
        },
      );
      const dto = await firstValueFrom(ref.afterClosed());
      if (!dto) return;
      this.quiet();
      await this.load(g.id, true);
      await this.sessionsList()?.reload();
      this.notice.set({
        kind: 'info',
        key:
          mode !== 'convert'
            ? 'games.details.scheduleChanged'
            : dto.kind === 'module'
              ? 'games.details.convertedModule'
              : 'games.details.converted',
      });
      this.focusNotice();
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * «Зробити кампанією» (лише опублікований модуль): підтвердження, бо назад «модуль» не
   * повернути; розклад і учасники не змінюються.
   */
  protected async makeCampaign(): Promise<void> {
    const g = this.game();
    if (!g || g.kind !== 'module' || this.busy() || !this.isGm()) return;
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data: {
        title: 'games.details.makeCampaignTitle',
        text: 'games.details.makeCampaignText',
        params: { title: g.title },
        confirm: 'games.details.makeCampaign',
      },
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      await firstValueFrom(this.api.makeCampaign(g.id));
      this.quiet();
      await this.load(g.id, true);
      this.notice.set({ kind: 'info', key: 'games.details.madeCampaign' });
      this.focusNotice();
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.notice.set({ kind: 'error', key: `errors.${code}` });
      this.focusNotice();
    } finally {
      this.busy.set(false);
    }
  }

  /** «Поставити на паузу»: діалог причини; після паузи — перечитати гру й сесії. */
  protected async pause(): Promise<void> {
    const g = this.game();
    if (!g || this.busy() || !this.canPause()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      const dto = await openPauseDialog(this.dialog, {
        gameId: g.id,
        title: g.title,
        beforeRequest: () => this.quiet(),
      });
      if (!dto) return;
      await this.afterPauseChange(g.id, 'games.pause.done.pause');
    } finally {
      this.busy.set(false);
    }
  }

  /** Дія з панелі паузи: «Відновити», «Оголосити донабір», «Завершити кампейн» чи «Скасувати гру». */
  protected async runPauseAction(action: PauseAction): Promise<void> {
    if (action === 'finish' || action === 'cancel') await this.closeGame(action);
    else await this.resume(action === 'recruit');
  }

  /** «Відновити» / «Оголосити донабір»: діалог дати першої сесії. */
  protected async resume(recruit: boolean): Promise<void> {
    const g = this.game();
    if (!g || this.busy() || !this.isGm() || g.status !== 'paused') return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      const dto: GameTransitionDto | null = await openResumeDialog(this.dialog, {
        game: g,
        recruit,
        firstStart: g.startedAt === null,
        viewerTimezone: viewerTimeZone(this.auth.me()),
        beforeRequest: () => this.quiet(),
      });
      if (!dto) return;
      await this.afterPauseChange(g.id, resumedNoticeKey(dto, recruit));
    } finally {
      this.busy.set(false);
    }
  }

  /** «Скасувати гру» зі списку сесій ваншота — те саме підтвердження, що й деінде. */
  protected async cancelGame(): Promise<void> {
    const g = this.game();
    if (g?.kind !== 'oneshot' || !this.manageable()) return;
    await this.closeGame('cancel');
  }

  /**
   * «Завершити кампейн» / «Скасувати гру» з паузи (чи «Скасувати гру» ваншота, що набирає чи
   * йде) — після того самого підтвердження, що й деінде.
   */
  private async closeGame(action: 'finish' | 'cancel'): Promise<void> {
    const g = this.game();
    if (!g || this.busy() || !this.isGm()) return;
    const oneshotCancel = action === 'cancel' && g.kind === 'oneshot' && this.manageable();
    if (g.status !== 'paused' && !oneshotCancel) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
        data: {
          title: `games.confirm.${action}.title`,
          text: `games.confirm.${action}.text`,
          confirm: `games.confirm.${action}.confirm`,
          danger: true,
        },
        autoFocus: 'first-tabbable',
        restoreFocus: true,
      });
      if (!(await firstValueFrom(ref.afterClosed()))) return;
      this.quiet();
      await firstValueFrom(this.api.transition(g.id, action));
      await this.afterPauseChange(g.id, `games.my.done.${action}`);
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') {
        this.notice.set({ kind: 'error', key: `errors.${code}` });
        this.focusNotice();
      }
    } finally {
      this.busy.set(false);
    }
  }

  /** Після паузи, відновлення чи завершення: свої пінги тихі, гра й сесії — із сервера. */
  private async afterPauseChange(id: number, key: string): Promise<void> {
    this.quiet();
    await this.load(id, true);
    await this.sessionsList()?.reload();
    this.notice.set({ kind: 'info', key });
    this.focusNotice();
  }

  /** «Прибрати з каналу» закритої гри: інших полів уже не змінити, тож шлемо лише згоду. */
  protected async removeFromChannel(): Promise<void> {
    const g = this.game();
    if (!g || this.busy() || !this.isGm()) return;
    // Кнопку вимикаємо лише на час запиту: після «Скасувати» діалог вертає на неї фокус.
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data: {
        title: 'games.details.channelPost.confirm.title',
        text: 'games.details.channelPost.confirm.text',
        confirm: 'games.details.channelPost.confirm.confirm',
      },
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    if (!(await firstValueFrom(ref.afterClosed())) || this.busy()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      this.quiet();
      await firstValueFrom(this.api.update(g.id, { showInChannel: false }));
      await this.load(g.id, true);
      this.notice.set({ kind: 'info', key: 'games.details.channelPost.removed' });
      this.focusNotice();
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') {
        this.notice.set({ kind: 'error', key: `errors.${code}` });
        this.focusNotice();
      }
    } finally {
      this.busy.set(false);
    }
  }

  /** Діалог скарги на гру; після надсилання — повідомлення на сторінці. */
  protected async complain(g: { id: number; title: string }): Promise<void> {
    if (this.busy() || !this.canComplain()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      const ref = this.dialog.open<ComplaintDialog, ComplaintDialogData, boolean>(ComplaintDialog, {
        data: { kind: 'game', gameId: g.id, name: g.title },
        autoFocus: 'first-tabbable',
        restoreFocus: true,
        width: '560px',
        maxWidth: 'calc(100vw - 32px)',
      });
      if (!(await firstValueFrom(ref.afterClosed()))) return;
      this.notice.set({ kind: 'info', key: 'moderation.complain.sent' });
      this.focusNotice();
    } finally {
      this.busy.set(false);
    }
  }

  /** «Скопіювати посилання» з меню «Поділитися»: не вдалося — саме посилання в повідомленні. */
  protected shared(r: GameShareResult): void {
    if ('announcement' in r) {
      const key = r.announcement ? 'games.share.announce.copied' : 'games.share.announce.failed';
      this.notice.set({ kind: r.announcement ? 'info' : 'error', key, silent: true });
      void this.announcer.announce(
        this.translate.instant(key) as string,
        r.announcement ? 'polite' : 'assertive',
      );
      return;
    }
    if ('storyFailed' in r) {
      this.notice.set({ kind: 'error', key: 'games.share.storyFailed', silent: true });
      void this.announcer.announce(
        this.translate.instant('games.share.storyFailed') as string,
        'assertive',
      );
      return;
    }
    const { copied, url } = r;
    const key = copied ? 'games.share.copied' : 'games.share.copyFailed';
    this.notice.set({ kind: copied ? 'info' : 'error', key, params: { url }, silent: true });
    // Окремо, а не живою областю: повторне копіювання дає той самий текст, і область мовчала б.
    void this.announcer.announce(
      this.translate.instant(key, { url }) as string,
      copied ? 'polite' : 'assertive',
    );
  }

  protected async retry(): Promise<void> {
    await this.load(Number(this.id()));
  }

  /** Діалог заявки; запит робить сам діалог. */
  protected async apply(): Promise<void> {
    const g = this.game();
    if (!g || this.busy()) return;
    // Сторінка могла простояти відкритою до початку гри.
    this.timeCheck.update((n) => n + 1);
    if (this.applyBlock()) {
      afterNextRender(
        () => this.host.nativeElement.querySelector<HTMLElement>('.apply-hint')?.focus(),
        { injector: this.injector },
      );
      return;
    }
    this.busy.set(true);
    this.notice.set(null);
    try {
      const data: ApplyDialogData = {
        gameId: g.id,
        title: g.title,
        warningSlugs: this.warningSlugs(),
        customWarnings: g.customWarnings,
        questions: g.applicationQuestions,
        safety: this.safety(),
        blockedPlayer: !!g.blockedPlayer,
        minorPaid: !!g.priceUah && this.isMinor(),
      };
      const ref = this.dialog.open<ApplyDialog, ApplyDialogData, ApplyDialogResult>(ApplyDialog, {
        data,
        // Фокус — одразу в полі форми: без опису зчитувач проминув би попередження.
        ...(g.blockedPlayer ? { ariaDescribedBy: APPLY_BLOCKED_ID } : {}),
        autoFocus: 'first-tabbable',
        restoreFocus: true,
        width: '640px',
        maxWidth: 'calc(100vw - 32px)',
      });
      const result = await firstValueFrom(ref.afterClosed());
      if (!result) return;
      this.quiet();
      if (result.status === 'applied') {
        this.setViewer({ relation: 'pending', applicationId: result.application.id });
        this.notice.set({
          kind: 'info',
          key: 'games.details.applied',
          link: true,
          silent: result.announced,
        });
      } else {
        // Заявка вже є (інша вкладка) — беремо актуальний стан із сервера.
        this.notice.set({ kind: 'info', key: 'games.details.alreadyApplied', link: true });
        await this.load(g.id, true);
      }
    } finally {
      this.busy.set(false);
    }
  }

  /** Відкликати власну `pending`-заявку — лише після підтвердження. */
  protected async withdraw(): Promise<void> {
    const id = this.game()?.viewer?.applicationId;
    if (!id || this.busy()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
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
      await firstValueFrom(this.applications.withdraw(id));
      this.quiet();
      this.setViewer({ relation: 'none', applicationId: null });
      this.notice.set({ kind: 'info', key: 'games.details.withdrawn' });
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.notice.set({ kind: 'error', key: `errors.${code}` });
    } finally {
      this.busy.set(false);
    }
  }

  private async loadRatingTargets(gameId: number, key: string): Promise<void> {
    try {
      const set = await firstValueFrom(this.ratings.targets(gameId));
      if (this.ratingKey !== key) return;
      this.canRateMembers.set(set.targets.some((t) => t.state === 'open'));
    } catch {
      // Кнопка необов'язкова: без неї оцінити можна зі сповіщення чи сторінки «Оцінити».
    }
  }

  private async loadMyConstraints(gameId: number): Promise<void> {
    try {
      // Затверджені заявки огляд віддає всі (живі — без сторінок).
      const { items: mine } = await firstValueFrom(this.applications.overview());
      if (this.constraintsFor !== gameId) return;
      // Затверджена заявка на цю гру; якщо їх кілька (виключили й прийняли знову) — новіша.
      const approved = mine
        .filter((a) => a.gameId === gameId && a.status === 'approved')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      this.myConstraints.set(approved?.constraints ?? []);
    } catch {
      // Блок необов'язковий: без нього сторінка гри працює.
      this.myConstraints.set(null);
    }
  }

  private focusNotice(): void {
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>('.notice-area')?.focus(),
      { injector: this.injector },
    );
  }

  private setViewer(viewer: GameViewerDto): void {
    this.view.update((v) => (v && !isRestrictedGame(v) ? { ...v, viewer } : v));
  }

  /** `silent` — оновити дані без стану «завантаження» (після дії на сторінці). */
  private async load(id: number, silent = false): Promise<boolean> {
    const seq = ++this.seq;
    if (!silent) {
      this.state.set('loading');
      this.view.set(null);
      this.notice.set(null);
    }
    if (!Number.isInteger(id) || id <= 0) {
      this.state.set('notFound');
      return false;
    }
    try {
      const g = await firstValueFrom(this.api.get(id));
      if (seq !== this.seq) return true;
      this.view.set(g);
      this.state.set('ready');
      this.updateSeo(g);
      return true;
    } catch (err) {
      if (seq !== this.seq) return true;
      const notFound = toApiError(err).status === 404;
      this.state.set(notFound ? 'notFound' : 'error');
      if (notFound) this.seo.set({ titleKey: 'games.details.notFound', noindex: true });
      return false;
    }
  }

  /**
   * Назва гри у вкладці й превʼю; 16+/18+/21+, приховані, чернетки й скасовані — без індексації.
   * Гра, що набирає й індексується, — ще й розмітка `Event` (найближча сесія) для пошуковиків.
   */
  private updateSeo(g: GameViewDto): void {
    this.removeEventLd();
    if (isRestrictedGame(g)) {
      this.seo.set({ title: g.title, noindex: true });
      return;
    }
    const noindex = g.ageRating !== 'none' || g.unlisted === true || NOINDEX_STATUSES.has(g.status);
    this.seo.set({ title: g.title, description: g.description, image: g.coverUrl, noindex });
    const recruiting = g.status === 'recruiting' || (g.status === 'started' && g.showWhenFull);
    const ld = !noindex && recruiting ? gameEventLd(g, this.doc.location.origin) : null;
    if (ld) this.removeEventLd = putJsonLd(this.doc, EVENT_LD_ID, ld);
  }

  private removeEventLd: () => void = () => undefined;
}
