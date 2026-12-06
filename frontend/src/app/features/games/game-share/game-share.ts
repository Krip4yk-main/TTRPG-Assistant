import { Clipboard } from '@angular/cdk/clipboard';
import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule, MatMenuTrigger } from '@angular/material/menu';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import type { PublicGameDto } from '@nri/shared';
import { formatWindow } from '../../../core/i18n/dates';

/** Що вийшло з копіюванням: повідомлення показує сторінка. */
export interface GameShareResult {
  copied: boolean;
  url: string;
}

/** Системне меню закрили або воно вже відкрите — повідомляти нічого. */
const QUIET_ERRORS = new Set(['AbortError', 'InvalidStateError']);

/**
 * «Поділитися» опублікованою грою (і гостю): системне меню (`navigator.share`), а де його немає
 * чи воно недоступне — власне меню «Скопіювати посилання» / «Telegram». Текст короткий: назва,
 * система, дата ваншота (у поясі гри, з назвою поясу — читач може бути деінде) чи «кампанія»,
 * вільні місця, якщо гра приймає заявки. Посилання — канонічне (`/games/:id`, як у SEO), без
 * параметрів сторінки.
 */
@Component({
  selector: 'nri-game-share',
  imports: [MatButtonModule, MatIconModule, MatMenuModule, TranslatePipe],
  templateUrl: './game-share.html',
  styleUrl: './game-share.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GameShare {
  readonly game = input.required<PublicGameDto>();
  /** Гра приймає заявки — у тексті є вільні місця. */
  readonly accepting = input(false);
  readonly result = output<GameShareResult>();

  private readonly doc = inject(DOCUMENT);
  private readonly clipboard = inject(Clipboard);
  private readonly translate = inject(TranslateService);
  private readonly injector = inject(Injector);
  private readonly nav = this.doc.defaultView?.navigator;
  private readonly trigger = viewChild(MatMenuTrigger);

  /** Є системне меню (і воно ще не відмовило). */
  protected readonly native = signal(typeof this.nav?.share === 'function');

  protected readonly url = computed(() => `${this.doc.location.origin}/games/${this.game().id}`);
  protected readonly text = computed(() => {
    const g = this.game();
    const t = (key: string, params?: object) => this.translate.instant(key, params) as string;
    const parts = [g.system?.name ?? g.systemOther ?? ''];
    if (g.kind !== 'oneshot') parts.push(t(`games.share.${g.kind}`));
    else if (g.nextSessionAt) {
      parts.push(
        formatWindow(g.nextSessionAt, g.nextSessionWindowMinutes, g.timezone, { showZone: true }),
      );
    }
    if (this.accepting()) {
      parts.push(
        g.freeSlots > 0 ? t('games.share.slots', { count: g.freeSlots }) : t('games.share.noSlots'),
      );
    }
    const details = parts.filter(Boolean).join(' · ');
    return details ? `${g.title} — ${details}` : g.title;
  });
  protected readonly telegramUrl = computed(
    () =>
      `https://t.me/share/url?url=${encodeURIComponent(this.url())}&text=${encodeURIComponent(this.text())}`,
  );

  protected async share(): Promise<void> {
    try {
      await this.nav!.share({ title: this.game().title, text: this.text(), url: this.url() });
    } catch (err) {
      if (QUIET_ERRORS.has((err as { name?: string } | null)?.name ?? '')) return;
      // Системне меню не спрацювало (заборонене політикою тощо) — власне.
      this.native.set(false);
      afterNextRender(() => this.trigger()?.openMenu(), { injector: this.injector });
    }
  }

  protected async copy(): Promise<void> {
    const url = this.url();
    this.result.emit({ copied: await this.writeText(url), url });
  }

  private async writeText(text: string): Promise<boolean> {
    try {
      // Немає Clipboard API (http, старий браузер) — виняток, тож запасний спосіб.
      await this.nav!.clipboard.writeText(text);
      return true;
    } catch {
      return this.clipboard.copy(text);
    }
  }
}
