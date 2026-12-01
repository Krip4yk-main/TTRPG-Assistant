import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { LEGAL_DOCS } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AuthApi } from '../../../core/auth/auth.api';
import { AuthStore } from '../../../core/auth/auth.store';

/** Зобов'язання персоналу не розголошувати дані: доки не прийнято, адмінки не видно. */
@Component({
  selector: 'nri-staff-terms',
  imports: [MatButtonModule, TranslatePipe],
  templateUrl: './staff-terms.html',
  styleUrl: './staff-terms.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StaffTerms {
  private readonly api = inject(AuthApi);
  private readonly auth = inject(AuthStore);

  protected readonly points = ['use', 'share', 'copies', 'report', 'conflict', 'after'] as const;
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async accept(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      this.auth.setMe(
        await firstValueFrom(this.api.acceptLegal({ doc: 'staff', version: LEGAL_DOCS.staff })),
      );
    } catch (err) {
      this.error.set(`errors.${toApiError(err).code}`);
    } finally {
      this.busy.set(false);
    }
  }
}
