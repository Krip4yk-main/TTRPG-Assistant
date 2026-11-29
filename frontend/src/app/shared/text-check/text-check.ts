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
  protected readonly shown = computed(() => this.suspect() !== null && this.trimmed() !== '');

  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;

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
    inject(DestroyRef).onDestroy(() => {
      this.seq++;
      this.cancel();
    });
  }

  protected close(): void {
    const checked = this.suspect();
    if (checked !== null) this.service.close(checked);
    this.service.close(this.trimmed());
    this.suspect.set(null);
    // Кнопка зникає — фокус на поле, під яким вона стояла.
    this.host.nativeElement.parentElement
      ?.querySelector<HTMLElement>('textarea, input')
      ?.focus({ preventScroll: true });
  }

  private schedule(text: string): void {
    this.cancel();
    const seq = ++this.seq;
    if (!text) {
      this.suspect.set(null);
      return;
    }
    this.timer = setTimeout(() => void this.run(text, seq), TEXT_CHECK_DELAY_MS);
  }

  private async run(text: string, seq: number): Promise<void> {
    this.timer = null;
    const suspect = !this.service.isClosed(text) && (await this.service.check(text)) === true;
    // Тим часом введено інше (буде своя перевірка), закрито чи поле зникло.
    if (seq === this.seq) this.suspect.set(suspect && !this.service.isClosed(text) ? text : null);
  }

  private cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
