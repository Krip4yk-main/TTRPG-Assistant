import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { legalSpans } from './legal-text';

/** Рядок правового тексту з внутрішніми посиланнями. */
@Component({
  selector: 'nri-legal-line',
  imports: [RouterLink],
  templateUrl: './legal-line.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LegalLine {
  readonly line = input.required<string>();
  protected readonly spans = computed(() => legalSpans(this.line()));
}
