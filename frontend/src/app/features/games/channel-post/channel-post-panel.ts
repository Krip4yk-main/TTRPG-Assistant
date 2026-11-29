import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { channelPostView, type ChannelPostGame } from './channel-post-view';

/** Стан допису гри в Telegram-каналі — лише майстру; на закритій грі — «Прибрати з каналу». */
@Component({
  selector: 'nri-channel-post',
  imports: [MatButtonModule, TranslatePipe],
  templateUrl: './channel-post-panel.html',
  styleUrl: './channel-post-panel.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChannelPostPanel {
  private readonly config = inject(PublicConfigStore);

  readonly game = input.required<ChannelPostGame>();
  readonly accepting = input(false);
  readonly busy = input(false);
  readonly removePost = output();

  protected readonly view = computed(() =>
    channelPostView(this.game(), {
      accepting: this.accepting(),
      channelEnabled: this.config.loaded() ? this.config.gamesChannelEnabled() : null,
      channelUrl: this.config.gamesChannelUrl(),
    }),
  );

  constructor() {
    // Старт міг не дочекатися налаштувань — ще одна спроба.
    void this.config.ensureLoaded();
  }
}
