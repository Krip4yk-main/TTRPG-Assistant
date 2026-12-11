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
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { Clipboard } from '@angular/cdk/clipboard';
import { DOCUMENT } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ACHIEVEMENT_FRAMES, type ProfileGameRole, type PublicProfileDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AuthStore } from '../../../core/auth/auth.store';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { blockErrorKey, liftBlock } from '../../../core/members/block-error';
import { MembersApi } from '../../../core/members/members.api';
import { ProfileApi } from '../../../core/profile/profile.api';
import { SeoService } from '../../../core/seo/seo.service';
import { PageDesign } from '../../../theming/page-design';
import { PageDesignNote } from '../../../theming/page-design-note/page-design-note';
import { UserName } from '../../../shared/user-name/user-name';
import { ProfileAchievements } from '../../achievements/profile-achievements/profile-achievements';
import { GameCard } from '../../search/game-card/game-card';
import { RatingSummary } from '../../ratings/rating-summary/rating-summary';
import { BlockedBadge } from '../../../shared/blocked-badge/blocked-badge';
import { NewcomersBadge } from '../../../shared/newcomers-badge/newcomers-badge';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';
import {
  ComplaintDialog,
  type ComplaintDialogData,
} from '../../moderation/complaint-dialog/complaint-dialog';
import { LoadMore, type LoadMoreState } from '../../../shared/load-more/load-more';

/**
 * Публічний профіль (`/users/:publicId`). Приховані власником поля бекенд не надсилає,
 * тож шаблон показує лише присутні ключі. Видалений акаунт — лише «Видалений користувач».
 */
