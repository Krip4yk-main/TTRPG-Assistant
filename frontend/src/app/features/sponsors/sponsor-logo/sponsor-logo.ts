import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { initials } from '../../../core/text/initials';

/** Ініціали для заглушки: перші літери (саме літери, без лапок і знаків) до двох слів назви. */
export function sponsorInitials(name: string): string {
  return initials(name, 2);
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
