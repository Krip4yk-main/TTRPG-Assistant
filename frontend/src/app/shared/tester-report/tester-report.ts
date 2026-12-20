import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  computed,
  effect,
  inject,
  input,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { AuthStore } from '../../core/auth/auth.store';
import { REPORT_BUTTON, openTesterReport } from './open-tester-report';
import { DEPLOY_ENV, canReport, reportNarrow, reportTexts } from './report-visibility';

/**
 * Кнопка звіту: відкриває діалог. На dev («Повідомити») — для всіх, гостей теж; поза dev
 * («Відгук») — лише для того, хто ввійшов (сервер: 100 на годину). Місць два: `floating` (корінь) —
 * плаває внизу справа на широкому екрані; `footer` (підвал каркаса) — дія в рядку посилань підвалу
 * до 599.98px. Ширину обидва стежать за одним медіазапитом, тож кнопка в DOM завжди одна. Пункт
 * меню вузького екрана — `ReportMenu`.
 */
@Component({
  selector: 'nri-tester-report',
  imports: [MatIconModule, TranslatePipe],
  templateUrl: './tester-report.html',
  styleUrl: './tester-report.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TesterReport {
  /** Середовище розгортання (за замовчуванням — з конфігу збірки). */
  readonly deployEnv = input<string>(inject(DEPLOY_ENV));
  /** Де стоїть кнопка: плаває (широкий екран) чи в підвалі (вузький). */
  readonly placement = input<'floating' | 'footer'>('floating');

  private readonly injector = inject(Injector);
  private readonly auth = inject(AuthStore);

  protected readonly texts = computed(() => reportTexts(this.deployEnv()));
  private readonly narrow = reportNarrow();
  protected readonly inFooter = computed(() => this.placement() === 'footer');
  protected readonly visible = computed(
    () => canReport(this.deployEnv(), this.auth.me() !== null) && this.inFooter() === this.narrow(),
  );

  constructor() {
    // Поки видно плаваючу кнопку — клас на <html>: підвал резервує під неї місце (_footer.less).
    // Кнопка в підвалі стоїть у потоці й резерву не потребує (і класу не чіпає).
    const root = inject(DOCUMENT).documentElement;
    effect((onCleanup) => {
      if (this.inFooter() || !this.visible()) return;
      root.classList.add(RESERVE_CLASS);
      onCleanup(() => root.classList.remove(RESERVE_CLASS));
    });
  }

  protected open(): void {
    // Не елемент, а селектор: поки діалог відкритий, кнопка могла перейти в інше місце (ширина).
    openTesterReport(this.injector, this.deployEnv(), REPORT_BUTTON);
  }
}

/** Клас на `<html>`, поки плаваючу кнопку видно (див. styles/_footer.less). */
export const RESERVE_CLASS = 'nri-has-tester-report';
