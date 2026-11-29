import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import type { Subscription } from 'rxjs';
import { TextCheckService } from '../../core/text-alerts/text-check.service';

/** Пауза після введення до перевірки, мс. */
export const TEXT_CHECK_DELAY_MS = 1500;

/**
 * М'яке попередження під полем: текст схожий на російську. Перевіряє сервер, коли людина
 * перестала вводити (початкове значення — ні), і нічого не блокує; збій чи ліміт — без
 * попередження. «Закрити» — для цього тексту, фокус — у поле цього ж блоку. Для особистого
 * тексту (`private`) пояснюємо, що попередження бачить лише автор.
 */
@Component({
  selector: 'nri-text-check',
  imports: [MatButtonModule, TranslatePipe],
  templateUrl: './text-check.html',
  styleUrl: './text-check.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.empty]': '!shown()' },
})
export class TextCheck {
  private readonly service = inject(TextCheckService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly text = input.required<string>();
  readonly scope = input<'public' | 'private'>('private');

  private readonly trimmed = computed(() => this.text().trim());
  /** Останній перевірений підозрілий текст. */
  private readonly suspect = signal<string | null>(null);
  /** Попередження — лише про текст, що зараз у полі: після правки чекає нової перевірки. */
  protected readonly shown = computed(() => this.suspect() === this.trimmed());

  private timer: ReturnType<typeof setTimeout> | null = null;
  private request: Subscription | null = null;

  constructor() {
    let last: string | null = null;
    effect(() => {
      const text = this.trimmed();
      untracked(() => {
        if (text === last) return;
        const initial = last === null;
        last = text;
        if (!initial) this.schedule(text);
      });
    });
    inject(DestroyRef).onDestroy(() => this.cancel());
  }

  protected close(): void {
    this.service.close(this.trimmed());
    this.suspect.set(null);
    // Кнопка зникає — фокус на поле, під яким вона стояла.
    this.host.nativeElement.parentElement
      ?.querySelector<HTMLElement>('textarea, input')
      ?.focus({ preventScroll: true });
  }

  private schedule(text: string): void {
    this.cancel();
    this.suspect.set(null);
    if (text) this.timer = setTimeout(() => this.run(text), TEXT_CHECK_DELAY_MS);
  }

  private run(text: string): void {
    this.timer = null;
    if (this.service.isClosed(text)) return;
    this.request = this.service.check(text).subscribe((suspect) => {
      if (suspect) this.suspect.set(text);
    });
  }

  /** Скасовує відкладену перевірку й запит, що ще триває (відповідь уже застаріла). */
  private cancel(): void {
    this.request?.unsubscribe();
    this.request = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
