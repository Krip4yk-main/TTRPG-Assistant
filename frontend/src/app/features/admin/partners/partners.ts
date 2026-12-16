import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  type AdminPartnerDto,
  type AdminPartnerItemDto,
  type AdminPartnershipDto,
  localDate,
} from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AdminApi } from '../../../core/moderation/admin.api';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';
import { SponsorLogo } from '../../sponsors/sponsor-logo/sponsor-logo';
import { AdminPartnerFeed } from './partner-feed/partner-feed';
import { AdminPosterPost } from './poster-post/poster-post';
import { ItemDialog, type ItemDialogData } from './item-dialog/item-dialog';
import { PartnerDialog, type PartnerDialogData } from './partner-dialog/partner-dialog';
import {
  PartnershipDialog,
  type PartnershipDialogData,
} from './partnership-dialog/partnership-dialog';

const DIALOG = {
  autoFocus: 'first-tabbable',
  restoreFocus: true,
  width: '640px',
  maxWidth: 'calc(100vw - 32px)',
} as const;

type Done =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'shipCreated'
  | 'shipUpdated'
  | 'shipDeleted'
  | 'itemCreated'
  | 'itemUpdated'
  | 'itemDeleted';

interface Message {
  kind: 'error' | 'info';
  key: string;
}

/** `YYYY-MM-DD` → `ДД.ММ.РРРР`. */
export const shortDate = (iso: string): string => iso.split('-').reverse().join('.');

/**
 * Вкладка «Партнери» (адмін і власник, План 82): партнери за назвою, у кожного — співпраця з
 * типом, станом, строком і позначкою «показується зараз». Додати, змінити, видалити (з
 * підтвердженням); кожна дія — у журналі адмінки.
 */
