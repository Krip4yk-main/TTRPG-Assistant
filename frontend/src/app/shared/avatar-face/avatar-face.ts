import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';

/**
 * Вміст кружка людини (декор): аватар, а без нього чи коли він не завантажився — літера ніку або
 * значок. Розмір, форма й обідок — у кружка, що його містить.
 */
@Component({
  selector: 'nri-avatar-face',
  imports: [MatIconModule],
  templateUrl: './avatar-face.html',
  styleUrl: './avatar-face.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
})
export class AvatarFace {
  readonly url = input<string | null | undefined>(null);
  /** Літера замість аватара; `null` — значок. */
  readonly letter = input<string | null>(null);

  protected readonly broken = signal<string | null>(null);
}
