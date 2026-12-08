import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';

/** Розділи сторінки: ключ перекладу й іконка. */
interface Section {
  key: string;
  icon: string;
  /** Пункти списку під текстом (ключі `firstGame.<key>.<пункт>`). */
  list?: readonly string[];
  /** Згорнуто: розгортає заголовок. */
  more?: boolean;
}

const SECTIONS: readonly Section[] = [
  { key: 'what', icon: 'auto_stories' },
  { key: 'bring', icon: 'backpack', list: ['online', 'offline', 'character'] },
  { key: 'length', icon: 'schedule' },
  { key: 'apply', icon: 'how_to_reg' },
  { key: 'gm', icon: 'record_voice_over' },
  { key: 'etiquette', icon: 'handshake', list: ['time', 'share', 'ask', 'mic'] },
  { key: 'sessionZero', icon: 'forum', more: true },
  { key: 'stop', icon: 'front_hand', list: ['xCard', 'lines', 'leave'] },
];

/**
 * «Як проходить перша гра» (План 69; План 73 — розділ сторінки «Новачку», `/newcomers/first-game`):
 * що відбувається, що взяти, скільки триває, як записатися, що робить майстер, як поводитись,
 * сесія нуль, як сказати «стоп». Посилання з добірки «Для новачків», профілю майстра
 * «Радий новачкам» і навчання.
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