@Component({
  selector: 'nri-admin-partners',
  imports: [
    MatButtonModule,
    MatIconModule,
    RouterLink,
    TranslatePipe,
    SponsorLogo,
    AdminPosterPost,
    AdminPartnerFeed,
  ],
  templateUrl: './partners.html',
  styleUrls: ['../admin-list.less', './partners.less'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminPartners {
  private readonly api = inject(AdminApi);
  private readonly dialog = inject(MatDialog);
  private readonly translate = inject(TranslateService);

  protected readonly partners = signal<AdminPartnerDto[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<Message | null>(null);
  protected readonly date = shortDate;

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const { items } = await firstValueFrom(this.api.partners());
      this.partners.set(items);
    } catch (err) {
      if (toApiError(err).code !== 'UNAUTHENTICATED') this.loadFailed.set(true);
    }
  }

  protected async create(): Promise<void> {
    const saved = await this.openPartner({});
    if (saved) this.upsert(saved, 'created');
  }

  protected async edit(partner: AdminPartnerDto): Promise<void> {
    const saved = await this.openPartner({ partner });
    if (saved) this.upsert(saved, 'updated');
  }

  protected async remove(partner: AdminPartnerDto): Promise<void> {
    const ok = await this.confirm({
      title: 'admin.partners.deleteTitle',
      text: 'admin.partners.deleteText',
      params: { name: partner.name },
      confirm: 'admin.partners.delete',
      danger: true,
    });
    if (!ok) return;
    await this.run(this.api.deletePartner(partner.id), () => {
      this.partners.update((items) => (items ?? []).filter((p) => p.id !== partner.id));
      this.done('deleted');
    });
  }

  protected async addShip(partner: AdminPartnerDto): Promise<void> {
    const saved = await this.openShip({ partner, today: today() });
    if (saved) this.upsert(saved, 'shipCreated');
  }

  protected async editShip(partner: AdminPartnerDto, ship: AdminPartnershipDto): Promise<void> {
    const saved = await this.openShip({ partner, partnership: ship, today: today() });
    if (saved) this.upsert(saved, 'shipUpdated');
  }

  protected async removeShip(partner: AdminPartnerDto, ship: AdminPartnershipDto): Promise<void> {
    const ok = await this.confirm({
      title: 'admin.partners.ships.deleteTitle',
      text: 'admin.partners.ships.deleteText',
      params: {
        name: partner.name,
        type: this.translate.instant(`admin.partners.ships.types.${ship.type}`) as string,
      },
      confirm: 'admin.partners.ships.delete',
      danger: true,
    });
    if (!ok) return;
    await this.run(this.api.deletePartnership(ship.id), (saved) =>
      this.upsert(saved, 'shipDeleted'),
    );
  }

  protected async addItem(partner: AdminPartnerDto): Promise<void> {
    const saved = await this.openItem({ partner });
    if (saved) this.upsert(saved, 'itemCreated');
  }

  protected async editItem(partner: AdminPartnerDto, item: AdminPartnerItemDto): Promise<void> {
    const saved = await this.openItem({ partner, item });
    if (saved) this.upsert(saved, 'itemUpdated');
  }

  protected async removeItem(partner: AdminPartnerDto, item: AdminPartnerItemDto): Promise<void> {
    const ok = await this.confirm({
      title: 'admin.partners.items.deleteTitle',
      text: 'admin.partners.items.deleteText',
      params: { name: item.name, partner: partner.name },
      confirm: 'admin.partners.items.delete',
      danger: true,
    });
    if (!ok) return;
    await this.run(this.api.deletePartnerItem(item.id), (saved) =>
      this.upsert(saved, 'itemDeleted'),
    );
  }

  /** Товари показуються на сайті лише за живої співпраці «Що потрібно для гри». */
  /** Є співпраця «Обмін іграми» (будь-якого стану): показати розділ стрічок (План 93). */
  protected hasExchange(partner: AdminPartnerDto): boolean {
    return partner.partnerships.some((s) => s.type === 'game_exchange');
  }

  protected hasLiveShopKit(partner: AdminPartnerDto): boolean {
    return partner.partnerships.some((s) => s.type === 'shop_kit' && s.live);
  }

  private openItem(data: ItemDialogData): Promise<AdminPartnerDto | undefined> {
    return firstValueFrom(
      this.dialog
        .open<ItemDialog, ItemDialogData, AdminPartnerDto>(ItemDialog, { ...DIALOG, data })
        .afterClosed(),
    );
  }

  private confirm(data: ConfirmDialogData): Promise<boolean | undefined> {
    if (this.busy()) return Promise.resolve(false);
    return firstValueFrom(
      this.dialog
        .open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
          data,
          autoFocus: 'first-tabbable',
          restoreFocus: true,
        })
        .afterClosed(),
    );
  }

  /** Одна дія за раз; 404 — запис уже видалено, список перечитується. */
  private async run<T>(request: Observable<T>, apply: (result: T) => void): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      apply(await firstValueFrom(request));
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      this.message.set({ kind: 'error', key: `errors.${code}` });
      if (code === 'NOT_FOUND') void this.load();
    } finally {
      this.busy.set(false);
    }
  }

  private openPartner(data: PartnerDialogData): Promise<AdminPartnerDto | undefined> {
    return firstValueFrom(
      this.dialog
        .open<PartnerDialog, PartnerDialogData, AdminPartnerDto>(PartnerDialog, { ...DIALOG, data })
        .afterClosed(),
    );
  }

  private openShip(data: PartnershipDialogData): Promise<AdminPartnerDto | undefined> {
    return firstValueFrom(
      this.dialog
        .open<PartnershipDialog, PartnershipDialogData, AdminPartnerDto>(PartnershipDialog, {
          ...DIALOG,
          data,
        })
        .afterClosed(),
    );
  }

  /** Замінює чи додає партнера (порядок як на сервері: назва, потім id). */
  private upsert(saved: AdminPartnerDto, kind: Done): void {
    this.partners.update((items) => {
      const rest = (items ?? []).filter((p) => p.id !== saved.id);
      return [...rest, saved].sort((a, b) => a.name.localeCompare(b.name, 'uk') || a.id - b.id);
    });
    this.done(kind);
  }

  private done(kind: Done): void {
    this.message.set({ kind: 'info', key: `admin.partners.done.${kind}` });
  }
}

/** Сьогодні за Києвом — строки співпраці рахуються в цьому поясі. */
function today(): string {
  return localDate(new Date(), 'Europe/Kyiv');
}
