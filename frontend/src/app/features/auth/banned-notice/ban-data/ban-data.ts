import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  type OnInit,
  computed,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { TranslatePipe } from '@ngx-translate/core';
import type { BanDataAction, BanDataDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../../core/api/api-error';
import { AppealsApi } from '../../../../core/appeals/appeals.api';
import { confirmDeleteAccount, confirmEraseAccount } from '../../../account/account-dialogs';

const DATE = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'long', timeStyle: 'short' });

/**
 * «Мої дані» на екрані блокування: строк, дата автоматичного стирання, видалення й стирання.
 * Дозвіл — у httpOnly-куці; запит один, без опитування (рахується в ліміт входу). Немає дозволу
 * (чи старий сервер) — блоку немає.
 */
@Component({
  selector: 'nri-ban-data',
  imports: [MatButtonModule, TranslatePipe],
  templateUrl: './ban-data.html',
  styleUrl: './ban-data.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BanData implements OnInit {
  private readonly api = inject(AppealsApi);
  private readonly dialog = inject(MatDialog);

  /** Дані стерто. */
  readonly erased = output<void>();

  protected readonly data = signal<BanDataDto | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  /** Ключ i18n помилки дії. */
  protected readonly failed = signal<string | null>(null);
  /** Підсумок замість блоку: видалено, дозвіл закінчився. */
  protected readonly result = signal<'deleted' | 'gone' | null>(null);

  /** Що відбудеться й коли: ключ i18n і дата. */
  protected readonly term = computed(() => {
    const d = this.data();
    if (!d) return null;
    const line = (key: string, at: string | null = null) => ({
      key: `banned.data.${key}`,
      params: { date: at ? DATE.format(new Date(at)) : '' },
    });
    if (!d.permanent) return d.endsAt ? line('endsAt', d.endsAt) : null;
    if (d.wipeAt) return line('wipeAt', d.wipeAt);
    return line(d.wipePaused ? 'wipePaused' : 'wipeUnset');
  });
  protected readonly canDelete = computed(() => !!this.data()?.actions.includes('delete'));
  protected readonly canErase = computed(() => !!this.data()?.actions.includes('erase'));

  private readonly resultEl = viewChild<ElementRef<HTMLElement>>('resultEl');

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.loadFailed.set(false);
    try {
      this.data.set(await firstValueFrom(this.api.data()));
    } catch (err) {
      const { status } = toApiError(err);
      this.loadFailed.set(status === 0 || status === 429 || status >= 500);
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove(action: BanDataAction): Promise<void> {
    if (this.busy()) return;
    const confirmed =
      action === 'erase'
        ? await confirmEraseAccount(this.dialog, {
            nickname: null,
            alreadyDeleted: true,
            staff: false,
            banned: true,
          })
        : await confirmDeleteAccount(this.dialog, { staff: false, banned: true });
    if (!confirmed || this.busy()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(this.api.removeData(action));
      if (action === 'erase') this.erased.emit();
      else this.finish('deleted');
    } catch (err) {
      const { status, code } = toApiError(err);
      if (status === 404) this.finish('gone');
      else if (code === 'RATE_LIMITED' || code === 'CSRF') this.failed.set(`errors.${code}`);
      else this.failed.set(`banned.data.${status === 403 ? 'forbidden' : 'failed'}`);
    } finally {
      this.busy.set(false);
    }
  }

  /** Спільний пристрій: прибрати дозвіл до кінця його строку. */
  protected async forget(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(this.api.forgetData());
      this.finish('gone');
    } catch {
      this.failed.set('banned.data.failed');
    } finally {
      this.busy.set(false);
    }
  }

  /** Кнопки зникли — фокус на підсумок. */
  private finish(result: 'deleted' | 'gone'): void {
    this.data.set(null);
    this.result.set(result);
    setTimeout(() => this.resultEl()?.nativeElement.focus());
  }
}
