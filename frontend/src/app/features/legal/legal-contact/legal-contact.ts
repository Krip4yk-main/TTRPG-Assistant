import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { DEPLOY_ENV, reportTexts } from '../../../shared/tester-report/report-visibility';
import { LEGAL_OWNER } from '../legal-text';

/** Володілець даних і як із ним зв'язатися: email із налаштувань або «Відгук» і «Про проєкт». */
@Component({
  selector: 'nri-legal-contact',
  imports: [RouterLink, TranslatePipe],
  templateUrl: './legal-contact.html',
  styleUrl: './legal-contact.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LegalContact {
  protected readonly owner = LEGAL_OWNER;
  private readonly config = inject(PublicConfigStore);
  protected readonly email = this.config.contactEmail;
  /** Доки налаштування вантажаться, запасного контакту не показуємо. */
  protected readonly known = computed(() => this.config.loaded() || this.config.failed());
  /** Кнопка підвалу: «Відгук» чи «Повідомити». */
  protected readonly reportButton = `${reportTexts(inject(DEPLOY_ENV))}.button`;
}
