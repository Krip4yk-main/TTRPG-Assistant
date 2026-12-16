import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { ShellController } from '../../../layout/shell/shell-controller';
import { NotificationBell } from '../../../features/notifications/notification-bell/notification-bell';
import { RateLink } from '../../../features/ratings/rate-link/rate-link';
import { SanctionsBanner } from '../../../features/moderation/sanctions-banner/sanctions-banner';
import { TextAlertsBanner } from '../../../features/text-alerts/text-alerts-banner/text-alerts-banner';
import { LegalBanner } from '../../../features/legal/legal-banner/legal-banner';
import { TourOffer } from '../../../features/tour/tour-offer/tour-offer';
import { AppVersion } from '../../../shared/app-version/app-version';
import { ReportMenu } from '../../../shared/tester-report/report-menu';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { SUPPORT_PAGE_URL } from '../../../core/support/support';
import { TesterReport } from '../../../shared/tester-report/tester-report';
import { BrandMark } from '../../../shared/brand-mark/brand-mark';
import type { ShellSlot } from '../../slots';

/**
 * Резервний каркас (чанк дизайну ще вантажиться або не завантажився): ті самі посилання й
 * дії, що в дизайнах, але простою розміткою без Material-тулбара й декору.
 */
@Component({
  selector: 'nri-fallback-shell',
  imports: [
    RouterLink,
    RouterOutlet,
    TranslatePipe,
    NotificationBell,
    RateLink,
    SanctionsBanner,
    TextAlertsBanner,
    LegalBanner,
    TourOffer,
    AppVersion,
    TesterReport,
    BrandMark,
  ],
  templateUrl: './fallback-shell.html',
  styleUrl: './fallback-shell.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FallbackShell implements ShellSlot {
  protected readonly shell = inject(ShellController);
  protected readonly auth = this.shell.auth;
  protected readonly viewMode = this.shell.viewMode;
  protected readonly report = inject(ReportMenu);
  /** Посилання на Telegram-канал нових ігор; немає — посилання в підвалі немає. */
  protected readonly channelUrl = inject(PublicConfigStore).gamesChannelUrl;
  /** Посилання «Партнери» — лише коли є партнери на сайті (План 82). */
  protected readonly hasPartners = inject(PublicConfigStore).partners;
  /** Посилання «Ігротеки» — лише коли вони є (План 85). */
  protected readonly hasEvents = inject(PublicConfigStore).events;
  protected readonly hasPoster = inject(PublicConfigStore).poster;
  /** «Підтримати» у підвалі — лише коли задано сторінку «Бази» (План 71). */
  protected readonly supportUrl = inject(SUPPORT_PAGE_URL);
}
