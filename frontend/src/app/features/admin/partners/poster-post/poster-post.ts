import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { TranslatePipe } from '@ngx-translate/core';
import type { PosterPostDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../../core/api/api-error';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../../shared/confirm-dialog/confirm-dialog';

/**
 * Допис афіші в Telegram-каналі (План 88): текст на найближчі 7 днів готується сам, адміністрація
 * бачить його й натискає «Опублікувати» (раз на тиждень; не вдалося — можна знову).
 */
@Component({
  selector: 'nri-admin-poster-post',
  imports: [MatButtonModule, TranslatePipe],
  templateUrl: './poster-post.html',
  styleUrl: './poster-post.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminPosterPost {
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);

  protected readonly data = signal<PosterPostDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.data.set(await firstValueFrom(this.http.get<PosterPostDto>('/api/admin/poster-post')));
    } catch {
      this.error.set('admin.posterPost.loadError');
    }
  }

  /** «Пт, 18.12.2026, 10:15» — коли допис з'явився в каналі. */
  protected when(iso: string): string {
    return new Intl.DateTimeFormat('uk', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  }

  protected async publish(): Promise<void> {
    const d = this.data();
    if (!d || this.busy()) return;
    const ok = await firstValueFrom(
      this.dialog
        .open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
          data: {
            title: 'admin.posterPost.confirmTitle',
            text: 'admin.posterPost.confirmText',
            params: { n: d.count },
            confirm: 'admin.posterPost.publish',
          },
        })
        .afterClosed(),
    );
    if (!ok) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      this.data.set(
        await firstValueFrom(this.http.post<PosterPostDto>('/api/admin/poster-post', {})),
      );
    } catch (err) {
      const { code } = toApiError(err);
      this.error.set(code === 'VALIDATION' ? 'admin.posterPost.cannot' : `errors.${code}`);
      void this.load();
    } finally {
      this.busy.set(false);
    }
  }
}
