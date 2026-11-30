import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckbox, MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslatePipe } from '@ngx-translate/core';
import { APPLICATION_CONSTRAINT_MAX, APPLICATION_CONSTRAINTS_MAX, LEGAL_DOCS } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AuthApi } from '../../../core/auth/auth.api';
import { AuthStore } from '../../../core/auth/auth.store';
import { trackUnsaved } from '../../../core/unsaved/unsaved-changes';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';

/** Рядки поля → унікальні непорожні межі (по одній на рядок). */
export function parseLimits(text: string): string[] {
  return [
    ...new Set(
      text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * Згорнутий блок «Мої межі (бачите лише ви)» у профілі: приватні нотатки, які можна
 * одним кліком підставити в заявку. Розгорнутий лише якщо вже має вміст. Ніде не показується іншим.
 * Зберігаються за явною згодою (План 38); відкликання видаляє їх.
 */
@Component({
  selector: 'nri-my-limits',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    TranslatePipe,
  ],
  templateUrl: './my-limits.html',
  styleUrl: './my-limits.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MyLimits {
  private readonly api = inject(AuthApi);
  private readonly auth = inject(AuthStore);
  private readonly dialog = inject(MatDialog);
  private readonly box = viewChild(MatCheckbox);
  private readonly statusEl = viewChild.required<ElementRef<HTMLElement>>('statusEl');

  protected readonly max = APPLICATION_CONSTRAINTS_MAX;
  protected readonly maxLen = APPLICATION_CONSTRAINT_MAX;
  private readonly initial = this.auth.me()?.myLimits ?? [];
  protected readonly open = this.initial.length > 0;
  protected readonly control = new FormControl(this.initial.join('\n'), { nonNullable: true });
  protected readonly saving = signal(false);
  protected readonly status = signal<
    'saved' | 'withdrawn' | 'deleted' | 'error' | 'invalid' | 'consent' | null
  >(null);

  protected readonly consent = new FormControl(false, { nonNullable: true });
  /** Сервер відповів, що згоди немає (відкликано деінде). */
  private readonly lost = signal(false);
  /** Чинна згода; `null` — старий бекенд згоди не знає. */
  protected readonly given = computed(() =>
    this.lost() ? false : (this.auth.me()?.limitsConsent ?? null),
  );
  /** Межі, збережені до появи згоди. */
  protected readonly old = computed(
    () => this.given() === false && (this.auth.me()?.myLimits.length ?? 0) > 0,
  );

  constructor() {
    trackUnsaved(
      () =>
        parseLimits(this.control.value).join('\n') !== (this.auth.me()?.myLimits ?? []).join('\n'),
    );
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    const limits = parseLimits(this.control.value);
    if (limits.length > this.max || limits.some((l) => l.length > this.maxLen)) {
      this.status.set('invalid');
      return;
    }
    // Очистити поле — те саме, що відкликати згоду: з тим самим підтвердженням.
    if (limits.length === 0 && (this.given() || this.old())) return this.withdraw();
    const needsConsent = limits.length > 0 && this.given() === false;
    if (needsConsent && !this.consent.value) {
      this.status.set('consent');
      this.box()?.focus();
      return;
    }
    await this.send(limits, 'saved', needsConsent ? LEGAL_DOCS.limits : undefined);
  }

  /** Відкликання: межі видаляються разом зі згодою. */
  protected async withdraw(): Promise<void> {
    if (this.saving()) return;
    // Межі, збережені до появи згоди, просто видаляються.
    const given = this.given();
    const data: ConfirmDialogData = {
      title: `myLimits.consent.${given ? 'withdrawTitle' : 'deleteTitle'}`,
      text: 'myLimits.consent.withdrawText',
      confirm: `myLimits.consent.${given ? 'withdraw' : 'delete'}`,
      danger: true,
    };
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data,
      maxWidth: 'min(480px, calc(100vw - 32px))',
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return;
    await this.send([], given ? 'withdrawn' : 'deleted');
    if (this.status() === 'error') return;
    // Кнопка зникла — фокус на підсумок.
    this.statusEl().nativeElement.focus();
  }

  private async send(
    limits: string[],
    done: 'saved' | 'withdrawn' | 'deleted',
    consent?: string,
  ): Promise<void> {
    this.saving.set(true);
    this.status.set(null);
    try {
      const me = await firstValueFrom(this.api.changeMyLimits(limits, consent));
      this.auth.setMe(me);
      this.control.setValue(me.myLimits.join('\n'));
      this.lost.set(false);
      this.consent.reset();
      this.status.set(done);
    } catch (err) {
      const lost = toApiError(err).code === 'LIMITS_CONSENT_REQUIRED';
      if (lost) this.lost.set(true);
      this.status.set(lost ? 'consent' : 'error');
    } finally {
      this.saving.set(false);
    }
  }
}
