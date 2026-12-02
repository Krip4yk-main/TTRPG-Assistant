import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { TranslatePipe } from '@ngx-translate/core';
import type { ThemeId, UiPrefsDto } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { toApiError } from '../../../core/api/api-error';
import { THEME_REGISTRY } from '../../../theming/theme.registry';
import { ThemeService } from '../../../theming/theme.service';
import { DICE_TRAY_ENABLED } from '../../dice/dice-tray';

/** «Анімація кидка кубиків» — лише коли лоток кубиків увімкнено. */
const COMMON_OPTIONS = [
  'shareDesign',
  'othersDesign',
  ...(DICE_TRAY_ENABLED ? (['diceAnimation'] as const) : []),
] as const;

/**
 * Розділ «Вигляд» налаштувань акаунта: картки доступних дизайнів (мініатюра й назва) — коли є
 * з чого вибирати, і власні налаштування чинного дизайну — перемикачі (для «Дошки» — анімація
 * відривання оголошення, для дизайнів з фірмовою анімацією — «Фірмові анімації дизайну»,
 * `sendAnimation`; підписи — `account.theme.<налаштування>` і `<налаштування>Hint`). Розділ
 * показується, якщо є хоч щось із цього. Вибір позначається одразу
 * (оптимістично) і застосовується без перезавантаження; помилка збереження — повідомлення й
 * попередній стан.
 */
@Component({
  selector: 'nri-theme-picker',
  imports: [TranslatePipe, MatSlideToggle],
  templateUrl: './theme-picker.html',
  styleUrl: './theme-picker.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ThemePicker {
  private readonly themes = inject(ThemeService);
  private readonly auth = inject(AuthStore);
  private readonly registry = inject(THEME_REGISTRY);

  /** Дизайн, який зараз зберігається (позначений одразу, до відповіді сервера). */
  private readonly pending = signal<ThemeId | null>(null);

  protected readonly options = computed(() =>
    this.themes.available().map((id) => this.registry[id]),
  );
  protected readonly picker = computed(() => this.options().length > 1);
  /** Власні налаштування чинного дизайну. */
  protected readonly designOptions = computed(() => this.registry[this.themes.own()].options ?? []);
  /** Спільні налаштування дизайнів (старий сервер їх не знає — не показуємо). */
  protected readonly commonOptions = computed(() =>
    COMMON_OPTIONS.filter((key) => this.prefs()[key] !== undefined),
  );
  protected readonly visible = computed(
    () => this.picker() || this.designOptions().length > 0 || this.commonOptions().length > 0,
  );
  protected readonly prefs = computed(() => this.themes.uiPrefs());
  protected readonly prefsBusy = signal(false);
  protected readonly selected = computed(() => this.pending() ?? this.themes.own());
  protected readonly busy = computed(() => this.pending() !== null);
  protected readonly errorKey = signal<string | null>(null);

  protected async setOption(
    key: keyof UiPrefsDto,
    on: boolean,
    toggle: MatSlideToggle,
  ): Promise<void> {
    // Поки зберігається, перемикач лише «вимкнений» на вигляд (disabledInteractive — фокус
    // лишається на ньому).
    if (this.prefsBusy()) return;
    this.errorKey.set(null);
    this.prefsBusy.set(true);
    try {
      await this.themes.saveUiPrefs({ [key]: on });
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.errorKey.set(`errors.${code}`);
      // Перемикач уже переключився під пальцем — повертаємо збережений стан.
      toggle.checked = this.prefs()[key] ?? true;
    } finally {
      this.prefsBusy.set(false);
    }
  }

  protected async choose(id: ThemeId): Promise<void> {
    if (this.busy() || id === this.selected()) return;
    this.errorKey.set(null);
    this.pending.set(id);
    try {
      await this.themes.select(id);
    } catch (err) {
      const { code } = toApiError(err);
      // 401 уже обробив authInterceptor.
      if (code !== 'UNAUTHENTICATED') this.errorKey.set(`errors.${code}`);
      // Права на дизайн змінилися — оновлюємо користувача, щоб зник недоступний варіант.
      if (code === 'THEME_NOT_AVAILABLE') await this.auth.load();
    } finally {
      // Успіх — чинний дизайн уже новий; помилка — повертається попередній.
      this.pending.set(null);
    }
  }
}
