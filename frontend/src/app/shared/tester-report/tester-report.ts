import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import {
  TESTER_REPORT_THEME_MAX,
  TESTER_REPORT_UA_MAX,
  TESTER_REPORT_URL_MAX,
  stripReportUrlSecrets,
  type TesterReportContext,
} from '@nri/shared';
import { runtimeConfig } from '../../../environments/runtime-config';
import { AuthStore } from '../../core/auth/auth.store';
import { ThemeService } from '../../theming/theme.service';
import { TesterReportDialog, type TesterReportDialogData } from './tester-report-dialog';

/**
 * Кнопка звіту: відкриває діалог. На dev («Повідомити») — для всіх, гостей теж; поза dev
 * («Відгук») — лише для того, хто ввійшов (сервер: 2 на добу). Місць два: `floating` (корінь) —
 * плаває внизу справа на широкому екрані; `footer` (підвал каркаса) — звичайний елемент підвалу
 * до 599.98px. Ширину обидва стежать за одним медіазапитом, тож кнопка в DOM завжди одна.
 * Банер «Тестове середовище» — у лівому нижньому куті, тож не перекриваються.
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
  readonly deployEnv = input<string>(runtimeConfig.deployEnv);
  /** Де стоїть кнопка: плаває (широкий екран) чи в підвалі (вузький). */
  readonly placement = input<'floating' | 'footer'>('floating');

  private readonly dialog = inject(MatDialog);
  private readonly doc = inject(DOCUMENT);
  private readonly auth = inject(AuthStore);
  private readonly theme = inject(ThemeService);

  /** Контекст у момент відкриття: сторінка без секретів, дизайн, вікно, user agent, версія сайту. */
  protected context(): TesterReportContext {
    const win = this.doc.defaultView;
    return {
      url: stripReportUrlSecrets(this.doc.location.href).slice(0, TESTER_REPORT_URL_MAX),
      theme: this.theme.theme().slice(0, TESTER_REPORT_THEME_MAX),
      viewportWidth: Math.max(0, Math.round(win?.innerWidth ?? 0)),
      viewportHeight: Math.max(0, Math.round(win?.innerHeight ?? 0)),
      userAgent: (win?.navigator.userAgent ?? '').slice(0, TESTER_REPORT_UA_MAX),
      version: runtimeConfig.version,
    };
  }

  /** Dev — тестувальницький режим («Повідомити»); інакше — нейтральний «Відгук». */
  protected readonly dev = computed(() => this.deployEnv() === 'dev');
  private readonly media = this.doc.defaultView?.matchMedia?.(REPORT_NARROW_QUERY) ?? null;
  private readonly narrow = signal(!!this.media?.matches);
  protected readonly inFooter = computed(() => this.placement() === 'footer');
  protected readonly visible = computed(
    () => (this.dev() || this.auth.me() !== null) && this.inFooter() === this.narrow(),
  );

  constructor() {
    const destroyRef = inject(DestroyRef);
    const onMedia = (e: MediaQueryListEvent) => this.narrow.set(e.matches);
    this.media?.addEventListener?.('change', onMedia);
    destroyRef.onDestroy(() => this.media?.removeEventListener?.('change', onMedia));

    // Поки видно плаваючу кнопку — клас на <html>: підвали оболонок резервують під неї місце
    // знизу. Кнопка в підвалі стоїть у потоці й резерву не потребує (і класу не чіпає).
    const root = this.doc.documentElement;
    effect((onCleanup) => {
      if (this.inFooter() || !this.visible()) return;
      root.classList.add(RESERVE_CLASS);
      onCleanup(() => root.classList.remove(RESERVE_CLASS));
    });
  }

  protected open(): void {
    if (this.dialog.getDialogById(DIALOG_ID)) return;
    this.dialog.open<TesterReportDialog, TesterReportDialogData, boolean>(TesterReportDialog, {
      id: DIALOG_ID,
      data: {
        context: this.context(),
        publicId: this.auth.me()?.publicId ?? null,
        feedback: !this.dev(),
      },
      width: '480px',
      maxWidth: 'calc(100vw - 32px)',
      autoFocus: 'first-tabbable',
      // Не елемент, а селектор: поки діалог відкритий, кнопка могла перейти в інше місце (ширина).
      restoreFocus: 'button.tester-report',
    });
  }
}

/** Вузький екран: кнопка — в підвалі (та сама межа, що в стилях оболонок). */
export const REPORT_NARROW_QUERY = '(max-width: 599.98px)';

const DIALOG_ID = 'nri-tester-report-dialog';

/** Клас на `<html>`, поки плаваючу кнопку видно (див. `--nri-floating-reserve` у styles.less). */
export const RESERVE_CLASS = 'nri-has-tester-report';
