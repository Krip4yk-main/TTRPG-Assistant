import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslatePipe } from '@ngx-translate/core';
import {
  EARLIER_SESSIONS_PAGE,
  SUPPORT_NUDGE_RECENT_DAYS,
  EARLIER_SESSIONS_PAGE_MAX,
  REPLACEMENT_WINDOW_HOURS,
  SESSION_RATING_WINDOW_DAYS,
  SYSTEM_CANCEL_REASONS,
  X_CARD_COOLDOWN_SEC,
  xCardWindow,
  earlierSessionsCursor,
  type EarlierSessionsDto,
  type RsvpStatus,
  type SessionDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AuthStore } from '../../../core/auth/auth.store';
import { NotesApi, type NoteSource } from '../../../core/notes/notes.api';
import {
  formatDateTime,
  formatWindow,
  utcToZonedInput,
  viewerTimeZone,
} from '../../../core/i18n/dates';
import { SessionsApi, type SessionsPage } from '../../../core/sessions/sessions.api';
import { changedKeys, Highlighter } from '../../../core/realtime/highlight';
import { ViewsService } from '../../../core/views/views.service';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';
import { NoteEditor } from '../../notes/note-editor/note-editor';
import { SupportNudge } from '../../../shared/support-nudge/support-nudge';
import { ReplacementCall } from '../replacement-call/replacement-call';
import {
  FinishSessionDialog,
  PIN_FIRST,
  type FinishSessionDialogData,
  type FinishSessionResult,
} from '../finish-session-dialog/finish-session-dialog';
import {
  CancelSessionDialog,
  type CancelSessionDialogData,
} from '../session-actions/cancel-session-dialog';
import {
  RECORD_NOT_HELD,
  SessionRecordDialog,
  type SessionRecordDialogData,
  type SessionRecordResult,
} from '../session-record-dialog/session-record-dialog';
import { RescheduleDialog, type RescheduleDialogData } from '../session-actions/reschedule-dialog';
import {
  SessionSummaryDialog,
  type SessionSummaryDialogData,
} from '../session-actions/session-summary-dialog';
import { openSessionAlternatives } from '../../scheduling/session-alternatives-dialog/open-session-alternatives';
import { openPinTime } from '../../scheduling/pin-time-dialog/open-pin-time';
import { formatHours } from '../../../core/i18n/duration';
import {
  ExtendSessionDialog,
  type ExtendSessionDialogData,
} from '../session-actions/extend-session-dialog';
import { momentAfter } from '../session-actions/moment-after';
import { RANK_APPEARANCE, byRank, type ActionRank } from '../../../shared/action-rank';

/** Дія майстра над сесією; `pin` — «Уточнити час» сесії з приблизним часом. */
export type SessionAction =
  | 'pin'
  | 'alternatives'
  | 'reschedule'
  | 'cancel'
  | 'cancelGame'
  | 'finish'
  | 'confirmAuto'
  | 'edit'
  | 'notHeld'
  | 'extend';

/** Додану вручну минулу сесію прибрано: рядка більше немає. */
const REMOVED = 'removed' as const;
/** Скільки сесія автоматики без підтвердження лишається видимою у згорнутому списку. */
const AUTO_REVIEW_MS = 7 * 86_400_000;

/** Дія майстра над підсумком проведеної сесії. */
export type SummaryAction = 'edit' | 'send';

/** Підсумок, довший за це (символів чи рядків), згортається до 3 рядків. */
const SUMMARY_CLAMP_CHARS = 240;
const SUMMARY_CLAMP_LINES = 3;

/** Позиція сесії в списку (порядок: час початку, потім id). */
type SessionPos = Pick<SessionDto, 'id' | 'startsAt'>;

const comparePos = (a: SessionPos, b: SessionPos): number =>
  Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id - b.id;

/** Завантажені раніші сесії: до якої позиції дійшли й звідки продовжити. */
interface EarlierSessions {
  items: SessionDto[];
  /** Остання (найстаріша) завантажена; `null` — ще не завантажували. */
  floor: SessionPos | null;
  /** Наступна сторінка; `null` — з початку (`floor = null`) або кінець. */
  cursor: string | null;
}

const NO_EARLIER: EarlierSessions = { items: [], floor: null, cursor: null };

interface Message {
  kind: 'error' | 'info';
  key: string;
}

const SESSION_RATING_WINDOW_MS = SESSION_RATING_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** Як часто оновлюється «зараз» (межа майбутніх і минулих, «очікує завершення»), мс. */
const CLOCK_MS = 60_000;

const DIALOG_OPTIONS = {
  autoFocus: 'first-tabbable',
  restoreFocus: true,
  width: '560px',
  maxWidth: 'calc(100vw - 32px)',
} as const;

/**
 * Сесії гри (сторінка гри — майстру й активним учасникам): майбутні й минулі, статус,
 * позначка «перенесено», причина скасування, підсумок (довгий — згорнутий до 3 рядків; майстер
 * може його змінити й один раз надіслати учасникам). Час — у поясі глядача з назвою поясу,
 * якщо він відрізняється від поясу гри. Майстер (поки гра набирає чи йде) може перенести чи
 * скасувати заплановану сесію, а завершити — лише ту, що вже почалась (також на паузі).
 * Проведені й скасовані понад 30 діб тому — за кнопкою «Показати раніші».
 */
