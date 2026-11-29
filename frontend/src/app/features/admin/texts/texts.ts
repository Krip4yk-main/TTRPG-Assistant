import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import type {
  AdminTextAlertDto,
  TextAlertAction,
  TextAlertCategory,
  TextAlertState,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AdminApi } from '../../../core/moderation/admin.api';
import { AdminDatePipe } from '../admin-date.pipe';
import { Paged } from '../paged';
import { highlight, type TextPart } from './highlight';
import { AdminPager } from '../pager/pager';
import { AdminUserRef } from '../user-ref/user-ref';

type Filter = 'open' | 'history';

interface ReasonGroup {
  category: TextAlertCategory;
  words: string;
}

/**
 * Черга «Тексти»: підозрілі ніки й публічні тексти. «Відкриті» — нерозглянуті, «Історія» — решта
 * (позначені, змінені, стерті, про самого переглядача). «Хибна тривога» прибирає попередження і в
 * автора, «Розглянуто» — лише з черги; «Повернути» знімає позначку. Дії скасовні, тож без діалогу.
 */
@Component({
  selector: 'nri-admin-texts',
  imports: [
    RouterLink,
    MatButtonModule,
    MatButtonToggleModule,
    TranslatePipe,
    AdminDatePipe,
    AdminPager,
    AdminUserRef,
  ],
  templateUrl: './texts.html',
  styleUrls: ['../admin-list.less', './texts.less'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminTexts {
  private readonly api = inject(AdminApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly translate = inject(TranslateService);

  protected readonly filters: readonly Filter[] = ['open', 'history'];
  protected readonly filter = signal<Filter>('open');
  protected readonly list = new Paged<AdminTextAlertDto>((cursor) =>
    this.api.textAlerts(this.filter(), cursor),
  );
  /** Результат дії чи відмова (тривогу вже змінили) — ключ i18n. */
  protected readonly notice = signal<string | null>(null);
  protected readonly busyId = signal<number | null>(null);

  constructor() {
    void this.list.reload();
  }

  protected setFilter(f: Filter): void {
    if (f === this.filter()) return;
    this.filter.set(f);
    this.notice.set(null);
    void this.list.reload();
  }

  /** Нерозглянута, але текст змінено чи акаунт стерто, — уже не «Відкрита». */
  protected status(a: AdminTextAlertDto): TextAlertState | 'erased' | 'superseded' {
    if (a.state !== 'open') return a.state;
    if (a.erased) return 'erased';
    return a.supersededAt ? 'superseded' : 'open';
  }

  /** Доступні дії: текст на місці, не стертий і не про самого переглядача. */
  protected actions(a: AdminTextAlertDto): readonly TextAlertAction[] {
    if (a.own || a.erased || a.supersededAt) return [];
    return a.state === 'open' ? ['false_alarm', 'handled'] : ['reopen'];
  }

  /** Причини за категоріями: слова, що спрацювали, — в одному рядку. */
  protected reasons(a: AdminTextAlertDto): ReasonGroup[] {
    const groups = new Map<TextAlertCategory, string[]>();
    for (const r of a.reasons) {
      groups.set(r.category, [...(groups.get(r.category) ?? []), `«${r.match}»`]);
    }
    return [...groups].map(([category, words]) => ({ category, words: words.join(', ') }));
  }

  /** Знімок шматками: слова, що спрацювали, виділено. */
  protected parts(a: AdminTextAlertDto): TextPart[] {
    return highlight(a.text, a.reasons);
  }

  /** «Розглянуто: Опис гри, Ярема» — щоб однакові кнопки карток розрізнялись на слух. */
  protected actionLabel(a: AdminTextAlertDto, action: TextAlertAction): string {
    const what = this.translate.instant(`textAlerts.fields.${a.field}`) as string;
    const name = this.translate.instant(`admin.texts.actions.${action}`) as string;
    return `${name}: ${[what, a.author?.nickname].filter(Boolean).join(', ')}`;
  }

  /** Де видно текст: гра (її тексти й відгуки) або профіль автора. */
  protected contentLink(a: AdminTextAlertDto): { path: (string | number)[]; label: string } | null {
    if (a.game) return { path: ['/games', a.game.id], label: a.game.title };
    if (a.source !== 'nickname' && a.source !== 'profile') return null;
    return a.author?.nickname
      ? { path: ['/users', a.author.publicId], label: a.author.nickname }
      : null;
  }

  protected async decide(a: AdminTextAlertDto, action: TextAlertAction): Promise<void> {
    if (this.busyId() !== null) return;
    this.busyId.set(a.id);
    this.notice.set(null);
    const open = this.filter() === 'open';
    try {
      const saved = await firstValueFrom(this.api.decideTextAlert(a.id, action));
      this.notice.set(`admin.texts.done.${action}`);
      // Відкриту розглянуто — вона вже в історії; повернута лишається тут до перечитування.
      if (open && saved.state !== 'open') this.list.remove(saved);
      else this.list.replace(saved);
    } catch (err) {
      const { code, status } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      this.notice.set(`errors.${code}`);
      // Хтось випередив, текст змінено чи автора стерто — показуємо чинний стан.
      if (status === 404 || status === 409) await this.list.reload();
    } finally {
      this.busyId.set(null);
    }
    this.focusNotice();
  }

  /** Картка чи кнопка зникли — фокус на повідомлення (звідти — далі по списку). */
  private focusNotice(): void {
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>('.notice-area')?.focus(),
      { injector: this.injector },
    );
  }
}
