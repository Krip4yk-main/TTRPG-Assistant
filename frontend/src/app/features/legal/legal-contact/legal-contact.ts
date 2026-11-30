import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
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
  protected readonly email = inject(PublicConfigStore).contactEmail;
  /** Кнопка підвалу: «Відгук» чи «Повідомити». */
  protected readonly reportButton = `${reportTexts(inject(DEPLOY_ENV))}.button`;
}
