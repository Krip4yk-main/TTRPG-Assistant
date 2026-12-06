import {
  DestroyRef,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  LEFT_MEMBERS_LIMIT,
  type GameBanDto,
  type LeftMemberDto,
  type MemberDto,
} from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AuthStore } from '../../../core/auth/auth.store';
import { formatDateTime, viewerTimeZone } from '../../../core/i18n/dates';
import { blockErrorKey } from '../../../core/members/block-error';
import { MembersApi } from '../../../core/members/members.api';
import { changedKeys, Highlighter } from '../../../core/realtime/highlight';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';

/** Дія майстра з учасником. */
export type MemberAction = 'kick' | 'ban' | 'blacklist';

/** Повідомлення панелі: ключ i18n. */
interface Message {
  kind: 'error' | 'info';
  key: string;
  name?: string;
}

/**
 * Склад гри (сторінка гри — майстру й учасникам). Майстер має меню для кожного учасника:
 * «Виключити» / «Заблокувати в цій грі» (лише поки гра триває чи набирає) і «Заблокувати в усіх
 * моїх іграх»; кожна дія — після підтвердження. Під складом майстру — згорнуті блоки «Пояснення
 * тих, хто вийшов» (сам) і «Заблоковані в грі».
 */
@Component({
  selector: 'nri-members-panel',
  imports: [RouterLink, MatButtonModule, MatIconModule, MatMenuModule, TranslatePipe],
  templateUrl: './members-panel.html',
  styleUrl: './members-panel.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MembersPanel {
  private readonly api = inject(MembersApi);
  private readonly auth = inject(AuthStore);
  private readonly dialog = inject(MatDialog);
  private readonly translate = inject(TranslateService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly gameId = input.required<number>();
  /** Глядач — майстер цієї гри (показує меню керування). */
  readonly isGm = input(false);
  /** Гра `recruiting`/`started`: можна виключати й банити. */
  readonly manageable = input(false);
  /** Склад змінився (виключення чи бан) — сторінці варто оновити вільні місця. */
  readonly changed = output<void>();

  protected readonly members = signal<MemberDto[] | null>(null);
  protected readonly loadFailed = signal(false);
  /** Хто вийшов сам (лише майстру); `null` — ще не завантажено. */
  protected readonly left = signal<LeftMemberDto[] | null>(null);
  protected readonly leftFailed = signal(false);
  /** Сервер віддає не більше `LEFT_MEMBERS_LIMIT` — далі «50+». */
  protected readonly leftCount = computed(() => {
    const n = this.left()?.length ?? 0;
    return n >= LEFT_MEMBERS_LIMIT ? `${LEFT_MEMBERS_LIMIT}+` : `${n}`;
  });
  private leftSeq = 0;
  /** Заблоковані в цій грі (лише майстру); `null` — ще не завантажено. */
  protected readonly bans = signal<GameBanDto[] | null>(null);
  protected readonly bansFailed = signal(false);
  private bansSeq = 0;
  protected readonly busy = signal(false);
  protected readonly message = signal<Message | null>(null);
  protected readonly flash = new Highlighter<string>();

  constructor() {
    effect(() => {
      void this.load(this.gameId());
    });
    effect(() => {
      const gameId = this.gameId();
      const gm = this.isGm();
      untracked(() => {
        this.left.set(null);
        this.leftFailed.set(false);
        this.bans.set(null);
        this.bansFailed.set(false);
        if (gm) {
          void this.loadLeft(gameId);
          void this.loadBans(gameId);
        }
      });
    });
    inject(DestroyRef).onDestroy(() => this.flash.dispose());
  }

  /** Перечитати склад (банер оновлень); `highlight` — підсвітити нових і змінених. */
  async reload(highlight = false): Promise<boolean> {
    const before = this.members();
    const [ok, leftOk, bansOk] = await Promise.all([
      this.load(this.gameId(), true),
      this.isGm() ? this.loadLeft(this.gameId()) : true,
      this.isGm() ? this.loadBans(this.gameId()) : true,
    ]);
    const after = this.members();
    if (highlight && ok && after && after !== before) {
      this.flash.flash(changedKeys(before, after, (m) => m.publicId));
    }
    return ok && leftOk && bansOk;
  }

  protected actions(): MemberAction[] {
    return this.manageable() ? ['kick', 'ban', 'blacklist'] : ['blacklist'];
  }

  protected when(iso: string): string {
    return formatDateTime(iso, viewerTimeZone(this.auth.me()));
  }

  protected async retry(): Promise<void> {
    await this.load(this.gameId());
  }

  /** Після успіху кнопка «Спробувати ще раз» зникає — фокус на блок (без пояснень — на заголовок). */
  protected async retryLeft(): Promise<void> {
    if (!(await this.loadLeft(this.gameId()))) return;
    this.focus(this.left()?.length ? 'details.left summary' : '#members-title');
  }

  protected async retryBans(): Promise<void> {
    if (!(await this.loadBans(this.gameId()))) return;
    this.focus(this.bans()?.length ? 'details.bans summary' : '#members-title');
  }

  /** Нові гравці посеред гри, яким майстер ще не розповів, що було раніше (План 69). */
  protected readonly briefings = computed(() =>
    this.isGm() ? (this.members() ?? []).filter((m) => m.briefingDue) : [],
  );

  /** «Готово»: підказку про нового гравця прибрано; збій — підказка лишається. */
  protected async briefed(m: MemberDto): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      await firstValueFrom(this.api.briefed(this.gameId(), m.publicId));
      this.members.update((list) =>
        (list ?? []).map((x) => {
          if (x.publicId !== m.publicId) return x;
          const rest = { ...x };
          delete rest.briefingDue;
          return rest;
        }),
      );
      this.focus('#members-title');
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.message.set({ kind: 'error', key: `errors.${code}` });
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Співмайстер (План 70): призначити (попередній стає гравцем) чи зняти роль — без підтвердження,
   * дія легко скасовується тим самим пунктом меню.
   */
  protected async toggleCoGm(m: MemberDto): Promise<void> {
    if (this.busy()) return;
    const on = !m.coGm;
    const name = m.nickname ?? this.translate.instant('user.deleted');
    this.busy.set(true);
    this.message.set(null);
    try {
      await firstValueFrom(this.api.setCoGm(this.gameId(), m.publicId, on));
      this.members.update((list) =>
        (list ?? []).map((x) => {
          const rest = { ...x };
          delete rest.coGm;
          return (x.publicId === m.publicId ? on : false) ? { ...rest, coGm: true as const } : rest;
        }),
      );
      this.message.set({
        kind: 'info',
        key: on ? 'members.coGm.doneSet' : 'members.coGm.doneUnset',
        name,
      });
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      this.message.set({ kind: 'error', key: `errors.${code}` });
      void this.load(this.gameId(), true);
    } finally {
      this.busy.set(false);
    }
  }

  /** Дія з учасником — лише після підтвердження. */
  protected async run(m: MemberDto, action: MemberAction): Promise<void> {
    if (this.busy()) return;
    const name = m.nickname ?? this.translate.instant('user.deleted');
    const data: ConfirmDialogData = {
      title: `members.confirm.${action}.title`,
      text: `members.confirm.${action}.text`,
      confirm: `members.confirm.${action}.confirm`,
      params: { name },
      danger: true,
    };
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data,
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return;
    this.busy.set(true);
    this.message.set(null);
    const gameId = this.gameId();
    const request: Observable<unknown> =
      action === 'kick'
        ? this.api.kick(gameId, m.publicId)
        : action === 'ban'
          ? this.api.ban(gameId, m.publicId)
          : this.api.addToBlacklist(m.publicId);
    try {
      await firstValueFrom(request);
      if (action !== 'blacklist') {
        // Загальне блокування не виключає з поточних ігор (рішення власника).
        const list = this.members() ?? [];
        const index = list.findIndex((x) => x.publicId === m.publicId);
        const rest = list.filter((x) => x.publicId !== m.publicId);
        this.members.set(rest);
        this.changed.emit();
        // «Знову у грі» біля пояснення виключеного вже неправда.
        void this.loadLeft(gameId);
        if (action === 'ban') void this.loadBans(gameId);
        // Фокус — на сусідній рядок (наступний, інакше попередній), а без рядків — на заголовок.
        const next = rest[Math.min(index, rest.length - 1)];
        this.focus(
          next ? `[data-member-id="${next.publicId}"] button.member-menu` : '#members-title',
        );
      }
      this.message.set({ kind: 'info', key: `members.done.${action}`, name });
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      this.message.set({ kind: 'error', key: blockErrorKey(err) });
      void this.load(gameId, true);
    } finally {
      this.busy.set(false);
    }
  }

  /** «Зняти блокування» в цій грі — після підтвердження. */
  protected async unban(b: GameBanDto): Promise<void> {
    if (this.busy()) return;
    const name: string = b.nickname ?? this.translate.instant('user.deleted');
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data: {
        title: 'members.bans.confirm.title',
        text: 'members.bans.confirm.text',
        confirm: 'members.bans.unban',
        params: { name },
      },
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return;
    this.busy.set(true);
    this.message.set(null);
    const gameId = this.gameId();
    try {
      await firstValueFrom(this.api.unban(gameId, b.publicId));
      const list = this.bans() ?? [];
      const index = list.findIndex((x) => x.publicId === b.publicId);
      const rest = list.filter((x) => x.publicId !== b.publicId);
      this.bans.set(rest);
      const next = rest[Math.min(index, rest.length - 1)];
      this.focus(next ? `[data-ban-id="${next.publicId}"] button.unban` : '#members-title');
      this.message.set({ kind: 'info', key: 'members.bans.done', name });
    } catch (err) {
      const { status, code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      // Список міг змінитись — рядка може не стати разом із кнопкою.
      await this.loadBans(gameId);
      // 404 і рядка немає — блокування вже зняли деінде: бажаний стан досягнуто.
      const lifted = status === 404 && !this.bans()?.some((x) => x.publicId === b.publicId);
      this.message.set(
        lifted
          ? { kind: 'info', key: 'members.bans.done', name }
          : { kind: 'error', key: blockErrorKey(err) },
      );
      this.focus(this.bans()?.length ? 'details.bans summary' : '#members-title');
    } finally {
      this.busy.set(false);
    }
  }

  /** Фокус на елементі після рендеру (кнопки вже не `disabled`). */
  private focus(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }

  /** Список тих, хто вийшов; помилка не чіпає ні складу, ні вже показаного списку. */
  private async loadLeft(gameId: number): Promise<boolean> {
    const seq = ++this.leftSeq;
    let list: LeftMemberDto[] | null = null;
    let unauthenticated = false;
    try {
      list = await firstValueFrom(this.api.left(gameId));
    } catch (err) {
      unauthenticated = toApiError(err).code === 'UNAUTHENTICATED';
    }
    // Відповідь для вже іншої гри чи глядача або застаріла — відкидаємо.
    if (seq !== this.leftSeq || gameId !== this.gameId() || !this.isGm()) return true;
    if (list) this.left.set(list);
    this.leftFailed.set(!list && !unauthenticated && !this.left());
    return list !== null;
  }

  /** Заблоковані в грі; помилка не чіпає ні складу, ні вже показаного списку. */
  private async loadBans(gameId: number): Promise<boolean> {
    const seq = ++this.bansSeq;
    let list: GameBanDto[] | null = null;
    let unauthenticated = false;
    try {
      list = await firstValueFrom(this.api.bans(gameId));
    } catch (err) {
      const { status, code } = toApiError(err);
      unauthenticated = code === 'UNAUTHENTICATED';
      // Сервер старої версії ще не знає цього шляху — блоку просто немає.
      if (status === 404 && !this.bans()) list = [];
    }
    if (seq !== this.bansSeq || gameId !== this.gameId() || !this.isGm()) return true;
    if (list) this.bans.set(list);
    this.bansFailed.set(!list && !unauthenticated && !this.bans());
    return list !== null;
  }

  private async load(gameId: number, silent = false): Promise<boolean> {
    if (!silent) this.loadFailed.set(false);
    try {
      this.members.set(await firstValueFrom(this.api.list(gameId)));
      return true;
    } catch (err) {
      if (!silent && toApiError(err).code !== 'UNAUTHENTICATED') this.loadFailed.set(true);
      return false;
    }
  }
}
