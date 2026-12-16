import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { ConventionSheetsDto } from '@nri/shared';
import { DOCUMENT } from '@angular/common';
import { toApiError } from '../../../core/api/api-error';
import { eventDateLabel } from '../../events/event-date';
import { ConventionApi } from '../convention-api';

/**
 * Аркуші дня (`/my-clubs/:id/conventions/:cid/sheets?day=`, План 91): кожен слот — окремий
 * аркуш (назва, час, зал, майстер, гравці й черга з місцем для позначки). Друк — з браузера.
 */
@Component({
  selector: 'nri-convention-sheets',
  imports: [MatButtonModule, RouterLink, TranslatePipe],
  templateUrl: './convention-sheets.html',
  styleUrl: './convention-sheets.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'nri-print-page' },
})
export class ConventionSheets {
  private readonly api = inject(ConventionApi);
  private readonly document = inject(DOCUMENT);

  readonly id = input.required<string>();
  readonly cid = input.required<string>();
  readonly day = input<string>('');

  protected readonly data = signal<ConventionSheetsDto | null>(null);
  protected readonly failed = signal(false);
  protected readonly dateLabel = eventDateLabel;

  constructor() {
    effect(() => void this.load(this.cid(), this.day()));
  }

  private async load(cid: string, day: string): Promise<void> {
    this.failed.set(false);
    try {
      this.data.set(await this.api.sheets(cid, day));
    } catch (err) {
      if (toApiError(err).code !== 'UNAUTHENTICATED') this.failed.set(true);
    }
  }

  /** Порожні рядки під вільні місця — вписати гравців без запису. */
  protected blanks(n: number): number[] {
    return Array.from({ length: Math.max(0, n) }, (_, i) => i);
  }

  protected print(): void {
    this.document.defaultView?.print();
  }
}
