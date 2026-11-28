import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';

/** Ініціали для заглушки: перші літери до двох слів назви. */
export function sponsorInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((w) => Array.from(w)[0] ?? '');
  return letters.join('').toLocaleUpperCase('uk') || '?';
}

/**
 * Логотип спонсора у фіксованій області (розмір задає батько через `--nri-sponsor-logo-size`):
 * зовнішня картинка за посиланням (`alt` = назва, ліниве завантаження, без referrer). Немає
 * посилання чи картинка не відкрилась — нейтральна заглушка з ініціалами (назва — у `aria-label`).
 */
@Component({
  selector: 'nri-sponsor-logo',
  templateUrl: './sponsor-logo.html',
  styleUrl: './sponsor-logo.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SponsorLogo {
  readonly src = input<string | null | undefined>(null);
  readonly name = input.required<string>();

  /** Картинка не відкрилась; нове посилання (перегляд у формі адмінки) — нова спроба. */
  protected readonly failed = linkedSignal({ source: this.src, computation: () => false });
  protected readonly initials = computed(() => sponsorInitials(this.name()));
  protected readonly showImage = computed(() => !!this.src() && !this.failed());
}
