import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type {
  AdminPartnerItemDto,
  CabinetPartnerDto,
  PartnerCabinetDto,
  PartnershipType,
} from '@nri/shared';
import { defer, firstValueFrom, from, map, type Observable } from 'rxjs';
import { toApiError } from '../../core/api/api-error';
import { AuthStore } from '../../core/auth/auth.store';
import { CatalogStore } from '../../core/catalog/catalog.store';
import { ItemDialog, type ItemDialogData } from '../admin/partners/item-dialog/item-dialog';
import { SponsorLogo } from '../sponsors/sponsor-logo/sponsor-logo';

/** Розділи діючих співпраць: тип → адреса сторінки й ключ підпису. */
const SECTIONS: { type: PartnershipType; path: string; key: string }[] = [
  { type: 'club', path: '', key: 'partnerCabinet.sections.club' },
  { type: 'open_events', path: 'events', key: 'clubEvents.title' },
  { type: 'venue', path: 'venue', key: 'clubVenue.title' },
  { type: 'poster', path: 'poster', key: 'clubPoster.title' },
  { type: 'widget', path: 'widget', key: 'clubWidget.title' },
  { type: 'convention', path: 'conventions', key: 'conventions.title' },
];

type Profile = {
  description: string;
  city: string;
  logoUrl: string;
  websiteUrl: string;
  contacts: string;
};

/**
 * «Кабінет партнера» (`/partner-cabinet`, План 92): для власників і координаторів партнерів,
 * поруч із «Моїми клубами» (там — майстерська частина). Профіль картки, товари, команда,
 * розділи діючих співпраць.
 */
