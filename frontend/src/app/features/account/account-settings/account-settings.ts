import {
  ChangeDetectionStrategy,
  Component,
  type WritableSignal,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { TapTooltip } from '../../../shared/tap-tooltip/tap-tooltip';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';
import { GamesApi } from '../../../core/games/games.api';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  MIN_REGISTRATION_AGE,
  changeNicknameSchema,
  changeTimezoneSchema,
  isBlockedTimezone,
  normalizeTimezone,
  type CalendarSettingsDto,
  type ErrorCode,
  type IdentityProvider,
  VIEW_MODES,
  type ViewMode,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { isErrorCode, toApiError } from '../../../core/api/api-error';
import { AuthApi } from '../../../core/auth/auth.api';
import { AuthStore } from '../../../core/auth/auth.store';
import { CalendarApi } from '../../../core/calendar/calendar.api';
import {
  browserTimeZone,
  differentZones,
  fromIsoDate,
  provideUkDates,
  toIsoDate,
} from '../../../core/i18n/dates';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { SocketService } from '../../../core/realtime/socket.service';
import {
  eagerErrorState,
  minAgeValidatorFor,
  nicknameValidator,
  timezoneValidator,
} from '../../../shared/forms/profile-validators';
import { TimezoneField } from '../../../shared/forms/timezone-field/timezone-field';
import { TextAlertsBus } from '../../../core/text-alerts/text-alerts-bus';
import { trackUnsaved } from '../../../core/unsaved/unsaved-changes';
import { focusFieldFromFragment } from '../../../core/text-alerts/focus-field';
import { TextAlertsList } from '../../text-alerts/text-alerts-list/text-alerts-list';
import { UserName } from '../../../shared/user-name/user-name';
import { confirmDeleteAccount, confirmEraseAccount } from '../account-dialogs';
import { ThemePicker } from '../theme-picker/theme-picker';
import { TourSettings } from '../../tour/tour-settings/tour-settings';
import { TimezoneLabelPipe } from '../../../shared/timezone-label/timezone-label.pipe';
import { PageToc } from '../../../shared/page-toc/page-toc';
import { SupportNudge } from '../../../shared/support-nudge/support-nudge';

/** Коди, для яких є специфічні для профілю тексти (`profile.errors.*`). */
const PROFILE_ERROR_CODES = new Set<ErrorCode>([
  'AGE_TOO_LOW',
  'BIRTH_DATE_COOLDOWN',
  'NICKNAME_TAKEN',
]);

/** Повідомлення секції: ключ i18n + параметри. */
interface Message {
  kind: 'error' | 'info';
  key: string;
  params?: Record<string, string | number>;
}

@Component({
  selector: 'nri-account-settings',
  imports: [
    SupportNudge,
    TimezoneLabelPipe,
    PageToc,
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatDatepickerModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    MatSlideToggleModule,
    TapTooltip,
    MatTooltipModule,
    TimezoneField,
    TranslatePipe,
    TextAlertsList,
    ThemePicker,
    TourSettings,
    UserName,
  ],
  providers: [provideUkDates()],
  templateUrl: './account-settings.html',
  styleUrl: './account-settings.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccountSettings {
  private readonly api = inject(AuthApi);
  private readonly gamesApi = inject(GamesApi);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);
  private readonly translate = inject(TranslateService);
  private readonly calendarApi = inject(CalendarApi);
  private readonly publicConfig = inject(PublicConfigStore);
  private readonly textAlerts = inject(TextAlertsBus);

  /** `?error=CODE` після невдалої прив'язки Google чи Discord. */
  readonly error = input<string>();

  protected readonly exporting = signal(false);
  protected readonly exportError = signal<string | null>(null);

  protected async exportData(): Promise<void> {
    if (this.exporting()) return;
    this.exporting.set(true);
    this.exportError.set(null);
    try {
      const url = URL.createObjectURL(await firstValueFrom(this.api.exportData()));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'nri-my-data.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url));
    } catch (err) {
      // Тіло помилки — Blob: код не прочитати, розрізняємо лише «забагато спроб».
      const status = (err as { status?: number }).status;
      this.exportError.set(status === 429 ? 'errors.RATE_LIMITED' : 'errors.INTERNAL');
    } finally {
      this.exporting.set(false);
    }
  }

  protected readonly me = this.auth.me;
  protected readonly identities = computed(() => this.me()?.identities ?? []);
  protected readonly hasTelegram = computed(() => this.has('telegram'));
  protected readonly hasGoogle = computed(() => this.has('google'));
  protected readonly hasDiscord = computed(() => this.has('discord'));
  /** Відв'язати не можна останній спосіб входу (бекенд відповів би 409 LAST_IDENTITY). */
  protected readonly isLastIdentity = computed(() => this.identities().length <= 1);
  /** Персонал не може відв'язати Telegram (бекенд відповів би 409 TELEGRAM_REQUIRED_FOR_STAFF). */
  protected readonly isStaff = computed(() => {
    const role = this.me()?.role;
    return !!role && role !== 'user';
  });
  /** Власник не може ні видалитись, ні стертись (бекенд відповів би 409 OWNER_CANNOT_DELETE). */
  protected readonly isOwner = computed(() => this.me()?.role === 'owner');
  protected readonly canLinkTelegram = computed(
    () => !!this.publicConfig.telegramBotUsername() && !this.hasTelegram(),
  );
  protected readonly canLinkGoogle = computed(
    () => this.publicConfig.googleLogin() && !this.hasGoogle(),
  );
  protected readonly googleLinkUrl = this.api.googleStartUrl('link', '/account');
  protected readonly canLinkDiscord = computed(
    () => this.publicConfig.discordLogin() && !this.hasDiscord(),
  );
  protected readonly discordLinkUrl = this.api.discordStartUrl('link', '/account');
  protected readonly birthDateIso = computed(() => this.me()?.birthDate ?? null);
  protected readonly minAge = MIN_REGISTRATION_AGE;
  protected readonly maxBirthDate = new Date();
  protected readonly errorState = eagerErrorState;

  protected async retryConfig(): Promise<void> {
    if (this.retrying()) return;
    this.retrying.set(true);
    try {
      await this.publicConfig.ensureLoaded();
    } finally {
      this.retrying.set(false);
    }
  }

  protected readonly configFailed = this.publicConfig.failed;
  protected readonly retrying = signal(false);
  protected readonly busy = signal(false);
  protected readonly identityMessage = signal<Message | null>(null);
  protected readonly telegramPending = signal(false);
  protected readonly nicknameError = signal<string | null>(null);
  protected readonly nicknameSaved = signal(false);
  protected readonly birthDateMessage = signal<Message | null>(null);
  protected readonly birthDateSaved = signal(false);
  protected readonly dangerMessage = signal<Message | null>(null);
  protected readonly timezoneMessage = signal<Message | null>(null);
  protected readonly timezoneSaved = signal(false);
  /** Сесії ігор автоматично займають календар; `null` — налаштування ще не завантажено. */
  protected readonly autoBusy = signal<boolean | null>(null);
  /** Нові ігри майстра — з автоматикою (План 80); `null` — не завантажено чи старий сервер. */
  protected readonly gameAuto = signal<boolean | null>(null);
  protected readonly autoBusyBusy = signal(false);
  protected readonly autoBusyMessage = signal<Message | null>(null);
  /** «Вид за замовчуванням»: показуємо обране одразу, при помилці — повертаємо збережене. */
  protected readonly viewModes = VIEW_MODES;
  protected readonly defaultView = linkedSignal(() => this.me()?.defaultView ?? 'player');
  protected readonly defaultViewBusy = signal(false);
  protected readonly defaultViewMessage = signal<Message | null>(null);
  protected readonly queryErrorKey = computed(() => {
    const code = this.error();
    if (!code) return null;
    return isErrorCode(code) ? `errors.${code}` : 'errors.UNKNOWN';
  });

  protected readonly nickname = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, nicknameValidator],
  });

  protected readonly nicknameForm = new FormGroup({ nickname: this.nickname });

  protected readonly birthDate = new FormControl<Date | null>(null, [
    Validators.required,
    minAgeValidatorFor(() => this.me()?.timezone),
  ]);

  protected readonly birthDateForm = new FormGroup({ birthDate: this.birthDate });

  protected readonly timezone = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, timezoneValidator],
  });

  protected readonly timezoneForm = new FormGroup({ timezone: this.timezone });

  // ---- Перенесення при зміні поясу (План 66): обидва — лише за бажанням, типово ні ----
  private readonly timezoneValue = toSignal(this.timezone.valueChanges, { initialValue: '' });
  /** Вибрано інший (чинний) пояс, ніж у акаунта — показуємо, що можна перенести. */
  protected readonly zoneChanged = computed(() => {
    const v = this.timezoneValue().trim();
    return !!v && v !== this.me()?.timezone && this.timezone.valid;
  });
  /** «Зберегти мій час для сесій» / «…для календаря» — типово ні (реальний час не змінюється). */
  protected readonly keepSessions = signal(false);
  protected readonly keepCalendar = signal(false);
  /** Чи є ігри, де людина майстер і які ще не завершені (`null` — ще не перевіряли). */
  protected readonly hasGmGames = signal<boolean | null>(null);
  private checkingGames = false;

  /** Ігри майстра — лише коли вперше вибрано інший пояс (без зайвого запиту для всіх). */
  private async checkGmGames(): Promise<void> {
    if (this.hasGmGames() !== null || this.checkingGames) return;
    this.checkingGames = true;
    try {
      const { items: mine } = await firstValueFrom(this.gamesApi.mine());
      this.hasGmGames.set(
        mine.some((g) => ['draft', 'recruiting', 'started', 'paused'].includes(g.status)),
      );
    } catch {
      this.hasGmGames.set(false);
    } finally {
      this.checkingGames = false;
    }
  }

  private readonly timezoneQuery = signal('');
  // Пояс пристрою як підказка — з правильною назвою; заблокований не пропонуємо.
  private readonly deviceTz = isBlockedTimezone(browserTimeZone())
    ? null
    : normalizeTimezone(browserTimeZone());
  /** Пояс пристрою, якщо він відрізняється від введеного; інакше `null`. */
  protected readonly deviceZone = computed(() =>
    this.deviceTz && differentZones(this.deviceTz, this.timezoneQuery()) ? this.deviceTz : null,
  );

  constructor() {
    effect(() => {
      if (this.zoneChanged()) void this.checkGmGames();
    });
    trackUnsaved(() => {
      const me = this.me();
      const birth = this.birthDate.value;
      return (
        this.nickname.value.trim() !== (me?.nickname ?? '') ||
        (birth ? toIsoDate(birth) : null) !== (me?.birthDate ?? null) ||
        this.timezone.value.trim() !== (me?.timezone ?? '')
      );
    });
    focusFieldFromFragment(() => true, { nickname: 'input[formcontrolname="nickname"]' });
    void this.loadCalendarSettings();
    this.nickname.setValue(this.me()?.nickname ?? '');
    const current = this.me()?.birthDate;
    if (current) this.birthDate.setValue(fromIsoDate(current));
    this.timezone.setValue(this.me()?.timezone ?? '');
    this.timezoneQuery.set(this.timezone.value);
    this.timezone.valueChanges.pipe(takeUntilDestroyed()).subscribe((v) => {
      this.timezoneQuery.set(v);
      this.timezoneSaved.set(false);
    });

    // Бот підтвердив прив'язку Telegram → оновлюємо профіль.
    inject(SocketService)
      .on<{ provider: IdentityProvider }>('identity.linked')
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        this.telegramPending.set(false);
        this.identityMessage.set({ kind: 'info', key: 'account.identities.linked' });
        void this.auth.load();
      });
  }

  protected providerKey(provider: IdentityProvider): string {
    return `account.providers.${provider}`;
  }

  /** Чому кнопку «Відв'язати» вимкнено (ключ i18n) або `null`. */
  protected unlinkBlockKey(provider: IdentityProvider): string | null {
    if (provider === 'telegram' && this.isStaff()) return 'account.identities.staffHint';
    return this.isLastIdentity() ? 'account.identities.lastHint' : null;
  }

  protected async unlink(provider: IdentityProvider): Promise<void> {
    if (this.unlinkBlockKey(provider)) return;
    await this.run(this.identityMessage, async () => {
      const { identities } = await firstValueFrom(this.api.unlinkIdentity(provider));
      const me = this.me();
      if (me) this.auth.setMe({ ...me, identities });
      this.identityMessage.set({ kind: 'info', key: 'account.identities.unlinked' });
    });
  }

  protected async linkTelegram(): Promise<void> {
    // Вкладку відкриваємо синхронно в обробнику кліку, інакше її заблокує браузер.
    const tab = window.open('', '_blank');
    await this.run(this.identityMessage, async () => {
      try {
        const { url } = await firstValueFrom(this.api.telegramLinkToken());
        if (tab) {
          tab.opener = null;
          tab.location.href = url;
        } else {
          window.open(url, '_blank', 'noopener');
        }
        this.telegramPending.set(true);
      } catch (err) {
        tab?.close();
        throw err;
      }
    });
  }

  protected async saveNickname(): Promise<void> {
    if (this.busy()) return;
    const parsed = changeNicknameSchema.safeParse({ nickname: this.nickname.value.trim() });
    if (this.nickname.invalid || !parsed.success) {
      this.nickname.markAsTouched();
      return;
    }
    this.nicknameSaved.set(false);
    this.nicknameError.set(null);
    this.busy.set(true);
    try {
      const me = await firstValueFrom(this.api.changeNickname(parsed.data.nickname));
      this.auth.setMe(me);
      this.nickname.setValue(me.nickname ?? '');
      this.nicknameSaved.set(true);
      this.textAlerts.notifySaved();
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'NICKNAME_TAKEN' || code === 'NICKNAME_NOT_ALLOWED') {
        const error = code === 'NICKNAME_TAKEN' ? { taken: true } : { notAllowed: true };
        this.nickname.setErrors({ ...this.nickname.errors, ...error });
        this.nickname.markAsTouched();
      } else if (code !== 'UNAUTHENTICATED') {
        this.nicknameError.set(`errors.${code}`);
      }
    } finally {
      this.busy.set(false);
    }
  }

  protected async saveBirthDate(): Promise<void> {
    const value = this.birthDate.value;
    if (this.birthDate.invalid || !value) {
      this.birthDate.markAsTouched();
      return;
    }
    this.birthDateSaved.set(false);
    await this.run(this.birthDateMessage, async () => {
      const me = await firstValueFrom(this.api.changeBirthDate(toIsoDate(value)));
      this.auth.setMe(me);
      this.birthDateSaved.set(true);
    });
  }

  protected useDeviceZone(): void {
    const device = this.deviceZone();
    if (!device) return;
    this.timezone.setValue(device);
    this.timezone.markAsDirty();
  }

  protected async saveTimezone(): Promise<void> {
    const keepSessionsClock = !!this.hasGmGames() && this.keepSessions();
    const keepCalendarClock = this.keepCalendar();
    const parsed = changeTimezoneSchema.safeParse({
      timezone: this.timezone.value.trim(),
      keepSessionsClock,
      keepCalendarClock,
    });
    if (this.timezone.invalid || !parsed.success) {
      this.timezone.markAsTouched();
      return;
    }
    // Зберегти час за годинником — означає змінити реальний час: спершу попередження.
    if (keepSessionsClock || keepCalendarClock) {
      const which =
        keepSessionsClock && keepCalendarClock
          ? 'both'
          : keepSessionsClock
            ? 'sessions'
            : 'calendar';
      const ok = await firstValueFrom(
        this.dialog
          .open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
            data: {
              title: 'account.timezone.keep.confirmTitle',
              text: `account.timezone.keep.confirm.${which}`,
              confirm: 'account.timezone.keep.confirmAction',
              danger: true,
            },
          })
          .afterClosed(),
      );
      if (ok !== true) return;
    }
    this.timezoneSaved.set(false);
    await this.run(this.timezoneMessage, async () => {
      const me = await firstValueFrom(this.api.changeTimezone(parsed.data));
      this.auth.setMe(me);
      this.timezone.setValue(me.timezone);
      this.keepSessions.set(false);
      this.keepCalendar.set(false);
      this.timezoneSaved.set(true);
    });
  }

  /** Перемикач автозайнятості: оптимістично, з поверненням стану при помилці. */
  protected async setAutoBusy(value: boolean): Promise<void> {
    await this.saveSetting('calendarAutoBusy', this.autoBusy, value);
  }

  /** Типове значення автоматики для нових ігор майстра. */
  protected async setGameAuto(value: boolean): Promise<void> {
    await this.saveSetting('gameAutoProgress', this.gameAuto, value);
  }

  private async saveSetting(
    key: keyof CalendarSettingsDto,
    target: WritableSignal<boolean | null>,
    value: boolean,
  ): Promise<void> {
    if (this.autoBusyBusy()) return;
    this.autoBusyBusy.set(true);
    this.autoBusyMessage.set(null);
    target.set(value);
    try {
      const saved = await firstValueFrom(this.calendarApi.updateSettings({ [key]: value }));
      target.set(saved[key]);
      this.autoBusyMessage.set({ kind: 'info', key: 'account.calendar.saved' });
    } catch (err) {
      target.set(!value);
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') {
        this.autoBusyMessage.set({ kind: 'error', key: `errors.${code}` });
      }
    } finally {
      this.autoBusyBusy.set(false);
    }
  }

  /** Нові вкладки відкриваються в цьому виді; відкриті (і ця) свій вид не змінюють. */
  protected async setDefaultView(value: ViewMode): Promise<void> {
    if (this.defaultViewBusy() || value === this.me()?.defaultView) return;
    this.defaultViewBusy.set(true);
    this.defaultViewMessage.set(null);
    this.defaultView.set(value);
    try {
      this.auth.setMe(await firstValueFrom(this.api.changeDefaultView(value)));
      this.defaultViewMessage.set({ kind: 'info', key: 'account.defaultView.saved' });
    } catch (err) {
      this.defaultView.set(this.me()?.defaultView ?? 'player');
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') {
        this.defaultViewMessage.set({ kind: 'error', key: `errors.${code}` });
      }
    } finally {
      this.defaultViewBusy.set(false);
    }
  }

  private async loadCalendarSettings(): Promise<void> {
    try {
      const saved = await firstValueFrom(this.calendarApi.settings());
      this.autoBusy.set(saved.calendarAutoBusy);
      this.gameAuto.set(saved.gameAutoProgress ?? null);
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') {
        this.autoBusyMessage.set({ kind: 'error', key: 'account.calendar.loadError' });
      }
    }
  }

  protected async logoutAll(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      // Навіть якщо запит упав, локальний стан уже очищено (AuthStore.logoutAll) —
      // користувач у будь-якому разі опиняється на сторінці входу.
      await this.auth.logoutAll();
    } catch {
      // ігноруємо: див. вище
    } finally {
      this.busy.set(false);
      await this.router.navigateByUrl('/login');
    }
  }

  protected async deleteAccount(): Promise<void> {
    if (this.busy() || this.isOwner()) return;
    if (!(await confirmDeleteAccount(this.dialog, { staff: this.isStaff() }))) return;
    await this.removeAccount('soft', 'accountDeleted');
  }

  protected async eraseAccount(): Promise<void> {
    if (this.busy() || this.isOwner()) return;
    const confirmed = await confirmEraseAccount(this.dialog, {
      nickname: this.me()?.nickname ?? null,
      alreadyDeleted: false,
      staff: this.isStaff(),
    });
    if (confirmed) await this.removeAccount('erase', 'accountErased');
  }

  private async removeAccount(mode: 'soft' | 'erase', notice: string): Promise<void> {
    await this.run(this.dangerMessage, async () => {
      try {
        await this.auth.removeAccount(mode);
      } catch (err) {
        if (toApiError(err).status !== 404) throw err;
        // Сайт уже новий, а сервер ще попередній (оновлення): такої дії там немає.
        this.dangerMessage.set({ kind: 'error', key: 'account.danger.updating' });
        return;
      }
      await this.router.navigate(['/login'], { queryParams: { notice } });
    });
  }

  private has(provider: IdentityProvider): boolean {
    return this.identities().some((i) => i.provider === provider);
  }

  /** Виконує дію, показуючи перекладену помилку API в потрібній секції. */
  private async run(
    target: WritableSignal<Message | null>,
    action: () => Promise<void>,
  ): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    target.set(null);
    try {
      await action();
    } catch (err) {
      const { code, details } = toApiError(err);
      // 401 уже обробив authInterceptor (очистив стан і перейшов на /login).
      if (code === 'UNAUTHENTICATED') return;
      const scope = PROFILE_ERROR_CODES.has(code) ? 'profile.errors.' : 'errors.';
      target.set({ kind: 'error', key: `${scope}${code}`, params: this.errorParams(details) });
    } finally {
      this.busy.set(false);
    }
  }

  private errorParams(details: unknown): Record<string, string | number> {
    const params: Record<string, string | number> = { age: MIN_REGISTRATION_AGE };
    const availableAt = (details as { availableAt?: unknown } | undefined)?.availableAt;
    if (typeof availableAt === 'string') {
      params['date'] = new Date(availableAt).toLocaleDateString(
        this.translate.getCurrentLang() === 'uk' ? 'uk-UA' : undefined,
        { day: 'numeric', month: 'long', year: 'numeric' },
      );
    }
    return params;
  }
}
