import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import type { AdminSponsorDto, SponsorMoveDirection } from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AdminApi } from '../../../core/moderation/admin.api';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';
import { SponsorLogo } from '../../sponsors/sponsor-logo/sponsor-logo';
import { SponsorDialog, type SponsorDialogData } from './sponsor-dialog/sponsor-dialog';

const DIALOG = {
  autoFocus: 'first-tabbable',
  restoreFocus: true,
  width: '600px',
  maxWidth: 'calc(100vw - 32px)',
} as const;

type Done = 'created' | 'updated' | 'published' | 'unpublished' | 'moved' | 'deleted';

/** Повідомлення вкладки: ключ i18n. */
interface Message {
  kind: 'error' | 'info';
  key: string;
}

/**
 * Вкладка «Спонсори» (адмін і власник): усі спонсори, зокрема чернетки, у порядку показу на
 * публічній сторінці `/sponsors/list`. Додати, змінити, опублікувати чи сховати, перемістити
 * вгору/вниз, видалити (з підтвердженням). Кожна дія — у журналі адмінки.
 */
@Component({
  selector: 'nri-admin-sponsors',
  imports: [MatButtonModule, MatIconModule, TranslatePipe, SponsorLogo],
  templateUrl: './sponsors.html',
  styleUrls: ['../admin-list.less', './sponsors.less'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminSponsors {
  private readonly api = inject(AdminApi);
  private readonly dialog = inject(MatDialog);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly sponsors = signal<AdminSponsorDto[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busyId = signal<number | null>(null);
  protected readonly message = signal<Message | null>(null);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const { items } = await firstValueFrom(this.api.sponsors());
      this.sponsors.set(items);
    } catch (err) {
      if (toApiError(err).code !== 'UNAUTHENTICATED') this.loadFailed.set(true);
    }
  }

  protected async create(): Promise<void> {
    const saved = await this.openDialog({});
    if (!saved) return;
    this.sponsors.update((items) => sorted([...(items ?? []), saved]));
    this.done('created');
  }

  protected async edit(sponsor: AdminSponsorDto): Promise<void> {
    const saved = await this.openDialog({ sponsor });
    if (!saved) return;
    this.replace(saved);
    this.done('updated');
  }

  protected togglePublished(sponsor: AdminSponsorDto): Promise<void> {
    const publish = sponsor.status !== 'published';
    return this.run(
      sponsor,
      publish ? this.api.publishSponsor(sponsor.id) : this.api.unpublishSponsor(sponsor.id),
      (saved) => {
        this.replace(saved);
        this.done(publish ? 'published' : 'unpublished');
      },
    );
  }

  protected move(sponsor: AdminSponsorDto, direction: SponsorMoveDirection): Promise<void> {
    return this.run(sponsor, this.api.moveSponsor(sponsor.id, direction), ({ items }) => {
      this.sponsors.set(items);
      this.done('moved');
    });
  }

  /** Видалення — лише після підтвердження (залита кнопка кольору небезпеки). */
  protected async remove(sponsor: AdminSponsorDto): Promise<void> {
    if (this.busyId() !== null) return;
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data: {
        title: 'admin.sponsors.deleteTitle',
        text: 'admin.sponsors.deleteText',
        params: { name: sponsor.name },
        confirm: 'admin.sponsors.delete',
        danger: true,
      },
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return;
    const before = this.sponsors() ?? [];
    const index = before.findIndex((s) => s.id === sponsor.id);
    const neighbour = before[index + 1] ?? before[index - 1];
    await this.run(sponsor, this.api.deleteSponsor(sponsor.id), () => {
      this.sponsors.update((items) => (items ?? []).filter((s) => s.id !== sponsor.id));
      this.done('deleted');
      this.focusAfterDelete(neighbour?.id);
    });
  }

  /** Після видалення фокус не губиться: «Змінити» сусіднього рядка, інакше «Додати спонсора». */
  private focusAfterDelete(neighbourId: number | undefined): void {
    afterNextRender(
      () => {
        const host: HTMLElement = this.host.nativeElement;
        const target = neighbourId
          ? host.querySelector<HTMLElement>(`[data-sponsor="${neighbourId}"] .edit`)
          : host.querySelector<HTMLElement>('.add-sponsor');
        target?.focus();
      },
      { injector: this.injector },
    );
  }

  /** Дія над рядком: одна за раз; 404 — спонсора вже видалено, список перечитується. */
  private async run<T>(
    sponsor: AdminSponsorDto,
    request: Observable<T>,
    apply: (result: T) => void,
  ): Promise<void> {
    if (this.busyId() !== null) return;
    this.busyId.set(sponsor.id);
    this.message.set(null);
    try {
      apply(await firstValueFrom(request));
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      this.message.set({ kind: 'error', key: `errors.${code}` });
      if (code === 'NOT_FOUND') void this.load();
    } finally {
      this.busyId.set(null);
    }
  }

  private openDialog(data: SponsorDialogData): Promise<AdminSponsorDto | undefined> {
    return firstValueFrom(
      this.dialog
        .open<SponsorDialog, SponsorDialogData, AdminSponsorDto>(SponsorDialog, {
          ...DIALOG,
          data,
        })
        .afterClosed(),
    );
  }

  private replace(saved: AdminSponsorDto): void {
    this.sponsors.update((items) =>
      sorted((items ?? []).map((s) => (s.id === saved.id ? saved : s))),
    );
  }

  private done(kind: Done): void {
    this.message.set({ kind: 'info', key: `admin.sponsors.done.${kind}` });
  }
}

/** Порядок як на сервері: `sort`, потім `id`. */
function sorted(items: AdminSponsorDto[]): AdminSponsorDto[] {
  return [...items].sort((a, b) => a.sort - b.sort || a.id - b.id);
}
