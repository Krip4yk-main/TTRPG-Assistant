import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  TIME_POLL_NAME_MAX,
  bestTimePollCells,
  timePollHours,
  type TimePollDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../core/api/api-error';
import { AuthStore } from '../../core/auth/auth.store';
import { returnToParams } from '../../core/auth/return-to';
import {
  TimePollsApi,
  addDays,
  dayLabel,
  readTimePollKeys,
  writeTimePollKeys,
  type TimePollKeys,
} from './time-poll-store';

/** Скільки днів сітки видно одночасно. */
const PAGE_DAYS = 7;

interface Cell {
  index: number;
  count: number;
  mine: boolean;
  label: string;
}

/**
 * `/time/:token`: сітка днів × годин. Своє «можу» — натисканням (мишею можна протягнути); колір
 * показує, скільки людей можуть. Свою відповідь можна змінити з цього ж браузера.
 */
@Component({
  selector: 'nri-time-poll-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    TranslatePipe,
  ],
  templateUrl: './time-poll-page.html',
  styleUrl: './time-poll.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:pointerup)': 'dragEnd()' },
})
export class TimePollPage {
  private readonly api = inject(TimePollsApi);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);
  protected readonly signedIn = inject(AuthStore).isAuthenticated;

  readonly token = input.required<string>();
  /** `?created=1` — щойно створено: показати, що робити з посиланням. */
  readonly created = input<string>();
  /**
   * Підказку «Готово! … запам'ятав вас як автора» бачить лише автор (ключ у цьому браузері), а
   * `?created=1` одразу прибирається з адреси: посилання з адресного рядка, надіслане групі, інакше
   * показувало б ту саму підказку кожному, хто його відкрив.
   */
  protected readonly justCreated = signal(false);

  protected readonly poll = signal<TimePollDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly keys = signal<TimePollKeys>({});
  /** Мої клітинки (ще не збережені). */
  protected readonly mine = signal<ReadonlySet<number>>(new Set());
  protected readonly name = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.maxLength(TIME_POLL_NAME_MAX)],
  });
  protected readonly nameMax = TIME_POLL_NAME_MAX;
  protected readonly busy = signal(false);
  protected readonly notice = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly copied = signal(false);
  private drag: { add: boolean } | null = null;
  /** Тип останнього pointerdown на клітинці — щоб відрізнити мишу від дотику в click. */
  private lastDownType = '';

  protected readonly link = computed(() => `${location.origin}/time/${this.token()}`);
  protected readonly telegramShare = computed(
    () =>
      `https://t.me/share/url?url=${encodeURIComponent(this.link())}&text=${encodeURIComponent(
        this.poll()?.title ?? '',
      )}`,
  );
  protected readonly isAdmin = computed(() => !!this.keys().adminKey);
  protected readonly myAnswerId = computed(() => this.keys().answerId ?? null);
  protected readonly hours = computed(() => {
    const p = this.poll();
    return p ? Array.from({ length: timePollHours(p) }, (_, i) => p.fromHour + i) : [];
  });
  /** Тиждень сітки (по 7 днів); довші опитування гортаються стрілками. */
  protected readonly page = signal(0);
  protected readonly pages = computed(() => Math.ceil((this.poll()?.days ?? 0) / PAGE_DAYS));
  /** Номери днів поточного тижня сітки. */
  private readonly pageDays = computed(() => {
    const p = this.poll();
    if (!p) return [];
    const from = Math.min(this.page(), this.pages() - 1) * PAGE_DAYS;
    return Array.from({ length: Math.min(PAGE_DAYS, p.days - from) }, (_, i) => from + i);
  });
  protected readonly days = computed(() => {
    const p = this.poll();
    return p ? this.pageDays().map((d) => dayLabel(p.startDate, d)) : [];
  });
  /** «1 груд. – 7 груд.» для поточного тижня сітки. */
  protected readonly pageLabel = computed(() => {
    const d = this.days();
    return d.length ? `${d[0]} – ${d.at(-1)}` : '';
  });

  protected goPage(step: number): void {
    this.page.update((p) => Math.min(this.pages() - 1, Math.max(0, p + step)));
  }
  /** Інші відповіді (своя — у `mine`). */
  private readonly others = computed(() =>
    (this.poll()?.answers ?? []).filter((a) => a.id !== this.myAnswerId()),
  );
  protected readonly people = computed(() => this.others().length + (this.hasMine() ? 1 : 0));
  private readonly hasMine = computed(() => this.myAnswerId() !== null || this.mine().size > 0);
  /** Рядки сітки: година × дні. */
  protected readonly rows = computed(() => {
    const p = this.poll();
    if (!p) return [];
    const per = timePollHours(p);
    const counts = new Array<number>(p.days * per).fill(0);
    for (const a of this.others()) for (const c of a.cells) if (c < counts.length) counts[c]!++;
    const mine = this.mine();
    return this.hours().map((h, hi) => ({
      hour: h,
      cells: this.days().map((day, i): Cell => {
        const index = this.pageDays()[i]! * per + hi;
        const count = counts[index]! + (mine.has(index) ? 1 : 0);
        return { index, count, mine: mine.has(index), label: `${day}, ${this.hourLabel(h)}` };
      }),
    }));
  });
  protected readonly maxCount = computed(() => Math.max(1, this.people()));
  /** Гість: вхід із поверненням одразу до створення гри на найкращий час. */
  protected readonly loginToGame = computed(() => {
    const top = this.best()[0];
    return returnToParams(top ? `/games/new?start=${encodeURIComponent(top.start)}` : '/games/new');
  });
  protected readonly best = computed(() => {
    const p = this.poll();
    if (!p) return [];
    const mineAnswer = { id: -1, name: this.name.value.trim() || '…', cells: [...this.mine()] };
    return bestTimePollCells({ ...p, answers: [...this.others(), mineAnswer] }).map((b) => ({
      ...b,
      label: this.cellLabel(p, b.cell),
      start: this.cellStart(p, b.cell),
    }));
  });

  constructor() {
    effect(() => {
      const token = this.token();
      untracked(() => void this.load(token));
    });
    effect(() => {
      if (!this.created()) return;
      untracked(() => {
        this.justCreated.set(true);
        void this.router.navigate([], {
          queryParams: { created: null },
          queryParamsHandling: 'merge',
          replaceUrl: true,
        });
      });
    });
  }

  protected hourLabel(h: number): string {
    return `${String(h).padStart(2, '0')}:00`;
  }

  private cellLabel(p: TimePollDto, cell: number): string {
    const per = timePollHours(p);
    return `${dayLabel(p.startDate, Math.floor(cell / per))}, ${this.hourLabel(p.fromHour + (cell % per))}`;
  }

  /** `YYYY-MM-DDTHH:00` — для форми нової гри. */
  private cellStart(p: TimePollDto, cell: number): string {
    const per = timePollHours(p);
    const h = String(p.fromHour + (cell % per)).padStart(2, '0');
    return `${addDays(p.startDate, Math.floor(cell / per))}T${h}:00`;
  }

  private async load(token: string): Promise<void> {
    this.loadError.set(null);
    try {
      const p = await firstValueFrom(this.api.get(token));
      const keys = readTimePollKeys(token);
      const own = p.answers.find((a) => a.id === keys.answerId);
      if (keys.answerId !== undefined && !own) {
        writeTimePollKeys(token, { answerId: undefined, answerKey: undefined });
      }
      this.keys.set(readTimePollKeys(token));
      this.mine.set(new Set(own?.cells ?? []));
      if (own) this.name.setValue(own.name);
      this.poll.set(p);
    } catch (err) {
      this.loadError.set(`errors.${toApiError(err).code}`);
    }
  }

  protected level(count: number): number {
    if (count === 0) return 0;
    return count >= this.maxCount() ? 4 : Math.min(3, Math.ceil((count / this.maxCount()) * 3));
  }

  protected toggle(cell: Cell): void {
    this.set(cell.index, !cell.mine);
  }

  private set(index: number, on: boolean): void {
    const next = new Set(this.mine());
    if (on) next.add(index);
    else next.delete(index);
    this.mine.set(next);
    this.notice.set(null);
  }

  /** Миша: протягнути по клітинках. Дотик — лише натискання (щоб сітка гортання не ламала). */
  protected dragStart(e: PointerEvent, cell: Cell): void {
    this.lastDownType = e.pointerType;
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    e.preventDefault();
    this.drag = { add: !cell.mine };
    this.set(cell.index, this.drag.add);
  }

  /** Протягування: клітинка під вказівником (події входу на швидкому русі губляться). */
  protected dragMove(e: PointerEvent): void {
    if (!this.drag) return;
    const el = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>('[data-index]');
    const index = Number(el?.dataset['index']);
    if (el && Number.isInteger(index) && this.mine().has(index) !== this.drag.add) {
      this.set(index, this.drag.add);
    }
  }

  protected dragEnd(): void {
    this.drag = null;
  }

  protected click(e: MouseEvent, cell: Cell): void {
    // Мишу вже обробив `dragStart`; клавіатура (detail 0) і дотик — тут.
    // Тип беремо з pointerdown: Safari на iPhone позначає click від дотику як «mouse».
    if (e.detail > 0 && this.lastDownType === 'mouse') return;
    this.toggle(cell);
  }

  protected async save(): Promise<void> {
    if (this.busy()) return;
    this.error.set(null);
    const name = this.name.value.trim();
    if (!name) {
      this.name.markAsTouched();
      this.error.set('timePoll.nameRequired');
      return;
    }
    const token = this.token();
    const body = { name, cells: [...this.mine()] };
    const keys = this.keys();
    this.busy.set(true);
    try {
      if (keys.answerId !== undefined && keys.answerKey) {
        await firstValueFrom(
          this.api.update(token, keys.answerId, { ...body, key: keys.answerKey }),
        );
      } else {
        const r = await firstValueFrom(this.api.answer(token, body));
        writeTimePollKeys(token, { answerId: r.id, answerKey: r.key });
      }
      await this.load(token);
      this.notice.set('timePoll.saved');
    } catch (err) {
      this.error.set(`errors.${toApiError(err).code}`);
    } finally {
      this.busy.set(false);
    }
  }

  /** Свою відповідь — своїм ключем; чужу — ключем творця. */
  protected async removeAnswer(id: number): Promise<void> {
    const keys = this.keys();
    const key = id === keys.answerId ? keys.answerKey : keys.adminKey;
    if (!key || this.busy()) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.removeAnswer(this.token(), id, key));
      if (id === keys.answerId) {
        writeTimePollKeys(this.token(), { answerId: undefined, answerKey: undefined });
        this.name.setValue('');
      }
      await this.load(this.token());
    } catch (err) {
      this.error.set(`errors.${toApiError(err).code}`);
    } finally {
      this.busy.set(false);
    }
  }

  protected async removePoll(): Promise<void> {
    const key = this.keys().adminKey;
    if (
      !key ||
      this.busy() ||
      !confirm(this.translate.instant('timePoll.removePollConfirm') as string)
    )
      return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.remove(this.token(), key));
      writeTimePollKeys(this.token(), {
        adminKey: undefined,
        answerId: undefined,
        answerKey: undefined,
      });
      await this.router.navigateByUrl('/time');
    } catch (err) {
      this.error.set(`errors.${toApiError(err).code}`);
    } finally {
      this.busy.set(false);
    }
  }

  protected async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.link());
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2500);
    } catch {
      // Немає доступу до буфера: посилання видно в полі.
    }
  }

  protected canRemove(id: number): boolean {
    return this.isAdmin() || id === this.myAnswerId();
  }

  protected readonly answers = computed(() => this.poll()?.answers ?? []);
  protected readonly cellCount = (a: { cells: number[] }) => a.cells.length;
}
