import { DOCUMENT } from '@angular/common';
import type { Injector } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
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

const DIALOG_ID = 'nri-tester-report-dialog';
/** Кнопка чинної ширини: плаваюча або в підвалі. */
export const REPORT_BUTTON = 'button.tester-report';

/** Контекст у момент відкриття: сторінка без секретів, дизайн, вікно, user agent, версія сайту. */
function reportContext(injector: Injector): TesterReportContext {
  const doc = injector.get(DOCUMENT);
  const win = doc.defaultView;
  return {
    url: stripReportUrlSecrets(doc.location.href).slice(0, TESTER_REPORT_URL_MAX),
    theme: injector.get(ThemeService).theme().slice(0, TESTER_REPORT_THEME_MAX),
    viewportWidth: Math.max(0, Math.round(win?.innerWidth ?? 0)),
    viewportHeight: Math.max(0, Math.round(win?.innerHeight ?? 0)),
    userAgent: (win?.navigator.userAgent ?? '').slice(0, TESTER_REPORT_UA_MAX),
    version: runtimeConfig.version,
  };
}

/** Діалог звіту (завжди один). Фокус потім — на `restoreFocus`, а якщо його не видно — на кнопку. */
export function openTesterReport(
  injector: Injector,
  deployEnv: string,
  restoreFocus: string | HTMLElement,
): void {
  const dialog = injector.get(MatDialog);
  if (dialog.getDialogById(DIALOG_ID)) return;
  const doc = injector.get(DOCUMENT);
  const ref = dialog.open<TesterReportDialog, TesterReportDialogData, boolean>(TesterReportDialog, {
    id: DIALOG_ID,
    data: {
      context: reportContext(injector),
      publicId: injector.get(AuthStore).me()?.publicId ?? null,
      feedback: deployEnv !== 'dev',
    },
    width: '480px',
    maxWidth: 'calc(100vw - 32px)',
    autoFocus: 'first-tabbable',
    restoreFocus,
  });
  ref.afterClosed().subscribe(() => {
    if (doc.activeElement === doc.body) doc.querySelector<HTMLElement>(REPORT_BUTTON)?.focus();
  });
}