@Component({
  selector: 'nri-partner-cabinet',
  imports: [
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    RouterLink,
    SponsorLogo,
    TranslatePipe,
  ],
  templateUrl: './partner-cabinet.html',
  styleUrl: './partner-cabinet.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PartnerCabinet {
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly catalog = inject(CatalogStore);
  private readonly auth = inject(AuthStore);
  protected readonly me = this.auth.me;

  protected readonly items = signal<CabinetPartnerDto[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly messages = signal<Record<number, { kind: 'info' | 'error'; key: string }>>({});
  protected readonly profiles: Record<number, Profile> = {};
  protected readonly newMember: Record<number, { handle: string; canEditProfile: boolean }> = {};

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const { items } = await firstValueFrom(
        this.http.get<PartnerCabinetDto>('/api/partner-cabinet'),
      );
      for (const p of items) this.fill(p);
      this.items.set(items);
    } catch {
      this.loadFailed.set(true);
    }
  }

  private fill(p: CabinetPartnerDto, profile = true): void {
    if (profile || !this.profiles[p.id])
      this.profiles[p.id] = {
        description: p.description,
        city: p.city ?? '',
        logoUrl: p.logoUrl ?? '',
        websiteUrl: p.websiteUrl ?? '',
        contacts: p.contacts,
      };
    this.newMember[p.id] ??= { handle: '', canEditProfile: false };
  }

  protected sections(p: CabinetPartnerDto) {
    // Майстрів клубу призначає лише власник (План 84) — координатору цього розділу немає.
    return SECTIONS.filter(
      (s) => p.liveTypes.includes(s.type) && (s.type !== 'club' || p.role === 'owner'),
    ).map((s) => ({
      key: s.key,
      link: s.path ? ['/my-clubs', p.id, s.path] : ['/my-clubs'],
    }));
  }

  protected showItems(p: CabinetPartnerDto): boolean {
    return p.canEditProfile && (p.items.length > 0 || p.liveTypes.includes('shop_kit'));
  }

  /** Свіжий партнер; незбережений текст профілю лишається, крім збереження самого профілю. */
  private replace(dto: CabinetPartnerDto, profile = false): void {
    this.fill(dto, profile);
    this.items.update((list) => (list ?? []).map((p) => (p.id === dto.id ? dto : p)));
  }

  private say(id: number, kind: 'info' | 'error', key: string): void {
    this.messages.update((m) => ({ ...m, [id]: { kind, key } }));
  }

  private async run(id: number, request: Observable<CabinetPartnerDto>, done: string) {
    if (this.busy()) return;
    this.busy.set(true);
    this.messages.update((m) => ({ ...m, [id]: undefined as never }));
    try {
      this.replace(await firstValueFrom(request), done === 'profile');
      this.say(id, 'info', `partnerCabinet.done.${done}`);
    } catch (err) {
      const { code, details } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      const d = (details ?? {}) as { reason?: string; field?: string };
      const key =
        code === 'IMAGE_URL_INVALID'
          ? `partnerCabinet.errors.${d.field === 'logoUrl' ? 'logoUrl' : 'websiteUrl'}`
          : code === 'VALIDATION' && d.reason
            ? `partnerCabinet.errors.${d.reason}`
            : code === 'VALIDATION'
              ? 'partnerCabinet.errors.invalid'
              : `errors.${code}`;
      this.say(id, 'error', key);
    } finally {
      this.busy.set(false);
    }
  }

  protected saveProfile(p: CabinetPartnerDto): Promise<void> {
    const f = this.profiles[p.id]!;
    return this.run(
      p.id,
      this.http.put<CabinetPartnerDto>(`/api/partner-cabinet/${p.id}/profile`, {
        description: f.description.trim(),
        city: f.city.trim() || null,
        logoUrl: f.logoUrl.trim() || null,
        websiteUrl: f.websiteUrl.trim() || null,
        contacts: f.contacts.trim(),
      }),
      'profile',
    );
  }

  protected addMember(p: CabinetPartnerDto): Promise<void> {
    const m = this.newMember[p.id]!;
    return this.run(
      p.id,
      this.http.post<CabinetPartnerDto>(`/api/partner-cabinet/${p.id}/team`, {
        handle: m.handle.trim(),
        canEditProfile: m.canEditProfile,
      }),
      'memberAdded',
    ).then(() => {
      if (this.messages()[p.id]?.kind === 'info')
        this.newMember[p.id] = { handle: '', canEditProfile: false };
    });
  }

  protected setRights(
    p: CabinetPartnerDto,
    publicId: string,
    canEditProfile: boolean,
  ): Promise<void> {
    return this.run(
      p.id,
      this.http.patch<CabinetPartnerDto>(`/api/partner-cabinet/${p.id}/team/${publicId}`, {
        canEditProfile,
      }),
      'saved',
    );
  }

  protected removeMember(p: CabinetPartnerDto, publicId: string): Promise<void> {
    return this.run(
      p.id,
      this.http
        .delete<{ partner: CabinetPartnerDto }>(`/api/partner-cabinet/${p.id}/team/${publicId}`)
        .pipe(map((r) => r.partner)),
      'memberRemoved',
    );
  }

  /** Координатор виходить сам: партнер зникає з кабінету. */
  protected async leave(p: CabinetPartnerDto, publicId: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.http.delete(`/api/partner-cabinet/${p.id}/team/${publicId}`));
      this.items.update((list) => (list ?? []).filter((x) => x.id !== p.id));
      // Останній партнер — пункт меню має зникнути.
      void this.auth.load();
    } catch (err) {
      this.say(p.id, 'error', `errors.${toApiError(err).code}`);
    } finally {
      this.busy.set(false);
    }
  }

  protected async editItem(p: CabinetPartnerDto, item?: AdminPartnerItemDto): Promise<void> {
    const data: ItemDialogData = {
      partner: { id: p.id, name: p.name },
      ...(item ? { item } : {}),
      source: {
        systems: () =>
          defer(() => from(this.catalog.load())).pipe(
            map(() =>
              (this.catalog.catalog()?.systems ?? []).map((s) => ({ id: s.id, name: s.name })),
            ),
          ),
        create: (id, input) =>
          this.http.post<CabinetPartnerDto>(`/api/partner-cabinet/${id}/items`, input),
        update: (itemId, patch) =>
          this.http.patch<CabinetPartnerDto>(`/api/partner-cabinet/items/${itemId}`, patch),
      },
    };
    const result = await firstValueFrom(
      this.dialog
        .open<ItemDialog, ItemDialogData, CabinetPartnerDto>(ItemDialog, {
          data,
          autoFocus: 'first-tabbable',
          width: '640px',
          maxWidth: 'calc(100vw - 32px)',
        })
        .afterClosed(),
    );
    if (result) {
      this.replace(result);
      this.say(p.id, 'info', 'partnerCabinet.done.saved');
    }
  }

  protected deleteItem(p: CabinetPartnerDto, itemId: number): Promise<void> {
    return this.run(
      p.id,
      this.http.delete<CabinetPartnerDto>(`/api/partner-cabinet/items/${itemId}`),
      'itemDeleted',
    );
  }
}
