import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import type { AdminUserDto, SanctionDto, SanctionType } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AuthStore } from '../../../core/auth/auth.store';
import { canActOn, roleAtLeast } from '../../../core/auth/roles';
import { AdminApi } from '../../../core/moderation/admin.api';
import { AdminDatePipe } from '../admin-date.pipe';
import { DialogConflict } from '../dialog-conflict';
import { openSanctionDialog, openTextDialog } from '../dialogs';
import { AdminUserAchievements } from './user-achievements/admin-user-achievements';
import { AdminUserRef } from '../user-ref/user-ref';
import { LoadMore, type LoadMoreState } from '../../../shared/load-more/load-more';

/**
 * Стан санкції для показу. Строк минув — задача ставить `liftedAt = endsAt` без діяча;
 * інакше знята людиною (достроково чи за апеляцією).
 */
export function sanctionState(s: SanctionDto): 'active' | 'lifted' | 'expired' {
  if (s.active) return 'active';
  if (s.liftedBy || (s.liftedAt && s.liftedAt !== s.endsAt)) return 'lifted';
  return 'expired';
}

/**
 * Картка користувача в адмінці: роль, статус, санкції (чинні й минулі, із зняттям), скарги на
 * людину (скаржник прихований для модераторів) і її пояснення при виходах з ігор. Накласти чи зняти санкцію можна лише людині з
 * нижчою роллю; бан і розбан — лише адміну й власнику; видаленому акаунту — лише бан.
 */
@Component({
  selector: 'nri-admin-user-card',
  imports: [
    RouterLink,
    MatButtonModule,
    MatIconModule,
    TranslatePipe,
    AdminDatePipe,
    AdminUserAchievements,
    AdminUserRef,
    LoadMore,
  ],
  templateUrl: './user-card.html',
  styleUrls: ['../admin-list.less', './user-card.less'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminUserCard {
  private readonly api = inject(AdminApi);
  private readonly auth = inject(AuthStore);
  private readonly dialog = inject(MatDialog);

  /** `:publicId` з маршруту. */
  readonly publicId = input.required<string>();

  protected readonly user = signal<AdminUserDto | null>(null);
  /** Довантаження скарг на людину (План 77). */
  protected readonly complaintsMore = signal<LoadMoreState>('idle');

  protected async moreComplaints(): Promise<void> {
    const u = this.user();
    if (!u || u.complaintsMore === undefined || this.complaintsMore() === 'loading') return;
    const seq = this.seq;
    this.complaintsMore.set('loading');
    try {
      const page = await firstValueFrom(this.api.userComplaints(u.publicId, u.complaintsMore));
      if (seq !== this.seq) return;
      this.user.update((cur) => {
        if (!cur) return cur;
        const known = new Set(cur.complaints.map((c) => c.id));
        const next: AdminUserDto = {
          ...cur,
          complaints: [...cur.complaints, ...page.items.filter((c) => !known.has(c.id))],
        };
        if (page.nextCursor === null) delete next.complaintsMore;
        else next.complaintsMore = page.nextCursor;
        return next;
      });
      this.complaintsMore.set('idle');
    } catch {
      if (seq === this.seq) this.complaintsMore.set('error');
    }
  }
  protected readonly state = signal<'loading' | 'ready' | 'notFound' | 'error'>('loading');
  protected readonly notice = signal<string | null>(null);
  private seq = 0;

  private readonly myRole = computed(() => this.auth.me()?.role ?? 'user');
  protected readonly isAdmin = computed(() => roleAtLeast(this.myRole(), 'admin'));
  /** Типи, які можна накласти цій людині (порожньо — кнопки немає). */
  protected readonly imposable = computed<readonly SanctionType[]>(() => {
    const u = this.user();
    if (!u || u.status === 'pending' || !canActOn(this.myRole(), u.role)) return [];
    // Чинний бан — другий не пропонуємо (бекенд відповів би 409 SANCTION_ACTIVE).
    const banned = u.isBanned || u.sanctions.some((s) => s.active && s.type === 'global_ban');
    const ban: SanctionType[] = this.isAdmin() && !banned ? ['global_ban'] : [];
    if (u.status === 'deleted') return ban;
    return ['warning', 'application_limit', 'no_paid_apply', 'no_paid_create', ...ban];
  });

  /** Відкликати ачівки — лише людині з нижчою роллю, як санкції. */
  protected readonly canRevoke = computed(() => {
    const u = this.user();
    return !!u && canActOn(this.myRole(), u.role);
  });

  constructor() {
    effect(() => {
      const id = this.publicId();
      untracked(() => void this.load(id));
    });
  }

  protected readonly sanctionState = sanctionState;

  protected canLift(s: SanctionDto): boolean {
    const u = this.user();
    return (
      !!u &&
      s.active &&
      canActOn(this.myRole(), u.role) &&
      (s.type !== 'global_ban' || this.isAdmin())
    );
  }

  protected retry(): void {
    void this.load(this.publicId());
  }

  protected async impose(): Promise<void> {
    const u = this.user();
    const types = this.imposable();
    if (!u || !types.length) return;
    const saved = await openSanctionDialog<SanctionDto>(this.dialog, {
      name: u.nickname ?? u.publicId,
      actorRole: this.myRole(),
      types,
      submit: (input) => this.api.impose(u.publicId, input),
    });
    if (!saved) return;
    this.notice.set(
      saved instanceof DialogConflict ? `errors.${saved.code}` : 'admin.users.imposed',
    );
    await this.load(u.publicId, true);
  }

  protected async lift(s: SanctionDto): Promise<void> {
    const u = this.user();
    if (!u) return;
    const saved = await openTextDialog<SanctionDto>(this.dialog, {
      title: 'admin.users.liftTitle',
      text: 'admin.users.liftText',
      label: 'admin.note',
      required: false,
      confirm: 'admin.users.lift',
      submit: (note) => this.api.lift(s.id, note),
    });
    if (!saved) return;
    this.notice.set(
      saved instanceof DialogConflict ? `errors.${saved.code}` : 'admin.users.lifted',
    );
    await this.load(u.publicId, true);
  }

  private async load(publicId: string, silent = false): Promise<void> {
    const seq = ++this.seq;
    if (!silent) {
      this.state.set('loading');
      this.user.set(null);
      this.notice.set(null);
    }
    try {
      const u = await firstValueFrom(this.api.user(publicId));
      if (seq !== this.seq) return;
      this.user.set(u);
      this.complaintsMore.set('idle');
      this.state.set('ready');
    } catch (err) {
      if (seq !== this.seq) return;
      if (!silent) this.state.set(toApiError(err).status === 404 ? 'notFound' : 'error');
    }
  }
}