@Component({
  selector: 'nri-sessions-list',
  imports: [
    NgTemplateOutlet,
    RouterLink,
    MatButtonModule,
    MatIconModule,
    MatTooltipModule,
    TranslatePipe,
    NoteEditor,
    ReplacementCall,
    SupportNudge,
  ],
  templateUrl: './sessions-list.html',
  styleUrl: './sessions-list.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SessionsList {
  private readonly api = inject(SessionsApi);
  private readonly auth = inject(AuthStore);
  private readonly dialog = inject(MatDialog);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly notes = inject(NotesApi);

  readonly gameId = input.required<number>();
  /** IANA-пояс гри. */
  readonly timezone = input.required<string>();
  readonly isGm = input(false);
  /** Співмайстер (План 70): переносить і скасовує сесії, уточнює час — без завершення й підсумків. */
  readonly coGm = input(false);
  /** Гра `recruiting`/`started`: сесіями можна керувати. */
  readonly manageable = input(false);
  /** Кампейн на паузі: лише «Завершити» (і «Уточнити час») для сесій, що вже почались. */
  readonly paused = input(false);
  /** Кампанія: після проведеної сесії її учасників можна оцінити (ваншот — лише підсумково). */
  readonly rateable = input(false);
  /** Ваншот: окрему сесію не скасовують — «Скасувати гру» (її підтвердження веде сторінка гри). */
  readonly oneshot = input(false);
  /** Майстер може додати минулу сесію, зіграну поза сайтом (модуль чи кампанія, План 81). */
  readonly pastAddable = input(false);
  /** Тривалість сесій за розкладом гри — підказка для нової сесії. */
  readonly durationMinutes = input<number | null>(null);
  /** Майстер чи співмайстер може додати майбутню сесію: модуль або кампанія, що набирає чи йде. */
  protected readonly addable = computed(
    () => (this.isGm() || this.coGm()) && this.manageable() && !this.oneshot(),
  );
  /** Гра завершена: під списком — тихий рядок «Підтримати» (План 71). */
  readonly finished = input(false);
  /** Сесії змінились — сторінці варто оновити «найближчу сесію». */
  readonly changed = output<void>();
  /** Майстер ваншота обрав «Скасувати гру»: підтвердження й запит — на сторінці гри. */
  readonly cancelGame = output<void>();
  /** Глядач сам змінив дані (RSVP) — власний пінг не має піднімати банер. */
  readonly mutated = output<void>();

  /** Список із сервера; `null` — ще не завантажено. */
  private readonly listed = signal<SessionsPage | null>(null);
  private readonly earlier = signal<EarlierSessions>(NO_EARLIER);
  /** Список разом із завантаженими ранішими, без повторів (свіжіший — зі списку). */
  protected readonly sessions = computed<SessionDto[] | null>(() => {
    const listed = this.listed();
    if (!listed) return null;
    const ids = new Set(listed.items.map((s) => s.id));
    const rest = this.earlier().items.filter((s) => !ids.has(s.id));
    return [...rest, ...listed.items].sort(comparePos);
  });
  /**
   * Тихий рядок «Підтримати» (План 71): гра завершена або сесію завершено за останні
   * {@link SUPPORT_NUDGE_RECENT_DAYS} дні. Список бачать лише майстер і учасники.
   */
  protected readonly supportNudge = computed(() => {
    if (this.finished()) return true;
    const since = this.now() - SUPPORT_NUDGE_RECENT_DAYS * 86_400_000;
    return (this.sessions() ?? []).some(
      (s) => s.status === 'done' && !!s.doneAt && Date.parse(s.doneAt) >= since,
    );
  });
  /** Є ще не показані раніші сесії — кнопка «Показати раніші». */
  protected readonly moreEarlier = computed(() => {
    const { floor, cursor } = this.earlier();
    return floor ? cursor !== null : (this.listed()?.hasEarlier ?? false);
  });
  protected readonly earlierBusy = signal(false);
  protected readonly earlierFailed = signal(false);
  /** Останнє завантаження списку: застарілі відповіді не застосовуються. */
  private current: Promise<boolean> = Promise.resolve(true);
  private loadSeq = 0;
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<Message | null>(null);
  /**
   * «Зараз» — єдина межа між майбутніми й минулими для списку, статусу й дій майстра;
   * оновлюється щохвилини й після кожного завантаження.
   */
  private readonly now = signal(Date.now());
  /** Сесії з розгорнутою приватною нотаткою. */
  protected readonly openNotes = signal<ReadonlySet<number>>(new Set());
  private readonly noteSources = new Map<number, NoteSource>();
  /** Бейджі «Нове/Оновлено» — лише учасникам (сесії створює майстер). */
  private readonly seen = inject(ViewsService).tracker('session');
  protected readonly flash = new Highlighter<number>();
  /** Сесія, RSVP якої зберігається. */
  protected readonly rsvpBusy = signal<number | null>(null);
  /** Розгорнуті списки учасників у зведенні RSVP (майстер). */
  protected readonly openSummaries = signal<ReadonlySet<number>>(new Set());
  protected readonly rsvpStatuses: readonly RsvpStatus[] = ['going', 'not_going'];
  /** Вигляд кнопки дії за рангом (залита / обведена / текстова). */
  protected readonly appearance = RANK_APPEARANCE;
  /** Розгорнуті довгі підсумки. */
  protected readonly openSummaryTexts = signal<ReadonlySet<number>>(new Set());
  /** X-Card: сесія, сигнал якої надсилається. */
  protected readonly xCardBusy = signal<number | null>(null);
  /** X-Card: до якого моменту (мс) кнопка неактивна після сигналу — ліміт сервера. */
  protected readonly xCardSentUntil = signal<ReadonlyMap<number, number>>(new Map());

  private readonly viewerZone = computed(() => viewerTimeZone(this.auth.me()));
  private readonly timers: ReturnType<typeof setTimeout>[] = [];

  protected readonly upcoming = computed(() =>
    (this.sessions() ?? []).filter((s) => Date.parse(s.startsAt) > this.now()),
  );
  /** Минулі — від найновішої. */
  protected readonly past = computed(() =>
    (this.sessions() ?? []).filter((s) => Date.parse(s.startsAt) <= this.now()).reverse(),
  );

  /**
   * Згорнутий список (за замовчуванням, вибір не запамʼятовується): найближча сесія (з
   * майбутніми скасованими перед нею), минулі, що ще йдуть чи чекають дії майстра,
   * і ті, з якими глядач щойно щось зробив; без майбутніх і незавершених — остання минула.
   */
  protected readonly expanded = signal(false);
  /** Сесії, над якими глядач діяв у згорнутому списку, — лишаються видимими. */
  private readonly kept = signal<ReadonlySet<number>>(new Set());
  private readonly brief = computed(() => {
    const up = this.upcoming();
    const past = this.past();
    const kept = this.kept();
    const nearest = up.findIndex((s) => s.status !== 'cancelled');
    const shownUp = new Set(
      up.filter((s, i) => (nearest >= 0 && i <= nearest) || kept.has(s.id)).map((s) => s.id),
    );
    const open = past.filter((s) => this.needsEye(s));
    const shownPast = new Set([...open, ...past.filter((s) => kept.has(s.id))].map((s) => s.id));
    if (!shownUp.size && !open.length && past[0]) {
      shownPast.add(past[0].id);
    }
    return {
      upcoming: up.filter((s) => shownUp.has(s.id)),
      past: past.filter((s) => shownPast.has(s.id)),
      hiddenUp: up.length - shownUp.size,
      hiddenPast: past.length - shownPast.size,
    };
  });
  /** Є що згортати: приховані завантажені сесії або ще не завантажені раніші. */
  protected readonly collapsible = computed(() => {
    const b = this.brief();
    return b.hiddenUp + b.hiddenPast > 0 || this.moreEarlier();
  });
  protected readonly collapsed = computed(() => !this.expanded() && this.collapsible());
  protected readonly shownUpcoming = computed(() =>
    this.collapsed() ? this.brief().upcoming : this.upcoming(),
  );
  protected readonly shownPast = computed(() =>
    this.collapsed() ? this.brief().past : this.past(),
  );
  /** Підпис кнопки «Усі сесії» з кількістю прихованих. */
  protected readonly expandLabel = computed(() => {
    const { hiddenUp: up, hiddenPast: past } = this.brief();
    const key = up && past ? 'both' : up ? 'upcoming' : past ? 'past' : 'earlier';
    return { key: `sessions.showAll.${key}`, params: { up, past } };
  });

  /**
   * Минула сесія, яку не ховаємо: ще йде (до кінця тривалості) або майстру треба щось
   * зробити (завершити, уточнити час).
   */
  private needsEye(s: SessionDto): boolean {
    // Автоматика відмітила щойно: майстру варто перевірити (давніші не заважають).
    if (s.autoDone && this.now() - Date.parse(s.startsAt) < AUTO_REVIEW_MS) return true;
    if (s.status !== 'scheduled') return false;
    const end = Date.parse(s.startsAt) + s.durationMinutes * 60_000;
    return this.now() <= end || this.actions(s).length > 0;
  }

  protected toggleExpanded(): void {
    this.expanded.update((v) => !v);
  }

  private keep(id: number): void {
    this.kept.update((k) => new Set(k).add(id));
  }

  constructor() {
    effect(() => {
      const id = this.gameId();
      untracked(() => {
        this.expanded.set(false);
        this.kept.set(new Set());
        this.listed.set(null);
        this.earlier.set(NO_EARLIER);
        this.earlierFailed.set(false);
        void this.load(id);
      });
    });
    const clock = setInterval(() => this.now.set(Date.now()), CLOCK_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(clock);
      for (const t of this.timers) clearTimeout(t);
      this.flash.dispose();
    });
  }

  protected badge(s: SessionDto) {
    return this.isGm() ? null : this.seen.badge(s.id);
  }

  /** RSVP — учаснику (не майстру) на заплановану майбутню сесію. */
  protected canRsvp(s: SessionDto): boolean {
    return !this.isGm() && s.status === 'scheduled' && Date.parse(s.startsAt) > this.now();
  }

  /**
   * X-Card — учаснику (не майстру), коли майстер її увімкнув, на нескасованій сесії у вікні:
   * від пів години до початку до пів години після кінця (як перевіряє сервер).
   */
  protected canXCard(s: SessionDto): boolean {
    if (this.isGm() || !s.xCard || s.status === 'cancelled') return false;
    const { from, to } = xCardWindow({ ...s, startsAt: new Date(s.startsAt) });
    const now = this.now();
    return now >= from.getTime() && now <= to.getTime();
  }

  /** Сигнал уже надіслано й ліміт ще не минув — кнопка неактивна, поруч «Майстер отримав…». */
  protected xCardSent(s: SessionDto): boolean {
    return (this.xCardSentUntil().get(s.id) ?? 0) > this.now();
  }

  /** Без підтвердження й пояснень: одне натискання — анонімний сигнал майстру. */
  protected async raiseXCard(s: SessionDto): Promise<void> {
    if (this.xCardBusy() !== null || this.xCardSent(s)) return;
    this.xCardBusy.set(s.id);
    this.message.set(null);
    try {
      await firstValueFrom(this.api.xCard(s.id));
      this.markXCardSent(s.id, X_CARD_COOLDOWN_SEC);
    } catch (err) {
      const { code, details } = toApiError(err);
      if (code === 'RATE_LIMITED') {
        // Сигнал із цієї сесії вже дійшов (напр. з іншої вкладки) — той самий стан.
        const after = (details as { retryAfterSec?: unknown } | undefined)?.retryAfterSec;
        this.markXCardSent(s.id, typeof after === 'number' ? after : X_CARD_COOLDOWN_SEC);
      } else if (code !== 'UNAUTHENTICATED') {
        this.message.set({ kind: 'error', key: `errors.${code}` });
      }
    } finally {
      this.xCardBusy.set(null);
    }
  }

  private markXCardSent(sessionId: number, seconds: number): void {
    const now = Date.now();
    this.now.set(now);
    this.xCardSentUntil.update((m) => new Map(m).set(sessionId, now + seconds * 1000));
    // «Зараз» оновлюється щохвилини — кнопка знову стане активною точно в кінці ліміту.
    const timer = setTimeout(() => this.now.set(Date.now()), seconds * 1000 + 50);
    this.timers.push(timer);
  }

  /** Зведення RSVP майстру — на заплановані майбутні. */
  protected summaryFor(s: SessionDto) {
    return this.isGm() && s.status === 'scheduled' && Date.parse(s.startsAt) > this.now()
      ? s.rsvpSummary
      : null;
  }

  protected noAnswer(s: SessionDto): number {
    const sum = s.rsvpSummary;
    return sum ? sum.members.filter((m) => m.status === null).length : 0;
  }

  protected toggleSummary(s: SessionDto): void {
    this.openSummaries.update((open) => {
      const next = new Set(open);
      if (!next.delete(s.id)) next.add(s.id);
      return next;
    });
  }

  /** Довгий підсумок показуємо згорнутим до 3 рядків із «Показати повністю». */
  protected isLongSummary(s: SessionDto): boolean {
    const text = s.summary ?? '';
    return text.length > SUMMARY_CLAMP_CHARS || text.split('\n').length > SUMMARY_CLAMP_LINES;
  }

  protected toggleSummaryText(s: SessionDto): void {
    this.openSummaryTexts.update((open) => {
      const next = new Set(open);
      if (!next.delete(s.id)) next.add(s.id);
      return next;
    });
  }

  /**
   * Підсумок проведеної сесії майстру: змінити (чи додати) — завжди, навіть після завершення
   * гри; надіслати учасникам — один раз і лише непорожній.
   */
  protected summaryActions(s: SessionDto): SummaryAction[] {
    if (!this.isGm() || s.status !== 'done') return [];
    return s.summary && !s.summarySentAt && !s.historyOnly ? ['edit', 'send'] : ['edit'];
  }

  /** «Надіслано <дата>» — майстру, після надсилання підсумку. */
  protected sentWhen(s: SessionDto): string | null {
    return this.isGm() && s.summarySentAt
      ? formatDateTime(s.summarySentAt, this.viewerZone())
      : null;
  }

  protected async runSummary(s: SessionDto, action: SummaryAction): Promise<void> {
    if (this.busy()) return;
    // Зайнято вже на час підтвердження: подвійний клік не відкриє другого діалогу й не
    // надішле підсумок двічі.
    this.busy.set(true);
    try {
      // Надсилання незворотне (учасники одразу отримують сповіщення) — спершу підтвердження.
      if (action === 'send' && !(await this.confirmSend())) return;
      this.message.set(null);
      this.keep(s.id);
      const dto =
        action === 'edit'
          ? await firstValueFrom(
              this.dialog
                .open<SessionSummaryDialog, SessionSummaryDialogData, SessionDto>(
                  SessionSummaryDialog,
                  {
                    ...DIALOG_OPTIONS,
                    data: {
                      sessionId: s.id,
                      when: this.when(s),
                      summary: s.summary,
                      sent: s.summarySentAt !== null,
                    },
                  },
                )
                .afterClosed(),
            )
          : await firstValueFrom(this.api.sendSummary(s.id));
      if (!dto) return;
      // Власна зміна: пінг сесій від неї не має піднімати банер оновлень.
      this.mutated.emit();
      this.patch(s.id, dto);
      this.message.set({
        kind: 'info',
        key: action === 'edit' ? 'sessions.done.summary' : 'sessions.done.summarySent',
      });
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.message.set({ kind: 'error', key: `errors.${code}` });
    } finally {
      this.busy.set(false);
    }
  }

  private async confirmSend(): Promise<boolean> {
    const data: ConfirmDialogData = {
      title: 'sessions.summarySendConfirm.title',
      text: 'sessions.summarySendConfirm.text',
      confirm: 'sessions.summarySendConfirm.confirm',
    };
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data,
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    return !!(await firstValueFrom(ref.afterClosed()));
  }

  /** Оптимістично: показуємо вибір одразу, при помилці — повертаємо попередній. */
  protected async rsvp(s: SessionDto, status: RsvpStatus): Promise<void> {
    if (this.rsvpBusy() !== null || s.myRsvp === status) return;
    const previous = s.myRsvp;
    this.rsvpBusy.set(s.id);
    this.message.set(null);
    this.patch(s.id, { myRsvp: status });
    this.mutated.emit();
    try {
      const dto = await firstValueFrom(this.api.rsvp(s.id, status));
      // Ще раз: пінг міг прийти вже після вікна тиші, відкритого до запиту.
      this.mutated.emit();
      this.patch(s.id, dto);
      this.message.set({ kind: 'info', key: `sessions.rsvp.saved.${status}` });
    } catch (err) {
      this.patch(s.id, { myRsvp: previous });
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.message.set({ kind: 'error', key: `errors.${code}` });
    } finally {
      this.rsvpBusy.set(null);
    }
  }

  private patch(id: number, patch: Partial<SessionDto>): void {
    const apply = (list: SessionDto[]) => list.map((x) => (x.id === id ? { ...x, ...patch } : x));
    this.listed.update((l) => l && { ...l, items: apply(l.items) });
    this.earlier.update((e) => ({ ...e, items: apply(e.items) }));
  }

  /** Розгорнути/згорнути приватну нотатку сесії (лише учасникам і майстру — як і сам список). */
  protected toggleNote(s: SessionDto): void {
    this.openNotes.update((open) => {
      const next = new Set(open);
      if (!next.delete(s.id)) next.add(s.id);
      return next;
    });
  }

  /** Джерело нотатки сесії — одне на сесію, щоб редактор не перечитував її. */
  protected noteSource(s: SessionDto): NoteSource {
    let source = this.noteSources.get(s.id);
    if (!source) {
      source = this.notes.sessionPrivate(s.id);
      this.noteSources.set(s.id, source);
    }
    return source;
  }

  /**
   * Перезавантажити (після зміни правила розкладу чи за банером оновлень). `highlight` —
   * підсвітити сесії, що зʼявились або змінились.
   */
  async reload(highlight = false): Promise<boolean> {
    const before = this.sessions();
    const { floor } = this.earlier();
    const ok = await this.load(this.gameId(), true);
    const after = this.sessions();
    if (highlight && ok && after && after !== before) {
      // Рядок з-поза межі вже показаних раніших — не зміна: його просто ще не показували.
      const known = new Set([...(before ?? []), ...(this.listed()?.items ?? [])].map((x) => x.id));
      const revealed = after.filter(
        (x) => !known.has(x.id) && (!floor || comparePos(x, floor) < 0),
      );
      const skip = new Set(revealed.map((x) => x.id));
      this.flash.flash(changedKeys(before, after, (x) => x.id).filter((id) => !skip.has(id)));
    }
    return ok;
  }

  /** Точний час або вікно початку («5 груд. 2026 р., 18:00–21:00»). */
  protected when(s: SessionDto): string {
    return formatWindow(s.startsAt, s.startWindowMinutes, this.viewerZone());
  }

  /** Час ще приблизний (вікно) — позначка «час уточнюється» на запланованій сесії. */
  protected approximate(s: SessionDto): boolean {
    return s.status === 'scheduled' && s.startWindowMinutes !== null;
  }

  protected hours(s: SessionDto): string {
    return formatHours(s.durationMinutes);
  }

  /**
   * «Оцінити» — на проведеній сесії кампанії, поки не минуло 14 днів від завершення. Кого
   * саме (й чи був глядач присутній) вирішує сервер на сторінці оцінювання — без запиту
   * на кожну сесію тут.
   */
  protected canRate(s: SessionDto): boolean {
    if (!this.rateable() || s.status !== 'done' || s.historyOnly) return false;
    // Старі записи без `doneAt` — від початку сесії (сервер усе одно перевірить вікно).
    return this.now() - Date.parse(s.doneAt ?? s.startsAt) <= SESSION_RATING_WINDOW_MS;
  }

  /**
   * Є запланована чи проведена сесія: скасовану сесію ваншота поруч із нею не перенести (сервер
   * відмовить).
   */
  private readonly hasLiveSession = computed(() =>
    (this.sessions() ?? []).some((x) => x.status !== 'cancelled'),
  );

  /**
   * Дії майстра над сесією: лише `scheduled`; завершити — коли вже почалась. Сесії з
   * приблизним часом — спершу «Уточнити час» (без нього не почати гру й не завершити сесію).
   * Ранг (спільне правило дизайнів): головна — «Уточнити час», інакше «Завершити»; «Скасувати» —
   * небезпечна; решта — другорядні. Рядок упорядкований головна → другорядні → небезпечні.
   */
  /**
   * «Покликати на заміну» (План 74): майстер чи співмайстер, запланована сесія, що почнеться
   * протягом `REPLACEMENT_WINDOW_HOURS`; решту умов (чи є «дірка», чи вже кликали) знає бекенд.
   */
  protected replaceable(s: SessionDto): boolean {
    if (!(this.isGm() || this.coGm()) || !this.manageable() || s.status !== 'scheduled') {
      return false;
    }
    const left = Date.parse(s.startsAt) - this.now();
    return left > 0 && left <= REPLACEMENT_WINDOW_HOURS * 3_600_000;
  }

  protected actions(s: SessionDto): { id: SessionAction; rank: ActionRank }[] {
    // Проведену сесію майстер виправляє будь-коли (План 81).
    if (this.isGm() && s.status === 'done' && !s.autoDone)
      return [{ id: 'edit', rank: 'secondary' }];
    if (this.isGm() && s.status === 'done') {
      return [
        { id: 'confirmAuto', rank: 'secondary' },
        { id: 'notHeld', rank: 'secondary' },
      ];
    }
    if (
      this.isGm() &&
      this.oneshot() &&
      s.status === 'cancelled' &&
      this.manageable() &&
      !this.hasLiveSession()
    ) {
      // Сесія ваншота скасована (скасована до цієї зміни чи вручну): її можна перенести або скасувати гру.
      return byRank([
        { id: 'reschedule', rank: 'primary' },
        { id: 'cancelGame', rank: 'danger' },
      ]);
    }
    const coGm = !this.isGm() && this.coGm();
    if ((!this.isGm() && !coGm) || s.status !== 'scheduled') return [];
    const onPause = this.startedOnPause(s);
    if (!onPause && !this.manageable()) return [];
    const started = Date.parse(s.startsAt) <= this.now();
    // Сесії, що вже почались (чекають завершення), — справа майстра.
    if (coGm && started) return [];
    // «Інший час» — підбір альтернатив у ±3 доби (лише для майбутньої сесії).
    const list: SessionAction[] = onPause
      ? ['finish']
      : started
        ? // «Продовжити» — лише сесії з точним часом (з вікном спершу уточнюють час).
          s.startWindowMinutes === null
          ? ['extend', 'reschedule', 'cancel', 'finish']
          : ['reschedule', 'cancel', 'finish']
        : ['alternatives', 'reschedule', 'cancel'];
    const withPin = s.startWindowMinutes !== null ? ['pin' as const, ...list] : list;
    // Ваншот: замість скасування сесії — скасування всієї гри (лише майстер, як і завершення).
    const ids = withPin
      .map((id) => (id === 'cancel' && this.oneshot() ? 'cancelGame' : id))
      .filter((id) => !coGm || (id !== 'finish' && id !== 'cancelGame' && id !== 'extend'));
    const primary = ids.includes('pin') ? 'pin' : ids.includes('finish') ? 'finish' : null;
    return byRank(
      ids.map((id) => ({
        id,
        rank:
          id === primary
            ? 'primary'
            : id === 'cancel' || id === 'cancelGame'
              ? 'danger'
              : 'secondary',
      })),
    );
  }

  /**
   * Стан для підпису: заплановану, що вже почалась, показуємо як «очікує завершення», а якщо
   * гра вже не йде (завершити сесію не можна) — нейтрально «не завершена».
   * На паузі завершити можна сесію, що почалась до неї.
   */
  protected statusKey(s: SessionDto): string {
    if (s.status === 'scheduled' && Date.parse(s.startsAt) <= this.now()) {
      return this.manageable() || this.startedOnPause(s)
        ? 'sessions.status.awaiting'
        : 'sessions.status.unfinished';
    }
    return `sessions.status.${s.status}`;
  }

  /**
   * Підпис до «Очікує завершення»: коли автоматика позначить сесію проведеною (той самий день —
   * лише час); `null` — сесія ще не почалась, автоматика її не веде чи завершити її вже не можна.
   */
  protected autoFinishLabel(s: SessionDto): string | null {
    if (!s.autoFinishAt || this.statusKey(s) !== 'sessions.status.awaiting') return null;
    return momentAfter(s.autoFinishAt, s.startsAt, this.viewerZone());
  }

  /**
   * Сесію, що почалась до паузи кампейну, можна завершити, а приблизний час — спершу уточнити
   * (лише на момент, що вже минув).
   */
  private startedOnPause(s: SessionDto): boolean {
    return this.paused() && s.status === 'scheduled' && Date.parse(s.startsAt) <= this.now();
  }

  /** Системна причина скасування (код) — ключ перекладу; причина майстра — як є. */
  protected systemReasonKey(reason: string): string | null {
    return (SYSTEM_CANCEL_REASONS as readonly string[]).includes(reason)
      ? `sessions.systemReason.${reason}`
      : null;
  }

  protected async run(s: SessionDto, action: SessionAction): Promise<void> {
    if (this.busy()) return;
    if (action === 'cancelGame') {
      this.cancelGame.emit();
      return;
    }
    this.busy.set(true);
    this.message.set(null);
    this.keep(s.id);
    try {
      let done: string = action === 'alternatives' ? 'reschedule' : action;
      let result =
        action === 'alternatives'
          ? await openSessionAlternatives(this.dialog, {
              sessionId: s.id,
              viewerTimezone: this.viewerZone(),
            })
          : action === 'pin'
            ? await this.pin(s.id)
            : action === 'notHeld'
              ? await this.notHeld(s)
              : action === 'edit' || action === 'confirmAuto'
                ? await this.openRecord(s)
                : await firstValueFrom(this.openDialog(s, action).afterClosed());
      // «Не відбулася» з вікна правки — те саме підтвердження.
      if (result === RECORD_NOT_HELD) {
        result = await this.notHeld(s);
        done = 'notHeld';
      }
      if (result === REMOVED) {
        await this.load(this.gameId(), true);
        this.message.set({ kind: 'info', key: 'sessions.done.removed' });
        this.changed.emit();
        this.focus('#sessions-title');
        return;
      }
      // «Завершити» відмовило (409 SESSION_TIME_APPROXIMATE): майстер обрав «Уточнити час».
      if (result === PIN_FIRST) {
        result = await this.pin(s.id);
        // Як у «Моїх іграх»: час уточнено — тепер сесію можна завершити.
        done = 'pinThenFinish';
      }
      if (!result) return;
      // Завершення зсуває вікно матеріалізації — беремо список із сервера. Стара сесія після
      // завершення переходить до раніших — дозавантажуємо до неї, щоб рядок не зник.
      // Дату могли змінити — шукаємо рядок уже на новому місці.
      const at = action === 'edit' || action === 'confirmAuto' ? result : s;
      if (!(await this.load(this.gameId(), true, at))) this.keepRow(result);
      this.message.set({ kind: 'info', key: `sessions.done.${done}` });
      this.changed.emit();
      this.focus(`[data-session-id="${s.id}"]`);
    } finally {
      this.busy.set(false);
    }
  }

  protected async retry(): Promise<void> {
    await this.load(this.gameId());
  }

  private openRecord(s: SessionDto | null): Promise<SessionRecordResult | undefined> {
    return firstValueFrom(
      this.dialog
        .open<SessionRecordDialog, SessionRecordDialogData, SessionRecordResult>(
          SessionRecordDialog,
          {
            ...DIALOG_OPTIONS,
            data: {
              gameId: this.gameId(),
              session: s,
              timezone: this.timezone(),
              viewerTimezone: this.viewerZone(),
              durationMinutes: this.sessions()?.at(-1)?.durationMinutes,
              beforeRequest: () => this.mutated.emit(),
            },
          },
        )
        .afterClosed(),
    );
  }

  /** «Додати сесію»: майбутня сесія поза розкладом; час і тривалість — як у останньої з них. */
  async addNew(): Promise<void> {
    if (this.busy() || !this.addable()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      const last = this.sessions()?.findLast((s) => !s.historyOnly);
      const added = await firstValueFrom(
        this.dialog
          .open<RescheduleDialog, RescheduleDialogData, SessionDto>(RescheduleDialog, {
            ...DIALOG_OPTIONS,
            data: {
              session: null,
              gameId: this.gameId(),
              durationMinutes: this.durationMinutes() ?? last?.durationMinutes ?? 180,
              time: last ? utcToZonedInput(last.startsAt, this.timezone()).time : '',
              timezone: this.timezone(),
              viewerTimezone: this.viewerZone(),
              beforeRequest: () => this.mutated.emit(),
            },
          })
          .afterClosed(),
      );
      if (!added) return;
      this.keep(added.id);
      if (!(await this.load(this.gameId(), true, added))) this.keepRow(added);
      this.message.set({ kind: 'info', key: 'sessions.done.add' });
      this.changed.emit();
      this.focus(`[data-session-id="${added.id}"]`);
    } finally {
      this.busy.set(false);
    }
  }

  /** «Додати минулу сесію», зіграну поза сайтом (План 81). */
  protected async addPast(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      const added = await this.openRecord(null);
      if (!added || added === RECORD_NOT_HELD) return;
      this.keep(added.id);
      if (!(await this.load(this.gameId(), true, added))) this.keepRow(added);
      this.message.set({ kind: 'info', key: 'sessions.done.past' });
      this.changed.emit();
      this.focus(`[data-session-id="${added.id}"]`);
    } finally {
      this.busy.set(false);
    }
  }

  /** Підтвердження й запит; відмова сервера — повідомленням, сесія лишається як була. */
  private async notHeld(s: SessionDto): Promise<SessionDto | typeof REMOVED | null> {
    const remove = s.historyOnly === true;
    const data: ConfirmDialogData = {
      title: remove ? 'sessions.notHeld.removeTitle' : 'sessions.notHeld.title',
      text: remove
        ? 'sessions.notHeld.removeText'
        : this.oneshot()
          ? 'sessions.notHeld.textOneshot'
          : 'sessions.notHeld.text',
      params: { when: this.when(s) },
      confirm: remove ? 'sessions.notHeld.removeConfirm' : 'sessions.notHeld.confirm',
      danger: true,
    };
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data,
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return null;
    this.mutated.emit();
    try {
      return (await firstValueFrom(this.api.notHeld(s.id))) ?? REMOVED;
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.message.set({ kind: 'error', key: `errors.${code}` });
      return null;
    }
  }

  private pin(sessionId: number): Promise<SessionDto | null> {
    return openPinTime(this.dialog, {
      sessionId,
      viewerTimezone: this.viewerZone(),
      ...(this.paused() ? { pastOnly: true } : {}),
    });
  }

  private openDialog(
    s: SessionDto,
    action: Exclude<
      SessionAction,
      'alternatives' | 'pin' | 'cancelGame' | 'notHeld' | 'edit' | 'confirmAuto'
    >,
  ) {
    const when = this.when(s);
    switch (action) {
      case 'reschedule':
        return this.dialog.open<RescheduleDialog, RescheduleDialogData, SessionDto>(
          RescheduleDialog,
          {
            ...DIALOG_OPTIONS,
            data: {
              session: s,
              timezone: this.timezone(),
              viewerTimezone: this.viewerZone(),
              beforeRequest: () => this.mutated.emit(),
            },
          },
        );
      case 'cancel':
        return this.dialog.open<CancelSessionDialog, CancelSessionDialogData, SessionDto>(
          CancelSessionDialog,
          { ...DIALOG_OPTIONS, data: { sessionId: s.id, when } },
        );
      case 'extend':
        return this.dialog.open<ExtendSessionDialog, ExtendSessionDialogData, SessionDto>(
          ExtendSessionDialog,
          {
            ...DIALOG_OPTIONS,
            data: { session: s, when, viewerTimezone: this.viewerZone() },
          },
        );
      case 'finish':
        return this.dialog.open<FinishSessionDialog, FinishSessionDialogData, FinishSessionResult>(
          FinishSessionDialog,
          {
            ...DIALOG_OPTIONS,
            data: {
              sessionId: s.id,
              gameId: this.gameId(),
              when,
            },
          },
        );
    }
  }

  private focus(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }

  /** «Показати раніші»: наступна сторінка; фокус — на першу з доданих. */
  protected async showEarlier(): Promise<void> {
    if (this.earlierBusy()) return;
    this.earlierBusy.set(true);
    this.earlierFailed.set(false);
    const gameId = this.gameId();
    const shown = new Set((this.sessions() ?? []).map((s) => s.id));
    try {
      for (;;) {
        await this.current;
        if (gameId !== this.gameId()) return;
        if (!this.moreEarlier()) break;
        const seq = this.loadSeq;
        const { items, floor, cursor } = this.earlier();
        const page = await firstValueFrom(this.api.earlier(gameId, cursor, EARLIER_SESSIONS_PAGE));
        // Поки чекали, список почали перечитувати — продовжимо вже від його стану.
        if (seq !== this.loadSeq) continue;
        this.earlier.set({
          items: [...items.filter((x) => !page.items.some((y) => y.id === x.id)), ...page.items],
          floor: page.items.at(-1) ?? floor,
          cursor: page.nextCursor,
        });
        // Раніших уже немає (змінились із часу списку) — кнопка зникає.
        if (!page.items.length) this.listed.update((l) => l && { ...l, hasEarlier: false });
        if (!this.isGm()) this.seen.track(page.items);
        break;
      }
    } catch (err) {
      if (toApiError(err).code !== 'UNAUTHENTICATED') this.earlierFailed.set(true);
      return;
    } finally {
      this.earlierBusy.set(false);
    }
    const added = this.past().find((s) => !shown.has(s.id));
    this.focus(added ? `[data-session-id="${added.id}"]` : '#sessions-title');
  }

  /**
   * `keep` — сесія, рядок якої має лишитись видимим, навіть якщо вона тепер серед раніших.
   * Уже завантажені раніші перечитуються до тієї самої глибини.
   */
  private load(gameId: number, silent = false, keep: SessionPos | null = null): Promise<boolean> {
    this.current = this.runLoad(gameId, silent, keep, ++this.loadSeq);
    return this.current;
  }

  private async runLoad(
    gameId: number,
    silent: boolean,
    keep: SessionPos | null,
    seq: number,
  ): Promise<boolean> {
    if (!silent) this.loadFailed.set(false);
    try {
      const listed = await firstValueFrom(this.api.listPage(gameId));
      const loaded = this.earlier();
      const missing = keep && !listed.items.some((s) => s.id === keep.id) ? keep : null;
      // `items` можуть сягати глибше за `floor`: рядок, доданий `keepRow`.
      const target = [...loaded.items, missing].filter((p) => p !== null).sort(comparePos)[0];
      let earlier = NO_EARLIER;
      let earlierError: unknown = null;
      if (listed.hasEarlier && target) {
        try {
          earlier = await this.refetchEarlier(gameId, loaded, target);
        } catch (err) {
          // Список свіжий; раніші лишаються, якими були.
          earlier = loaded;
          earlierError = err;
        }
      }
      if (seq !== this.loadSeq) return this.current;
      this.now.set(Date.now());
      this.listed.set(listed);
      this.earlier.set(earlier);
      if (earlierError === null) this.earlierFailed.set(false);
      if (!this.isGm()) this.seen.track([...listed.items, ...earlier.items]);
      if (earlierError !== null) throw earlierError;
      return true;
    } catch (err) {
      if (seq !== this.loadSeq) return this.current;
      const { code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return false;
      if (silent && this.listed()) this.message.set({ kind: 'error', key: `errors.${code}` });
      else this.loadFailed.set(true);
      return false;
    }
  }

  /**
   * Раніші сесії наново, рівно до позиції `target`: зайве з останньої сторінки відкидається (його
   * не показували), а «Показати раніші» продовжить від останньої показаної.
   */
  private async refetchEarlier(
    gameId: number,
    loaded: EarlierSessions,
    target: SessionPos,
  ): Promise<EarlierSessions> {
    const deeper = !loaded.floor || comparePos(target, loaded.floor) < 0;
    const limit = deeper
      ? EARLIER_SESSIONS_PAGE_MAX
      : Math.min(EARLIER_SESSIONS_PAGE_MAX, Math.max(EARLIER_SESSIONS_PAGE, loaded.items.length));
    const items: SessionDto[] = [];
    let cursor: string | null = null;
    do {
      const page: EarlierSessionsDto = await firstValueFrom(
        this.api.earlier(gameId, cursor, limit),
      );
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor !== null && comparePos(items.at(-1)!, target) > 0);
    const shown = items.filter((s) => comparePos(s, target) >= 0);
    const floor = shown.at(-1) ?? null;
    if (floor && shown.length < items.length) cursor = earlierSessionsCursor(floor);
    return { items: shown, floor, cursor: floor && cursor };
  }

  /**
   * Список після дії не перечитався (повністю чи лише раніші): рядок показуємо з відповіді самої
   * дії — щойно завершена стара сесія не зникає.
   */
  private keepRow(dto: SessionDto): void {
    if (dto.gameId !== this.gameId() || !this.listed()) return;
    if (this.sessions()?.some((x) => x.id === dto.id)) this.patch(dto.id, dto);
    else this.earlier.update((e) => ({ ...e, items: [...e.items, dto] }));
  }
}
