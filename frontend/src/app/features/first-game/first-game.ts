import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';

/** Розділи сторінки: ключ перекладу й іконка. */
const SECTIONS = [
  { key: 'what', icon: 'auto_stories' },
  { key: 'bring', icon: 'backpack' },
  { key: 'length', icon: 'schedule' },
  { key: 'gm', icon: 'record_voice_over' },
  { key: 'stop', icon: 'front_hand' },
] as const;

/**
 * «Як проходить перша гра» (План 69): статична сторінка для новачків — що це, що взяти, скільки
 * триває, що робить майстер, як сказати «стоп». Посилання з добірки «Для новачків», профілю
 * майстра «Радий новачкам» і навчання.
 */
@Component({
  selector: 'nri-first-game',
  imports: [RouterLink, MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './first-game.html',
  styleUrl: './first-game.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FirstGame {
  protected readonly sections = SECTIONS;
}