@Component({
  selector: 'nri-profile-page',
  imports: [
    RouterLink,
    MatButtonModule,
    MatIconModule,
    TranslatePipe,
    UserName,
    GameCard,
    RatingSummary,
    BlockedBadge,
    NewcomersBadge,
    ProfileAchievements,
    PageDesignNote,
    LoadMore,
  ],
  templateUrl: './profile-page.html',
  styleUrl: './profile-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProfilePage {
  private readonly api = inject(ProfileApi);
  private readonly members = inject(MembersApi);
  private readonly auth = inject(AuthStore);
  private readonly catalog = inject(CatalogStore);
  private readonly seo = inject(SeoService);
  private readonly translate = inject(TranslateService);
  private readonly announcer = inject(LiveAnnouncer);
  private readonly dialog = inject(MatDialog);
  private readonly clipboard = inject(Clipboard);
  private readonly doc = inject(DOCUMENT);

  /** `:publicId` з маршруту. */
  readonly publicId = input.required<string>();

  protected readonly profile = signal<PublicProfileDto | null>(null);
  /** Аватар, що не завантажився (битий URL) — замість нього плейсхолдер. */
  protected readonly brokenAvatar = signal<string | null>(null);
  protected readonly state = signal<'loading' | 'ready' | 'notFound' | 'error'>('loading');
  private seq = 0;

  protected readonly signedIn = this.auth.isAuthenticated;
  protected readonly isMe = computed(() => {
    const p = this.profile();
    return !!p && this.auth.me()?.publicId === p.publicId;
  });
  protected readonly deleted = computed(() => this.profile()?.status === 'deleted');
  /**
   * «Поскаржитися» — активному користувачеві на чужий профіль, якщо є спільна історія
   * (`canComplain`; старий сервер поля не має — вирішує відповідь на саму скаргу).
   */
  protected readonly canComplain = computed(
    () =>
      this.auth.isActive() &&
      !!this.profile() &&
      this.profile()?.canComplain !== false &&
      !this.isMe() &&
      !this.deleted(),
  );
  /** Повідомлення після скарги чи блокування (ключ i18n). */
  protected readonly notice = signal<{ key: string; name?: string; error?: boolean } | null>(null);
  /** Триває запит «Заблокувати» / «Розблокувати». */
  protected readonly blockBusy = signal(false);
  protected readonly systems = computed(() => {
    const ids = this.profile()?.favoriteSystemIds;
    if (!ids) return null;
    return ids.map((id) => this.catalog.systemName(id)).filter((n): n is string => !!n);
  });
  /** Два однакові списки ігор профілю: веде й грає; довші — сторінками (План 77). */
  protected readonly gameSections = computed(() => [
    {
      id: 'profile-gm',
      role: 'gm' as const,
      title: 'profile.page.gamesAsGm',
      games: this.profile()?.gamesAsGm ?? [],
      more: !!this.profile()?.gamesAsGmMore,
    },
    {
      id: 'profile-player',
      role: 'player' as const,
      title: 'profile.page.gamesAsPlayer',
      games: this.profile()?.gamesAsPlayer ?? [],
      more: !!this.profile()?.gamesAsPlayerMore,
    },
  ]);
  /** Стан довантаження ігор кожного списку. */
  protected readonly gamesMore = signal<Partial<Record<ProfileGameRole, LoadMoreState>>>({});

  /** Наступна сторінка ігор списку `role`. */
  protected async moreGames(role: ProfileGameRole): Promise<void> {
    const p = this.profile();
    if (!p || this.gamesMore()[role] === 'loading') return;
    const listKey = role === 'gm' ? 'gamesAsGm' : 'gamesAsPlayer';
    const moreKey = role === 'gm' ? 'gamesAsGmMore' : 'gamesAsPlayerMore';
    if (!p[moreKey]) return;
    const seq = this.seq;
    this.gamesMore.update((m) => ({ ...m, [role]: 'loading' }));
    try {
      const page = await firstValueFrom(
        this.api.games(p.publicId, role, (p[listKey] ?? []).length),
      );
      if (seq !== this.seq) return;
      this.profile.update((cur) => {
        if (!cur) return cur;
        const known = new Set((cur[listKey] ?? []).map((g) => g.id));
        const next: PublicProfileDto = {
          ...cur,
          [listKey]: [...(cur[listKey] ?? []), ...page.items.filter((g) => !known.has(g.id))],
        };
        if (page.more) next[moreKey] = true;
        else delete next[moreKey];
        return next;
      });
      this.gamesMore.update((m) => ({ ...m, [role]: 'idle' }));
    } catch {
      if (seq === this.seq) this.gamesMore.update((m) => ({ ...m, [role]: 'error' }));
    }
  }
  /** Рамка аватара (невідома клієнту — без рамки). */
  protected readonly frame = computed(() => {
    const f = this.profile()?.achievements?.frame;
    return f && ACHIEVEMENT_FRAMES.includes(f) ? f : null;
  });
  protected readonly hasGames = computed(() => this.gameSections().some((s) => s.games.length > 0));
  /** id схованих ігор — бекенд надсилає їх лише власникові профілю й персоналу. */
  protected readonly hiddenIds = signal<ReadonlySet<number>>(new Set());
  /** Ігри, для яких триває запит «сховати/показати». */
  protected readonly hidePending = signal<ReadonlySet<number>>(new Set());
  protected readonly hideError = signal(false);

  constructor() {
    void this.catalog.load();
    const design = inject(PageDesign);
    effect(() => {
      // Поки дані вантажаться — як було: перехід до іншої людини знімає дизайн сам (`PageDesign`).
      const id = this.profile()?.design;
      if (this.state() !== 'loading') untracked(() => design.offer(id));
    });
    effect(() => {
      const id = this.publicId();
      untracked(() => void this.load(id));
    });
  }

  /**
   * «Скопіювати посилання на профіль» (власний профіль): канонічна адреса `/users/:publicId` — її
   * майстри ставлять у біо; прев'ю посилання показує нікнейм, аватар і «Про себе».
   */
  protected async copyLink(): Promise<void> {
    const p = this.profile();
    if (!p) return;
    const url = `${this.doc.location.origin}/users/${p.publicId}`;
    let copied: boolean;
    try {
      // Немає Clipboard API (http, старий браузер) — виняток, тож запасний спосіб.
      await this.doc.defaultView!.navigator.clipboard.writeText(url);
      copied = true;
    } catch {
      copied = this.clipboard.copy(url);
    }
    this.notice.set(
      copied
        ? { key: 'profile.page.linkCopied' }
        : { key: 'profile.page.linkCopyFailed', error: true },
    );
  }

  protected async complain(): Promise<void> {
    const p = this.profile();
    if (!p || !this.canComplain()) return;
    this.notice.set(null);
    const data: ComplaintDialogData = {
      kind: 'user',
      publicId: p.publicId,
      name: p.nickname || (this.translate.instant('user.noNickname') as string),
    };
    const ref = this.dialog.open<ComplaintDialog, ComplaintDialogData, boolean>(ComplaintDialog, {
      data,
      autoFocus: 'first-tabbable',
      restoreFocus: true,
      width: '560px',
      maxWidth: 'calc(100vw - 32px)',
    });
    if (await firstValueFrom(ref.afterClosed()))
      this.notice.set({ key: 'moderation.complain.sent' });
  }

  /** «Заблокувати» / «Розблокувати» (умова показу — як у «Поскаржитися») — після підтвердження. */
  protected async toggleBlock(): Promise<void> {
    const p = this.profile();
    if (!p || !this.canComplain() || this.blockBusy()) return;
    const block = !p.blockedByMe;
    const action = block ? 'block' : 'unblock';
    const name = p.nickname || (this.translate.instant('user.noNickname') as string);
    this.notice.set(null);
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data: {
        title: `profile.page.block.confirm.${action}.title`,
        text: `profile.page.block.confirm.${action}.text`,
        confirm: `profile.page.block.${action}`,
        params: { name },
        danger: block,
      },
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return;
    this.blockBusy.set(true);
    // Поки летить запит, могли відкрити інший профіль — його не чіпаємо.
    const same = () => this.profile()?.publicId === p.publicId;
    try {
      if (block) await firstValueFrom(this.members.addToBlacklist(p.publicId));
      else await firstValueFrom(liftBlock(this.members.removeFromBlacklist(p.publicId)));
      if (same()) {
        this.setBlocked(block);
        this.notice.set({ key: `profile.page.block.done.${action}`, name });
      }
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'UNAUTHENTICATED' || !same()) return;
      // Людину щойно видалили — показуємо чинний стан.
      if (code === 'NOT_FOUND') await this.refresh(p.publicId);
      if (same()) this.notice.set({ key: blockErrorKey(err), error: true });
    } finally {
      this.blockBusy.set(false);
    }
  }

  private setBlocked(blocked: boolean): void {
    this.profile.update((p) => {
      if (!p) return p;
      const next: PublicProfileDto = { ...p };
      if (blocked) next.blockedByMe = true;
      else delete next.blockedByMe;
      return next;
    });
  }

  /** Тихо перечитати профіль (без стану «завантаження»). */
  private async refresh(publicId: string): Promise<void> {
    const seq = this.seq;
    try {
      const p = await firstValueFrom(this.api.getPublic(publicId));
      if (seq === this.seq) this.profile.set(keepLoadedGames(this.profile(), p));
    } catch {
      // Лишається показане; помилку дії видно.
    }
  }

  protected isHidden(gameId: number): boolean {
    return this.hiddenIds().has(gameId);
  }

  /** «Приховати з профілю» / «Показати в профілі» — лише на власному профілі. */
  protected async toggleHidden({
    id: gameId,
    title,
  }: {
    id: number;
    title: string;
  }): Promise<void> {
    if (!this.isMe() || this.hidePending().has(gameId)) return;
    const hide = !this.isHidden(gameId);
    this.hideError.set(false);
    this.hidePending.update((s) => new Set(s).add(gameId));
    try {
      await firstValueFrom(this.api.setHistoryHidden(gameId, hide));
      this.hiddenIds.update((s) => {
        const next = new Set(s);
        if (hide) next.add(gameId);
        else next.delete(gameId);
        return next;
      });
      void this.announcer.announce(
        this.translate.instant(hide ? 'profile.page.hidden.hidden' : 'profile.page.hidden.shown', {
          title,
        }) as string,
        'polite',
      );
    } catch {
      this.hideError.set(true);
    } finally {
      this.hidePending.update((s) => {
        const next = new Set(s);
        next.delete(gameId);
        return next;
      });
    }
  }

  protected retry(): void {
    void this.load(this.publicId());
  }

  private async load(publicId: string): Promise<void> {
    const seq = ++this.seq;
    this.state.set('loading');
    this.profile.set(null);
    this.notice.set(null);
    try {
      const p = await firstValueFrom(this.api.getPublic(publicId));
      if (seq !== this.seq) return;
      this.profile.set(p);
      this.hiddenIds.set(new Set(p.hiddenGameIds ?? []));
      this.hideError.set(false);
      this.state.set('ready');
      this.updateSeo(p);
    } catch (err) {
      if (seq !== this.seq) return;
      const notFound = toApiError(err).status === 404;
      this.state.set(notFound ? 'notFound' : 'error');
      if (notFound) this.seo.set({ titleKey: 'profile.page.notFound', noindex: true });
    }
  }

  private updateSeo(p: PublicProfileDto): void {
    if (p.status === 'deleted') {
      this.seo.set({ titleKey: 'user.deleted', noindex: true });
      return;
    }
    const name = p.nickname || this.translate.instant('user.noNickname');
    this.seo.set({
      title: name,
      description:
        p.bio || (this.translate.instant('profile.page.seoDescription', { name }) as string),
      image: p.avatarUrl,
      // Акаунт без завершеної реєстрації не індексується.
      noindex: p.status !== 'active',
    });
  }
}

/**
 * Тихе перечитування профілю: свіжа перша сторінка ігор, а вже довантажені далі лишаються
 * (разом із «є ще») — оновлення не скидає прокручене.
 */
export function keepLoadedGames(
  prev: PublicProfileDto | null,
  fresh: PublicProfileDto,
): PublicProfileDto {
  if (!prev || prev.publicId !== fresh.publicId) return fresh;
  const next: PublicProfileDto = { ...fresh };
  for (const [listKey, moreKey] of [
    ['gamesAsGm', 'gamesAsGmMore'],
    ['gamesAsPlayer', 'gamesAsPlayerMore'],
  ] as const) {
    const old = prev[listKey] ?? [];
    const first = fresh[listKey] ?? [];
    if (old.length <= first.length || !fresh[moreKey]) continue;
    const known = new Set(first.map((g) => g.id));
    next[listKey] = [...first, ...old.slice(first.length).filter((g) => !known.has(g.id))];
    if (prev[moreKey]) next[moreKey] = true;
    else delete next[moreKey];
  }
  return next;
}
