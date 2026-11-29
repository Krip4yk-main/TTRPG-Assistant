import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { runtimeConfig } from '../../../environments/runtime-config';

/**
 * Версія сервісу в кутку підвалу оболонок (`v0.31.4-beta`, приглушено). Широкий екран — праворуч у
 * рядку підвалу, вузький — його останній рядок, теж праворуч: ліворуч на dev висить плашка
 * середовища, а місце під плаваючу кнопку «Відгук» підвал резервує сам.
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
