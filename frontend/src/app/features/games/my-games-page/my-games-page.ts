import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ViewModeStore } from '../../../core/view-mode/view-mode.store';
import { MyGames } from '../my-games/my-games';
import { PlayerGames } from '../player-games/player-games';

/** «Мої ігри» за видом: майстер — ігри, які веде; гравець — ігри, де він учасник. */
@Component({
  selector: 'nri-my-games-page',
  imports: [MyGames, PlayerGames],
  templateUrl: './my-games-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MyGamesPage {
  protected readonly mode = inject(ViewModeStore).mode;
}
