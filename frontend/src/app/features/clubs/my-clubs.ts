import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { ClubMembershipDto, OwnedClubDto } from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../core/api/api-error';
import { AuthStore } from '../../core/auth/auth.store';

/**
 * «Мої клуби» (План 84): власник клубу запрошує майстрів за нікнеймом і прибирає їх; майстер
 * приймає чи відхиляє запрошення й може вийти з клубу.
 */
@Component({
  selector: 'nri-my-clubs',
  imports: [
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    RouterLink,
    TranslatePipe,
  ],
  templateUrl: './my-clubs.html',
  styleUrl: './my-clubs.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MyClubs {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthStore);

  protected readonly owned = signal<OwnedClubDto[] | null>(null);
  protected readonly memberships = signal<ClubMembershipDto[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'info' | 'error'; key: string } | null>(null);
  /** Нікнейм у полі запрошення — окремо для кожного клубу. */
  protected readonly invite: Record<number, string> = {};

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const [owned, mine] = await Promise.all([
        firstValueFrom(this.http.get<{ items: OwnedClubDto[] }>('/api/clubs/mine')),
        firstValueFrom(this.http.get<{ items: ClubMembershipDto[] }>('/api/clubs/memberships')),
      ]);
      this.owned.set(owned.items);
      this.memberships.set(mine.items);
    } catch (err) {
      if (toApiError(err).code !== 'UNAUTHENTICATED') this.loadFailed.set(true);
    }
  }

  protected inviteGm(clubId: number): Promise<void> {
    const nickname = (this.invite[clubId] ?? '').trim();
    if (!nickname) return Promise.resolve();
    return this.run(
      this.http.post<{ items: OwnedClubDto[] }>(`/api/clubs/${clubId}/gms`, { nickname }),
      ({ items }) => {
        this.owned.set(items);
        this.invite[clubId] = '';
        this.done('invited');
      },
    );
  }

  protected removeGm(clubId: number, publicId: string): Promise<void> {
    return this.run(
      this.http.delete<{ items: OwnedClubDto[] }>(
        `/api/clubs/${clubId}/gms/${encodeURIComponent(publicId)}`,
      ),
      ({ items }) => {
        this.owned.set(items);
        this.done('removed');
      },
    );
  }

  protected answer(clubId: number, accept: boolean): Promise<void> {
    return this.run(
      this.http.post<{ items: ClubMembershipDto[] }>(
        `/api/clubs/${clubId}/${accept ? 'accept' : 'decline'}`,
        {},
      ),
      ({ items }) => {
        this.memberships.set(items);
        this.done(accept ? 'accepted' : 'declined');
        // Меню й форма гри дізнаються про клуби без перезавантаження сторінки.
        void this.auth.revalidate();
      },
    );
  }

  protected leave(clubId: number): Promise<void> {
    return this.run(
      this.http.delete<{ items: ClubMembershipDto[] }>(`/api/clubs/${clubId}/membership`),
      ({ items }) => {
        this.memberships.set(items);
        this.done('left');
        void this.auth.revalidate();
      },
    );
  }

  private async run<T>(request: Observable<T>, apply: (result: T) => void): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      apply(await firstValueFrom(request));
    } catch (err) {
      const { code, details } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      const reason = (details as { reason?: unknown } | undefined)?.reason;
      this.message.set({
        kind: 'error',
        key:
          code === 'NOT_FOUND' && reason === 'user'
            ? 'clubs.errors.userNotFound'
            : reason === 'club_reinvite'
              ? 'clubs.errors.reinvite'
              : reason === 'club_not_live'
                ? 'clubs.errors.notLive'
                : `errors.${code}`,
      });
    } finally {
      this.busy.set(false);
    }
  }

  private done(kind: string): void {
    this.message.set({ kind: 'info', key: `clubs.done.${kind}` });
  }
}
