import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { PublicConfigStore } from '../../core/config/public-config.store';
import { SUPPORT_PAGE_URL } from '../../core/support/support';
import { runtimeConfig } from '../../../environments/runtime-config';

/** Сторінки проєкту в соцмережах; Telegram-канал — окремо, з налаштувань сервера. */
const SOCIAL_LINKS = [
  { name: 'Instagram', href: 'https://www.instagram.com/ttrpg_assistant' },
  { name: 'Threads', href: 'https://www.threads.com/@ttrpg_assistant' },
  { name: 'TikTok', href: 'https://www.tiktok.com/@ttrpg_assistant' },
  { name: 'YouTube', href: 'https://www.youtube.com/@ttrpg_assistant' },
] as const;

/** Публічні контакти автора. `label` — відображуваний текст, `href` — посилання. */
const AUTHOR_LINKS = [
  { key: 'about.author.github', label: 'Krip4yk-main', href: 'https://github.com/Krip4yk-main' },
  {
    key: 'about.author.email',
    label: 'krip4yk.main@gmail.com',
    href: 'mailto:krip4yk.main@gmail.com',
  },
  { key: 'about.author.telegram', label: '@krip4yk', href: 'https://t.me/krip4yk' },
  {
    key: 'about.author.linkedin',
    label: 'Viacheslav Mykhalchenko',
    href: 'https://www.linkedin.com/in/viacheslav-mykhalchenko-752042171/',
  },
] as const;

@Component({
  selector: 'nri-about',
  imports: [RouterLink, TranslatePipe],
  templateUrl: './about.html',
  styleUrl: './about.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class About {
  protected readonly socialLinks = SOCIAL_LINKS;
  protected readonly authorLinks = AUTHOR_LINKS;
  protected readonly version = runtimeConfig.version;
  protected readonly channelUrl = inject(PublicConfigStore).gamesChannelUrl;
  protected readonly supportUrl = inject(SUPPORT_PAGE_URL);
}
