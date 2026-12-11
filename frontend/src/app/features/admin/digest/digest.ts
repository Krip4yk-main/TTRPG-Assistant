import { Clipboard } from '@angular/cdk/clipboard';
import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, type OnDestroy, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import type { WeeklyDigestDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AdminApi } from '../../../core/moderation/admin.api';

/** Повідомлення вкладки: ключ i18n. */
interface Message {
  kind: 'error' | 'info';
  key: string;
}

/**
 * Вкладка «Дайджест» (адмін і власник): готовий текст «Відкриті ігри на тиждень» для Telegram-каналу
 * й соцмереж — ті самі ігри, що бачить гість у пошуку, із сесією протягом 7 днів. Посилання — окремим
 * рядком (у соцмережах його кидають першим коментарем). Текст складає сервер на натиск, нічого не
 * публікується само.
 */
@Component({
  selector: 'nri-admin-digest',
  imports: [MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './digest.html',
  styleUrls: ['../admin-list.less', './digest.less'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminDigest implements OnDestroy {
  private readonly api = inject(AdminApi);
  private readonly clipboard = inject(Clipboard);
  private readonly doc = inject(DOCUMENT);

  protected readonly digest = signal<WeeklyDigestDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal<Message | null>(null);
  /** Адреса картинки в пам'яті браузера (`blob:`) і ім'я файлу для завантаження. */
  protected readonly image = signal<{ url: string; file: string } | null>(null);
  protected readonly imageBusy = signal(false);

  private destroyed = false;

  ngOnDestroy(): void {
    this.destroyed = true;
    this.dropImage();
  }

  /** Картинка «Відкриті ігри на тиждень» (до п'яти ігор): прев'ю й «Завантажити». */
  protected async makeImage(): Promise<void> {
    if (this.imageBusy()) return;
    this.imageBusy.set(true);
    this.message.set(null);
    try {
      const blob = await firstValueFrom(this.api.digestImage());
      // Вкладку закрили, поки йшов запит: адресу в пам'яті браузера не створюємо (не було б кому звільнити).
      if (this.destroyed) return;
      this.dropImage();
      const day = new Date().toISOString().slice(0, 10);
      this.image.set({ url: URL.createObjectURL(blob), file: `vidkryti-igry-${day}.png` });
    } catch {
      this.message.set({ kind: 'error', key: 'admin.digest.imageFailed' });
    } finally {
      this.imageBusy.set(false);
    }
  }

  private dropImage(): void {
    const old = this.image();
    if (old) URL.revokeObjectURL(old.url);
    this.image.set(null);
  }

  protected async make(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      this.digest.set(await firstValueFrom(this.api.digest()));
    } catch {
      this.message.set({ kind: 'error', key: 'admin.digest.failed' });
    } finally {
      this.busy.set(false);
    }
  }

  protected async copy(): Promise<void> {
    const text = this.digest()?.text;
    if (!text) return;
    let copied: boolean;
    try {
      // Немає Clipboard API (http, старий браузер) — виняток, тож запасний спосіб.
      await this.doc.defaultView!.navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      copied = this.clipboard.copy(text);
    }
    this.message.set(
      copied
        ? { kind: 'info', key: 'admin.digest.copied' }
        : { kind: 'error', key: 'admin.digest.copyFailed' },
    );
  }
}
