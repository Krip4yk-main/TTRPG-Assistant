import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  viewChild,
} from '@angular/core';
import { firstLetter } from '../../../../core/text/initials';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { TranslatePipe } from '@ngx-translate/core';
import { ShellController } from '../../../../layout/shell/shell-controller';
import { UserName } from '../../../../shared/user-name/user-name';
import { BrandMark } from '../../../../shared/brand-mark/brand-mark';
import { NotificationBell } from '../../../../features/notifications/notification-bell/notification-bell';
import { RateLink } from '../../../../features/ratings/rate-link/rate-link';
import { SanctionsBanner } from '../../../../features/moderation/sanctions-banner/sanctions-banner';
import { TextAlertsBanner } from '../../../../features/text-alerts/text-alerts-banner/text-alerts-banner';
import { LegalBanner } from '../../../../features/legal/legal-banner/legal-banner';
import { TourOffer } from '../../../../features/tour/tour-offer/tour-offer';
import { AppVersion } from '../../../../shared/app-version/app-version';
import { AvatarFace } from '../../../../shared/avatar-face/avatar-face';
import { ReportMenu } from '../../../../shared/tester-report/report-menu';
import { PublicConfigStore } from '../../../../core/config/public-config.store';
import { SUPPORT_PAGE_URL } from '../../../../core/support/support';
import { TesterReport } from '../../../../shared/tester-report/tester-report';
import { GuestThemeToggle } from '../../../guest-theme-toggle/guest-theme-toggle';
import type { ShellSlot } from '../../../slots';

/**
 * Слот `shell` родини сцени: темна смуга-шапка з неоновим знаком, навігація (активна — з
 * неоновим підкресленням), перемикач виду, дзвіночок, кружок акаунта з неоновим обідком;
 * під сторінкою — стіна дизайну (`.sc-wall`, малюнок — у бандлі дизайну), смуга-підвал.
 * На вузькому екрані навігація ховається в меню. Логіка — `ShellController`.
 */
@Component({
  selector: 'nri-sc-shell',
  imports: [
    AvatarFace,
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
    MatButtonModule,
    MatButtonToggleModule,
    MatIconModule,
    MatMenuModule,
    GuestThemeToggle,
    NotificationBell,
    RateLink,
    SanctionsBanner,
    TextAlertsBanner,
    LegalBanner,
    TourOffer,
    AppVersion,
    TesterReport,
    TranslatePipe,
    UserName,
    BrandMark,
  ],
  templateUrl: './scene-shell.html',
  styleUrl: './scene-shell.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'sc-wall' },
})
export class SceneShell implements ShellSlot {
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
  /** На сайті є клуби (План 84): «Мої клуби» — щоб подати заявку майстром. */
  protected readonly hasClubs = inject(PublicConfigStore).clubs;
  /** «Підтримати» у підвалі — лише коли задано сторінку «Бази» (План 71). */
  protected readonly supportUrl = inject(SUPPORT_PAGE_URL);
  /** Кнопка меню навігації: сюди вертається фокус після діалогу «Відгук». */
  protected readonly navButtonEl = viewChild('navButton', { read: ElementRef });

  /** Літера в кружку акаунта (декор; назва кнопки — «Меню акаунта»). */
  protected readonly initial = computed(() => {
    const nick = this.auth.me()?.nickname?.trim();
    return firstLetter(nick);
  });
}
