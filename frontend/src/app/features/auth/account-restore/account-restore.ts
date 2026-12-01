import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  InjectionToken,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { TranslatePipe } from '@ngx-translate/core';
import type { BannedLoginDetails, MeDto, RestorableAccountDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AuthApi } from '../../../core/auth/auth.api';
import { AuthStore } from '../../../core/auth/auth.store';
import { bannedDetails } from '../../../core/auth/banned';
import { returnToParams, safeReturnTo } from '../../../core/auth/return-to';
import { formatDateTime } from '../../../core/i18n/dates';
import { confirmEraseAccount } from '../../account/account-dialogs';
import { BannedNotice } from '../banned-notice/banned-notice';

/**
 * `none` — чинного дозволу немає (не входили, минуло 10 хвилин, його вже використано);
 * `failed` — не вдалося дізнатися; `renamed` — відновлено, але старий нік зайнято.
 */
type State = 'loading' | 'ready' | 'none' | 'failed' | 'banned' | 'renamed' | 'erased';

/** Пауза перед повторною перевіркою сесії, коли дозвіл щойно погасив паралельний запит, мс. */
export const RESTORE_RECHECK_MS = new InjectionToken<number>('RESTORE_RECHECK_MS', {
  factory: () => 1500,
});

/**
 * «Відновити акаунт?» — сюди веде вхід у видалений акаунт. Сесії ще немає: дозвіл — у httpOnly-куці
 * цього браузера, його бачить лише бекенд. На вхід сторінка сама не переадресовує (лише кнопкою),
 * тож цикл «вхід ↔ відновлення» неможливий.
 */
