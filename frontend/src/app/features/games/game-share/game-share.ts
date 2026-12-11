import { Clipboard } from '@angular/cdk/clipboard';
import { HttpClient } from '@angular/common/http';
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
import { firstValueFrom } from 'rxjs';
import { formatWindow } from '../../../core/i18n/dates';

/** Що вийшло з копіюванням (чи з картинкою для сторіз): повідомлення показує сторінка. */
export type GameShareResult =
  { copied: boolean; url: string } | { storyFailed: true } | { announcement: boolean };

/** Системне меню закрили або воно вже відкрите — повідомляти нічого. */
const QUIET_ERRORS = new Set(['AbortError', 'InvalidStateError']);

/**
 * «Поділитися» опублікованою грою (і гостю): системне меню (`navigator.share`), а де його немає
 * чи воно недоступне — власне меню «Скопіювати посилання» / «Telegram». Текст короткий: назва,
 * система, дата ваншота (у поясі гри, з назвою поясу — читач може бути деінде) чи «кампанія»,
 * вільні місця, якщо гра приймає заявки. Посилання — канонічне (`/games/:id`, як у SEO), без
 * параметрів сторінки.
 *
 * «Картинка для сторіз» (гра, що приймає заявки, без вікової позначки): вертикальна картинка 1080×1920
 * з сервера; де системне меню вміє ділитися файлами (телефон) — одразу в нього, інакше — завантаження.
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
  private readonly http = inject(HttpClient);
  private readonly nav = this.doc.defaultView?.navigator;
  private readonly trigger = viewChild(MatMenuTrigger);

  /** Є системне меню (і воно ще не відмовило). */
  protected readonly native = signal(typeof this.nav?.share === 'function');

  /** Картинка для сторіз є лише в гри, яку бачить гість і яка набирає. */
  protected readonly story = computed(() => this.accepting() && this.game().ageRating === 'none');
  protected readonly storyBusy = signal(false);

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
  /**
   * Готове оголошення для наборів у спільнотах (ІНРІУМ, Discord, чати клубів): назва, система й
   * місце, коли, місця, «Для новачків», ціна й посилання з міткою джерела.
   */
  protected readonly announcement = computed(() => {
    const g = this.game();
    const t = (key: string, params?: object) => this.translate.instant(key, params) as string;
    const place =
      g.format === 'online'
        ? t('games.share.announce.online')
        : [t('games.share.announce.offline'), g.city].filter(Boolean).join(', ');
    const when =
      g.kind === 'oneshot'
        ? g.nextSessionAt
          ? formatWindow(g.nextSessionAt, g.nextSessionWindowMinutes, g.timezone, {
              showZone: true,
            })
          : null
        : [
            t(`games.share.announce.${g.kind}`),
            g.nextSessionAt
              ? t('games.share.announce.next', {
                  when: formatWindow(g.nextSessionAt, g.nextSessionWindowMinutes, g.timezone, {
                    showZone: true,
                  }),
                })
              : null,
          ]
            .filter(Boolean)
            .join(', ');
    const lines = [
      g.title,
      [g.system?.name ?? g.systemOther, place].filter(Boolean).join(' · '),
      when,
      t('games.share.announce.slots', { free: g.freeSlots, max: g.maxPlayers }),
      g.experience === 'beginner' ? t('games.share.announce.newcomers') : null,
      g.priceUah
        ? t('games.share.announce.price', { price: g.priceUah })
        : t('games.share.announce.free'),
      '',
      t('games.share.announce.link', { url: `${this.url()}?utm_source=announce` }),
    ];
    return lines.filter((l): l is string => l !== null).join('\n');
  });

  protected async copyAnnouncement(): Promise<void> {
    this.result.emit({ announcement: await this.writeText(this.announcement()) });
  }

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

  /**
   * Картинка вже завантажена, але браузер не дав поділитися нею одразу (дозвіл від натиску минув,
   * поки йшов запит; Safari суворий) — наступний натиск ділиться нею без запиту.
   */
  protected readonly storyReady = signal<File | null>(null);

  protected async shareStory(): Promise<void> {
    const ready = this.storyReady();
    if (ready) {
      await this.shareFile(ready);
      return;
    }
    if (this.storyBusy()) return;
    this.storyBusy.set(true);
    const id = this.game().id;
    try {
      const blob = await firstValueFrom(
        this.http.get(`/api/og/games/${id}/story.png`, { responseType: 'blob' }),
      );
      const file = new File([blob], `nri-game-${id}.png`, { type: 'image/png' });
      if (this.nav?.canShare?.({ files: [file] })) {
        await this.shareFile(file);
        return;
      }
      this.download(file, file.name);
    } catch {
      this.result.emit({ storyFailed: true });
    } finally {
      this.storyBusy.set(false);
    }
  }

  /** Системне меню з файлом; не дозволено без натиску — чекаємо другого; інша відмова — завантаження. */
  private async shareFile(file: File): Promise<void> {
    try {
      await this.nav!.share({ files: [file], title: this.game().title });
      this.storyReady.set(null);
    } catch (err) {
      const name = (err as { name?: string } | null)?.name ?? '';
      if (QUIET_ERRORS.has(name)) return;
      if (name === 'NotAllowedError' && !this.storyReady()) {
        this.storyReady.set(file);
        return;
      }
      this.storyReady.set(null);
      this.download(file, file.name);
    }
  }

  private download(blob: Blob, name: string): void {
    const href = URL.createObjectURL(blob);
    const a = this.doc.createElement('a');
    a.href = href;
    a.download = name;
    a.click();
    // Посилання з пам'яті браузера звільняємо, коли завантаження вже почалося.
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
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
