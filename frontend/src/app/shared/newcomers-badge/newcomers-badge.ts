import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';

/** Позначка майстра «Радий новачкам» (План 69): профіль і сторінка гри. */
@Component({
  selector: 'nri-newcomers-badge',
  imports: [MatIconModule, TranslatePipe],
  templateUrl: './newcomers-badge.html',
  styleUrl: './newcomers-badge.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewcomersBadge {}
