import { DOCUMENT } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslatePipe } from '@ngx-translate/core';
import type { AdminPartnerFeedDto, AdminPartnerGameDto } from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { AdminDatePipe } from '../../admin-date.pipe';

const HTTPS = /^https:\/\/\S+$/;

/**
 * «Обмін іграми» партнера в адмінці (План 93): адреса їхньої стрічки, що ввімкнено, наша стрічка з
 * ключем, оновлення зараз, ігри партнера з позначками й «Приховати», лічильники за 30 днів.
 */
@Component({
  selector: 'nri-admin-partner-feed',
  imports: [
    AdminDatePipe,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    ReactiveFormsModule,
    TranslatePipe,
  ],
  templateUrl: './partner-feed.html',
  styleUrl: './partner-feed.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminPartnerFeed {
  private readonly http = inject(HttpClient);
  private readonly origin = inject(DOCUMENT).location.origin;
  readonly partnerId = input.required<number>();
  protected readonly feed = signal<AdminPartnerFeedDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly copied = signal(false);
  protected readonly form = new FormGroup({
    importUrl: new FormControl('', { nonNullable: true }),
    importEnabled: new FormControl(false, { nonNullable: true }),
    exportEnabled: new FormControl(false, { nonNullable: true }),
  });
  protected readonly exportUrl = computed(() => {
    const key = this.feed()?.exportKey;
    return key ? `${this.origin}/api/exchange/${key}/games.json` : null;
  });

  constructor() {
    effect(() => {
      const id = this.partnerId();
      void this.run(() => this.http.get<AdminPartnerFeedDto>(this.url(id)));
    });
  }

  private url(id = this.partnerId()): string {
    return `/api/admin/partners/${id}/feed`;
  }

  private async run(req: () => Observable<AdminPartnerFeedDto>): Promise<void> {
    this.busy.set(true);
    this.failed.set(false);
    try {
      const f = await firstValueFrom(req());
      this.feed.set(f);
      this.form.setValue({
        importUrl: f.importUrl ?? '',
        importEnabled: f.importEnabled,
        exportEnabled: f.exportEnabled,
      });
    } catch {
      this.failed.set(true);
    } finally {
      this.busy.set(false);
    }
  }

  protected urlInvalid(): boolean {
    const v = this.form.controls.importUrl.value.trim();
    return v !== '' && !HTTPS.test(v);
  }

  protected save(): void {
    if (this.urlInvalid()) return;
    const v = this.form.getRawValue();
    const importUrl = v.importUrl.trim() || null;
    void this.run(() =>
      this.http.put<AdminPartnerFeedDto>(this.url(), {
        importUrl,
        importEnabled: v.importEnabled && importUrl !== null,
        exportEnabled: v.exportEnabled,
      }),
    );
  }

  protected rotate(): void {
    void this.run(() => this.http.post<AdminPartnerFeedDto>(`${this.url()}/key`, {}));
  }

  protected pull(): void {
    void this.run(() => this.http.post<AdminPartnerFeedDto>(`${this.url()}/pull`, {}));
  }

  protected async copy(): Promise<void> {
    const url = this.exportUrl();
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2000);
    } catch {
      // без доступу до буфера — посилання видно й так
    }
  }

  protected async toggle(g: AdminPartnerGameDto): Promise<void> {
    this.busy.set(true);
    try {
      await firstValueFrom(
        this.http.put(`/api/admin/partner-games/${g.id}/hidden`, { hidden: !g.hidden }),
      );
      this.feed.update(
        (f) =>
          f && {
            ...f,
            games: f.games.map((x) => (x.id === g.id ? { ...x, hidden: !g.hidden } : x)),
          },
      );
    } catch {
      this.failed.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
