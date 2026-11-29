import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSlideToggleModule, type MatSlideToggleChange } from '@angular/material/slide-toggle';
import { TranslatePipe } from '@ngx-translate/core';
import {
  SAVED_SEARCH_NAME_MAX,
  type SavedSearchDto,
  type SavedSearchesDto,
  type SearchFiltersInput,
} from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { SavedSearchesApi } from '../../../core/saved-searches/saved-searches.api';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';

export interface SavedSearchesDialogData {
  /** `save` — фокус на назві нового фільтра, `list` — на списку. */
  focus: 'save' | 'list';
  /** Тіло поточного пошуку; `null` — ще визначається. */
  current: SearchFiltersInput | null;
  /** Діапазон дат на сторінці хибний: у пошук він не потрапляє, тож і зберігати нічого. */
  invalidDates: boolean;
}

interface Message {
  kind: 'error' | 'info';
  key: string;
  params?: Record<string, unknown>;
}

/**
 * «Збережені фільтри»: зберегти поточний пошук, застосувати, перейменувати, видалити, зведення
 * нових ігор раз на день. Закривається з тілом пошуку, який треба застосувати.
 */
@Component({
  selector: 'nri-saved-searches-dialog',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSlideToggleModule,
    TranslatePipe,
  ],
  templateUrl: './saved-searches-dialog.html',
  styleUrl: './saved-searches-dialog.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SavedSearchesDialog {
  protected readonly data = inject<SavedSearchesDialogData>(MAT_DIALOG_DATA);
  private readonly ref =
    inject<MatDialogRef<SavedSearchesDialog, SearchFiltersInput>>(MatDialogRef);
  private readonly api = inject(SavedSearchesApi);
  private readonly dialog = inject(MatDialog);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly nameMax = SAVED_SEARCH_NAME_MAX;
  protected readonly state = signal<SavedSearchesDto | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<Message | null>(null);
  protected readonly full = computed(() => {
    const s = this.state();
    return s !== null && s.items.length >= s.max;
  });
  /** Категорію вимкнено на сайті: увімкнення зведення ввімкне її. */
  protected readonly discoveryOff = computed(() => this.state()?.discovery.site === false);
  /** Зведення ввімкнено, але категорія вимкнена — воно не приходить. */
  protected readonly digestMuted = computed(
    () => this.discoveryOff() && (this.state()?.items.some((s) => s.notify) ?? false),
  );
  protected readonly digestSiteOnly = computed(() => {
    const s = this.state();
    return !!s?.discovery.site && !s.discovery.telegram && s.items.some((i) => i.notify);
  });

  protected readonly name = new FormControl('', { nonNullable: true });
  protected readonly nameRequired = signal(false);
  protected readonly notify = signal(false);
  /** Поточний пошук обмежено датами: зберігаються саме вони, а не «найближчий тиждень». */
  protected readonly fixedDates =
    this.data.current?.dateFrom !== undefined || this.data.current?.dateTo !== undefined;
  protected readonly customCalendar = this.data.current?.calendar?.mode === 'custom';

  /** Фільтр, який перейменовують. */
  protected readonly renaming = signal<number | null>(null);
  protected readonly newName = new FormControl('', { nonNullable: true });
  protected readonly newNameRequired = signal(false);

  constructor() {
    void this.load().then(() => {
      if (this.data.focus === 'save' && !this.full()) this.focus('.name input');
      else this.focus('.list-title');
    });
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      this.state.set(await firstValueFrom(this.api.list()));
    } catch (err) {
      if (toApiError(err).code !== 'UNAUTHENTICATED') this.loadFailed.set(true);
    }
  }

  /** Кінцева дата фільтра вже минула: нових ігор він не знайде. */
  protected past(s: SavedSearchDto): boolean {
    const to = s.filters?.dateTo;
    return to !== undefined && Date.parse(to) <= Date.now();
  }

  protected async save(): Promise<void> {
    const current = this.data.current;
    if (!current || this.data.invalidDates || this.busy()) return;
    const name = this.name.value.trim();
    this.nameRequired.set(name === '');
    if (!name) {
      this.focus('.name input');
      return;
    }
    const notify = this.notify();
    const turnsOn = notify && this.discoveryOff();
    const ok = await this.run(this.api.create({ name, filters: current, notify }), {
      kind: 'info',
      key: turnsOn ? 'search.saved.done.savedDiscovery' : 'search.saved.done.saved',
      params: { name },
    });
    if (!ok) return;
    this.name.reset('');
    this.notify.set(false);
    this.focus('.list-title');
  }

  protected apply(s: SavedSearchDto): void {
    if (s.filters && !this.busy()) this.ref.close(s.filters);
  }

  protected async toggleNotify(s: SavedSearchDto, event: MatSlideToggleChange): Promise<void> {
    const notify = event.checked;
    const on = this.discoveryOff() ? 'notifyOnDiscovery' : 'notifyOn';
    const ok = await this.run(this.api.update(s.id, { notify }), {
      kind: 'info',
      key: `search.saved.done.${notify ? on : 'notifyOff'}`,
      params: { name: s.name },
    });
    // Збережене не змінилось — перемикач показує справжній стан.
    if (!ok) event.source.checked = s.notify;
  }

  protected startRename(s: SavedSearchDto): void {
    this.newName.setValue(s.name);
    this.newNameRequired.set(false);
    this.renaming.set(s.id);
    this.focus('.rename input');
  }

  protected cancelRename(s: SavedSearchDto): void {
    this.renaming.set(null);
    this.focus(`[data-saved="${s.id}"] .rename-start`);
  }

  /** Esc у полі перейменування скасовує лише перейменування, а не закриває діалог. */
  protected onRenameEscape(event: Event, s: SavedSearchDto): void {
    event.stopPropagation();
    event.preventDefault();
    this.cancelRename(s);
  }

  protected async rename(s: SavedSearchDto): Promise<void> {
    const name = this.newName.value.trim();
    this.newNameRequired.set(name === '');
    if (!name || this.busy()) return;
    if (name !== s.name) {
      const done: Message = { kind: 'info', key: 'search.saved.done.renamed' };
      if (!(await this.run(this.api.update(s.id, { name }), done))) return;
    }
    this.cancelRename(s);
  }

  protected async remove(s: SavedSearchDto): Promise<void> {
    if (this.busy()) return;
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data: {
        title: 'search.saved.remove.title',
        text: 'search.saved.remove.text',
        confirm: 'search.saved.remove.confirm',
        params: { name: s.name },
        danger: true,
      },
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return;
    const done: Message = { kind: 'info', key: 'search.saved.done.removed' };
    if (await this.run(this.api.remove(s.id), done)) this.focus('.list-title');
  }

  private async run(request: Observable<SavedSearchesDto>, done: Message): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    this.message.set(null);
    try {
      this.state.set(await firstValueFrom(request));
      this.message.set(done);
      return true;
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return false;
      this.message.set({ kind: 'error', key: `errors.${code}` });
      // Список змінено деінде (інша вкладка): показуємо справжній.
      if (code === 'SAVED_SEARCH_LIMIT' || code === 'NOT_FOUND') await this.load();
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  private focus(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
}
