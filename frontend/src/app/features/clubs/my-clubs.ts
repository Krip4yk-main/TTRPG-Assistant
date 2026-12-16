import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { ClubMembershipDto, LiveClubDto, OwnedClubDto } from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../core/api/api-error';
import { AuthStore } from '../../core/auth/auth.store';
import { PublicConfigStore } from '../../core/config/public-config.store';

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
  /** «Заклад» / «Ігротеки клубу» — лише коли такі співпраці взагалі діють (Плани 85–86). */
  protected readonly venuesOn = inject(PublicConfigStore).venues;
  protected readonly eventsOn = inject(PublicConfigStore).events;
  protected readonly posterOn = inject(PublicConfigStore).poster;
  protected readonly widgetsOn = inject(PublicConfigStore).widgets;
  protected readonly conventionsOn = inject(PublicConfigStore).conventions;

  protected readonly owned = signal<OwnedClubDto[] | null>(null);
  protected readonly memberships = signal<ClubMembershipDto[] | null>(null);
  /** Клуби, куди можна подати заявку (ще не мої й не мій стан). */
  protected readonly others = signal<LiveClubDto[]>([]);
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
      const [owned, mine, live] = await Promise.all([
        firstValueFrom(this.http.get<{ items: OwnedClubDto[] }>('/api/clubs/mine')),
        firstValueFrom(this.http.get<{ items: ClubMembershipDto[] }>('/api/clubs/memberships')),
        firstValueFrom(this.http.get<{ items: LiveClubDto[] }>('/api/clubs/live')),
      ]);
      this.owned.set(owned.items);
      this.memberships.set(mine.items);
      this.setOthers(live.items);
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
      async ({ items }) => {
        const wasRequest =
          this.memberships()?.find((m) => m.club.id === clubId)?.status === 'requested';
        this.memberships.set(items);
        this.done(wasRequest ? 'cancelled' : 'left');
        const live = await firstValueFrom(
          this.http.get<{ items: LiveClubDto[] }>('/api/clubs/live'),
        );
        this.setOthers(live.items);
        void this.auth.revalidate();
      },
    );
  }

  /** Подати заявку майстром клубу. */
  protected requestJoin(clubId: number): Promise<void> {
    return this.run(
      this.http.post<{ items: LiveClubDto[] }>(`/api/clubs/${clubId}/request`, {}),
      async ({ items }) => {
        this.setOthers(items);
        this.done('requested');
        await this.reloadMemberships();
        void this.auth.revalidate();
      },
    );
  }

  /** Власник відповідає на заявку майстра. */
  protected answerRequest(clubId: number, publicId: string, accept: boolean): Promise<void> {
    return this.run(
      this.http.post<{ items: OwnedClubDto[] }>(
        `/api/clubs/${clubId}/gms/${encodeURIComponent(publicId)}/${accept ? 'accept' : 'decline'}`,
        {},
      ),
      ({ items }) => {
        this.owned.set(items);
        this.done(accept ? 'requestAccepted' : 'requestDeclined');
      },
    );
  }

  private setOthers(items: LiveClubDto[]): void {
    this.others.set(
      items.filter((c) => !c.mine && (c.myStatus === undefined || c.myStatus === 'declined')),
    );
  }

  private async reloadMemberships(): Promise<void> {
    const mine = await firstValueFrom(
      this.http.get<{ items: ClubMembershipDto[] }>('/api/clubs/memberships'),
    );
    this.memberships.set(mine.items);
  }

  private async run<T>(
    request: Observable<T>,
    apply: (result: T) => void | Promise<void>,
  ): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      await apply(await firstValueFrom(request));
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
                : reason === 'club_without_owner'
                  ? 'clubs.errors.noOwner'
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
