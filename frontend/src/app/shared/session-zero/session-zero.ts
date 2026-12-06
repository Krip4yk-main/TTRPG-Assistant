import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';

/** Пункти чекліста (ключі `sessionZero.items.<key>`). */
const ITEMS = ['tone', 'often', 'missing', 'expect', 'table', 'leave'] as const;

/**
 * «Сесія нуль» (План 69): необовʼязковий згорнутий чекліст очікувань для майстра — про що
 * домовитись із гравцями до першої сесії. Без полів і збереження: лише підказка.
 */
@Component({
  selector: 'nri-session-zero',
  imports: [MatIconModule, TranslatePipe],
  templateUrl: './session-zero.html',
  styleUrl: './session-zero.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SessionZero {
  protected readonly items = ITEMS;
}
