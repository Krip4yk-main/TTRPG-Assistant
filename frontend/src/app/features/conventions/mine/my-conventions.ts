import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { OwnerConventionsDto } from '@nri/shared';
import { toApiError } from '../../../core/api/api-error';
import { eventDateLabel } from '../../events/event-date';
import { ConventionApi, conventionErrorKey } from '../convention-api';

/** Конвенти партнера для власника (`/my-clubs/:id/conventions`, План 91): список і новий. */
@Component({
  selector: 'nri-my-conventions',
  imports: [
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    RouterLink,
    TranslatePipe,
  ],
  templateUrl: './my-conventions.html',
  styleUrl: '../manage/convention-manage.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MyConventions {
  private readonly api = inject(ConventionApi);
  private readonly router = inject(Router);

  readonly id = input.required<string>();

  protected readonly data = signal<OwnerConventionsDto | null>(null);
  protected readonly notFound = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly dateLabel = eventDateLabel;
  protected form = { title: '', startsOn: '', endsOn: '' };

  constructor() {
    effect(() => void this.load(this.id()));
  }

  private async load(id: string): Promise<void> {
    try {
      this.data.set(await this.api.listOwned(id));
    } catch (err) {
      if (toApiError(err).code === 'NOT_FOUND') this.notFound.set(true);
    }
  }

  protected async create(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const c = await this.api.create(this.id(), {
        title: this.form.title.trim(),
        startsOn: this.form.startsOn,
        endsOn: this.form.endsOn || this.form.startsOn,
      });
      await this.router.navigate(['/my-clubs', this.id(), 'conventions', c.id]);
    } catch (err) {
      const { code, details } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.error.set(conventionErrorKey(code, details));
    } finally {
      this.busy.set(false);
    }
  }
}