@Component({
  selector: 'nri-account-restore',
  imports: [RouterLink, MatButtonModule, TranslatePipe, BannedNotice],
  templateUrl: './account-restore.html',
  styleUrl: './account-restore.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccountRestore {
  private readonly api = inject(AuthApi);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);
  private readonly injector = inject(Injector);
  private readonly recheckMs = inject(RESTORE_RECHECK_MS);

  /** `?returnTo=` — щоб повторний вхід (дозвіл минув) не забув, звідки почали. */
  readonly returnTo = input<string>();

  protected readonly state = signal<State>('loading');
  protected readonly account = signal<RestorableAccountDto | null>(null);
  protected readonly banned = signal<BannedLoginDetails | null>(null);
  protected readonly errorKey = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly restoring = signal(false);
  protected readonly newNickname = signal('');
  private target = '/';
  /** Відкриття сторінки фокус не пересуває — лише стани, до яких привела дія людини. */
  private acted = false;
  protected readonly signedIn = this.auth.isAuthenticated;
  /** У браузері вже є вхід в інший акаунт: відновлення його замінить. */
  protected readonly currentName = computed(() => this.auth.me()?.nickname ?? null);
  protected readonly loginParams = computed(() => returnToParams(this.returnTo()));
  protected readonly eraseAt = computed(() => {
    const at = this.account()?.eraseAt;
    return at ? new Intl.DateTimeFormat('uk-UA', { dateStyle: 'long' }).format(new Date(at)) : '';
  });
  protected readonly deletedAt = computed(() => {
    const a = this.account();
    return a ? formatDateTime(a.deletedAt, null) : '';
  });

  private readonly stateTitle = viewChild<ElementRef<HTMLElement>>('stateTitle');

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    this.state.set('loading');
    this.errorKey.set(null);
    try {
      this.account.set(await firstValueFrom(this.api.restorableAccount()));
      this.show('ready');
    } catch (err) {
      if (await this.handleFinal(err, 0)) return;
      this.errorKey.set(this.keyOf(err));
      this.show('failed');
    }
  }

  protected retry(): void {
    this.acted = true;
    void this.load();
  }

  protected async restore(): Promise<void> {
    if (this.busy()) return;
    this.restoring.set(true);
    await this.run(async () => {
      const { user, returnTo, nicknameChanged } = await firstValueFrom(this.api.restoreAccount());
      this.auth.setMe(user);
      await this.restored(user, returnTo, nicknameChanged);
    }, this.recheckMs);
    this.restoring.set(false);
  }

  protected async cancel(): Promise<void> {
    await this.run(async () => {
      await firstValueFrom(this.api.cancelRestore());
      await this.router.navigateByUrl('/', { replaceUrl: true });
    });
  }

  protected async erase(): Promise<void> {
    if (this.busy()) return;
    const confirmed = await confirmEraseAccount(this.dialog, {
      nickname: this.account()?.nickname ?? null,
      alreadyDeleted: true,
      staff: false,
    });
    if (!confirmed) return;
    await this.run(async () => {
      await firstValueFrom(this.api.eraseDeletedAccount());
      this.show('erased');
    });
  }

  protected toLogin(): void {
    void this.router.navigate(['/login'], { queryParams: this.loginParams() });
  }

  protected goOn(): void {
    // Назад до сторінки відновлення вертатися нема чого.
    void this.router.navigateByUrl(this.target, { replaceUrl: true });
  }

  private async restored(user: MeDto, returnTo: unknown, nicknameChanged: boolean): Promise<void> {
    this.target = safeReturnTo(returnTo) ?? '/';
    if (!nicknameChanged) {
      await this.router.navigateByUrl(this.target, { replaceUrl: true });
      return;
    }
    this.newNickname.set(user.nickname ?? '');
    this.show('renamed');
  }

  /** `recheckMs` — лише для відновлення: див. `handleFinal`. */
  private async run(action: () => Promise<void>, recheckMs?: number): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.acted = true;
    this.errorKey.set(null);
    try {
      await action();
    } catch (err) {
      if (!(await this.handleFinal(err, recheckMs))) this.errorKey.set(this.keyOf(err));
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Остаточні відповіді: акаунт заблоковано або дозволу немає. 404 може означати й те, що акаунт
   * щойно відновив паралельний запит (інша вкладка, подвійне натискання): тоді вже є сесія — і це
   * успіх, а не «дозволу немає». Кука переможця може прийти трохи пізніше за 404 — тому
   * `recheckMs`. Без нього (стирання, скасування) сесію теж перевіряємо, але успіхом не вважаємо.
   */
  private async handleFinal(err: unknown, recheckMs?: number): Promise<boolean> {
    const { status, code, details } = toApiError(err);
    const ban = code === 'ACCOUNT_BANNED' ? bannedDetails(details) : null;
    if (ban) {
      this.banned.set(ban);
      this.state.set('banned');
      return true;
    }
    if (status !== 404) return false;
    const before = this.auth.me()?.id;
    const user = await this.currentUser(recheckMs ?? 0);
    if (user && user.id !== before && recheckMs !== undefined) {
      const nickname = this.account()?.nickname;
      await this.restored(
        user,
        this.returnTo(),
        nickname !== undefined && user.nickname !== nickname,
      );
    } else {
      this.show('none');
    }
    return true;
  }

  private async currentUser(recheckMs: number): Promise<MeDto | null> {
    const before = this.auth.me()?.id;
    await this.auth.load();
    const user = this.auth.me();
    if (recheckMs === 0 || (user && user.id !== before)) return user;
    await new Promise((resolve) => setTimeout(resolve, recheckMs));
    await this.auth.load();
    return this.auth.me();
  }

  /** 409 за нік тут — лише тимчасовий збіг у базі (вільний нік бекенд добирає сам). */
  private keyOf(err: unknown): string {
    const { code } = toApiError(err);
    return code === 'NICKNAME_TAKEN' ? 'accountRestore.tryAgain' : `errors.${code}`;
  }

  /** Новий стан; фокус — на його заголовок (кнопка, з якої прийшли, зникла). */
  private show(state: State): void {
    this.state.set(state);
    if (!this.acted) return;
    afterNextRender(() => this.stateTitle()?.nativeElement.focus(), { injector: this.injector });
  }
}
