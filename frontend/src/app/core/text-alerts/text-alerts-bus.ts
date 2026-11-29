import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

/**
 * «Публічний текст збережено»: сторінки лише повідомляють, а перечитує попередження сховище
 * смуги (`MyTextAlertsStore`), якщо воно вже є. Так форми не тягнуть за собою зайвий запит.
 */
@Injectable({ providedIn: 'root' })
export class TextAlertsBus {
  private readonly saved = new Subject<void>();
  readonly saved$ = this.saved.asObservable();

  notifySaved(): void {
    this.saved.next();
  }
}
