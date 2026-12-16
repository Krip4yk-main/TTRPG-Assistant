import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { OwnerWidgetDto, WidgetTheme } from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';

/**
 * Віджет розкладу для власника партнера (`/my-clubs/:id/widget`, План 89): вигляд (світлий чи
 * темний, колір посилань), рядок коду для свого сайту, заміна ключа, покази й живе прев'ю.
 */
@Component({
  selector: 'nri-club-widget',
  imports: [
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    RouterLink,
    TranslatePipe,
  ],
  templateUrl: './club-widget.html',
  styleUrl: './club-widget.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClubWidget {
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly document = inject(DOCUMENT);

  readonly id = input.required<string>();

  protected readonly data = signal<OwnerWidgetDto | null>(null);
  protected readonly notFound = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'info' | 'error'; key: string } | null>(null);
  protected form: { theme: WidgetTheme; accent: string } = { theme: 'light', accent: '#7a4b2a' };
  private readonly previewHost = viewChild<ElementRef<HTMLElement>>('preview');

  /** Рядок коду для сайту партнера. */
  protected readonly snippet = computed(() => {
    const w = this.data()?.widget;
    if (!w) return '';
    const origin = this.document.location.origin;
    return `<script async src="${origin}/widget.js" data-nri-widget="${w.key}"></script>`;
  });

  constructor() {
    effect(() => void this.load(this.id()));
    // Прев'ю — справжній скрипт віджета (не рахується як показ); перемальовується після змін.
    effect(() => {
      const w = this.data()?.widget;
      const host = this.previewHost()?.nativeElement;
      if (!host) return;
      host.replaceChildren();
      if (!w || !this.data()?.live) return;
      const s = this.document.createElement('script');
      s.async = true;
      s.src = `/widget.js?v=${encodeURIComponent(w.theme + w.accent + w.key)}`;
      s.setAttribute('data-nri-widget', w.key);
      s.setAttribute('data-nri-preview', String(Date.now()));
      host.appendChild(s);
    });
    inject(DestroyRef).onDestroy(() => this.previewHost()?.nativeElement.replaceChildren());
  }

  protected async load(id: string = this.id()): Promise<void> {
    this.notFound.set(false);
    this.loadFailed.set(false);
    try {
      this.apply(await firstValueFrom(this.http.get<OwnerWidgetDto>(`/api/clubs/${id}/widget`)));
    } catch (err) {
      if (toApiError(err).code === 'NOT_FOUND') this.notFound.set(true);
      else this.loadFailed.set(true);
    }
  }

  private apply(dto: OwnerWidgetDto): void {
    this.data.set(dto);
    if (dto.widget) this.form = { theme: dto.widget.theme, accent: dto.widget.accent };
  }

  protected save(): Promise<void> {
    return this.run(
      this.http.put<OwnerWidgetDto>(`/api/clubs/${this.id()}/widget`, { ...this.form }),
      'saved',
    );
  }

  protected async rotate(): Promise<void> {
    const ok = await firstValueFrom(
      this.dialog
        .open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
          data: {
            title: 'clubWidget.rotateTitle',
            text: 'clubWidget.rotateText',
            confirm: 'clubWidget.rotate',
          },
        })
        .afterClosed(),
    );
    if (!ok) return;
    await this.run(
      this.http.post<OwnerWidgetDto>(`/api/clubs/${this.id()}/widget/key`, {}),
      'rotated',
    );
  }

  protected async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.snippet());
      this.message.set({ kind: 'info', key: 'clubWidget.done.copied' });
    } catch {
      this.message.set({ kind: 'error', key: 'clubWidget.errors.copy' });
    }
  }

  private async run(request: Observable<OwnerWidgetDto>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      this.apply(await firstValueFrom(request));
      this.message.set({ kind: 'info', key: `clubWidget.done.${done}` });
    } catch (err) {
      const { code, details } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      const reason = (details as { reason?: string } | undefined)?.reason;
      this.message.set({
        kind: 'error',
        key:
          reason === 'widget_not_live'
            ? 'clubWidget.errors.notLive'
            : code === 'VALIDATION'
              ? 'clubWidget.errors.invalid'
              : `errors.${code}`,
      });
    } finally {
      this.busy.set(false);
    }
  }
}
