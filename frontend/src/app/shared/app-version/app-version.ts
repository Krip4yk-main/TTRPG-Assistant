import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { runtimeConfig } from '../../../environments/runtime-config';

/**
 * Версія сервісу в підвалі каркасів (`v0.31.4-beta`, приглушено) — в одному рядку з «©».
 */
@Component({
  selector: 'nri-app-version',
  imports: [TranslatePipe],
  templateUrl: './app-version.html',
  styleUrl: './app-version.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppVersion {
  /** Версія (за замовчуванням — з конфігу збірки). */
  readonly version = input<string>(runtimeConfig.version);
}
