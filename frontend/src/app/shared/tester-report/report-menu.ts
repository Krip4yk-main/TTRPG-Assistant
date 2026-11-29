import { Injectable, Injector, computed, inject } from '@angular/core';
import { AuthStore } from '../../core/auth/auth.store';
import { DEPLOY_ENV, canReport, reportNarrow, reportTexts } from './report-visibility';

/**
 * Пункт «Відгук» (на dev — «Повідомити») у меню каркасів на вузькому екрані: нескінченна стрічка
 * пошуку ховає підвал. Правила видимості — як у кнопки (`TesterReport`). Легкий (без діалогу): той
 * вантажиться окремим чанком лише на вимогу.
 */
@Injectable({ providedIn: 'root' })
export class ReportMenu {
  private readonly auth = inject(AuthStore);
  private readonly injector = inject(Injector);
  private readonly deployEnv = inject(DEPLOY_ENV);
  private readonly narrow = reportNarrow();

  readonly visible = computed(
    () => this.narrow() && canReport(this.deployEnv, this.auth.me() !== null),
  );
  readonly texts = reportTexts(this.deployEnv);

  /** `trigger` — куди повернути фокус: сам пункт меню на той час уже закрито. */
  async open(trigger: HTMLElement): Promise<void> {
    const { openTesterReport } = await import('./open-tester-report');
    openTesterReport(this.injector, this.deployEnv, trigger);
  }
}
