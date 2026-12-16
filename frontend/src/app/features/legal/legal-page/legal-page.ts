import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { AcceptedLegalDoc } from '@nri/shared';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { fromIsoDate } from '../../../core/i18n/dates';
import { LegalContact } from '../legal-contact/legal-contact';
import { LegalLine } from '../legal-line';
import type { LegalBlock, LegalText } from '../legal-text';
import { PRIVACY_TEXT } from '../privacy.uk';
import { TERMS_TEXT } from '../terms.uk';

const TEXTS: Record<AcceptedLegalDoc, LegalText> = { privacy: PRIVACY_TEXT, terms: TERMS_TEXT };

/** Блок у вигляді для шаблону; перший рядок таблиці — заголовки. */
function viewOf(b: LegalBlock) {
  if (b === 'contact') return { kind: 'contact' as const };
  if ('p' in b) return { kind: 'p' as const, text: b.p };
  if ('ul' in b) return { kind: 'ul' as const, items: b.ul };
  return { kind: 'table' as const, head: b.table[0]!, rows: b.table.slice(1) };
}

/** «Політика конфіденційності» чи «Умови користування» (`data.doc` маршруту). */
@Component({
  selector: 'nri-legal-page',
  imports: [LegalContact, LegalLine, RouterLink, TranslatePipe],
  templateUrl: './legal-page.html',
  styleUrl: './legal-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Друк: каркас сайту ховається (styles/_print.less).
  host: { class: 'nri-legal-page' },
})
export class LegalPage {
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly fragment = toSignal(inject(ActivatedRoute).fragment, { initialValue: null });

  readonly doc = input.required<AcceptedLegalDoc>();

  protected readonly text = computed(() => TEXTS[this.doc()]);
  protected readonly other = computed(() => (this.doc() === 'privacy' ? 'terms' : 'privacy'));
  protected readonly date = computed(() =>
    new Intl.DateTimeFormat('uk-UA', { dateStyle: 'long' }).format(
      fromIsoDate(this.text().version),
    ),
  );
  private readonly config = inject(PublicConfigStore);
  protected readonly sections = computed(() => {
    const on = {
      sponsorBlock: this.config.sponsorBlock(),
      tables: this.config.venues() || this.config.events(),
      gameExchange: this.config.gameExchange(),
    };
    return this.text().sections.map((s) => ({
      ...s,
      blocks: s.blocks
        .filter((b) => typeof b === 'string' || !('when' in b) || !b.when || on[b.when])
        .map(viewOf),
    }));
  });

  constructor() {
    // Якір — до розділу; без якоря довга сторінка починається згори («Назад» відновлює браузер).
    effect(() => {
      const id = this.fragment();
      const { trigger } =
        untracked(
          () => this.router.currentNavigation() ?? this.router.lastSuccessfulNavigation(),
        ) ?? {};
      afterNextRender(() => this.goTo(id, trigger === 'popstate'), { injector: this.injector });
    });
  }

  private goTo(id: string | null, back: boolean): void {
    const target = id ? this.document.getElementById(`legal-${id}`) : null;
    if (!target) {
      if (!back) this.document.defaultView?.scrollTo(0, 0);
      return;
    }
    target.scrollIntoView({ block: 'start' });
    target.focus({ preventScroll: true });
  }
}
