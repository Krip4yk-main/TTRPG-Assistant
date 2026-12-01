import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import {
  ACHIEVEMENTS,
  ACHIEVEMENT_FRAMES,
  ACHIEVEMENT_PINS_MAX,
  achievementDef,
  shownAchievements,
  type AchievementSettings,
  type MyAchievementsDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AchievementsApi } from '../../../core/achievements/achievements.api';
import { achievementText } from '../../../core/achievements/achievement-view';
import { AuthStore } from '../../../core/auth/auth.store';
import { AchievementMoment } from '../../../theming/moments/achievement';
import { ThemeService } from '../../../theming/theme.service';
import { AchievementCard } from '../achievement-card/achievement-card';

const SIDES = ['player', 'gm', 'community'] as const;

/**
 * «Мої ачівки» (`/achievements`): здобуті й прогрес решти, вітрина профілю, рамка аватара,
 * видимість. Найновіша ще не показана здобута програє сцену дизайну (`achievement`) один раз.
 */
@Component({
  selector: 'nri-my-achievements',
  imports: [
    MatButtonModule,
    MatIconModule,
    MatSlideToggleModule,
    RouterLink,
    TranslatePipe,
    AchievementCard,
  ],
  templateUrl: './my-achievements.html',
  styleUrl: './my-achievements.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MyAchievements {
  private readonly api = inject(AchievementsApi);
  private readonly auth = inject(AuthStore);
  private readonly themes = inject(ThemeService);
  private readonly moment = inject(AchievementMoment);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly cancel = new AbortController();

  protected readonly max = ACHIEVEMENT_PINS_MAX;
  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly data = signal<MyAchievementsDto | null>(null);
  protected readonly saving = signal(false);
  protected readonly message = signal<{ key: string; error: boolean } | null>(null);
  /** Ачівка, для якої у вітрині вже немає місця: пояснення — біля її кнопки. */
  protected readonly full = signal<string | null>(null);
  protected readonly publicId = computed(() => this.auth.me()?.publicId ?? '');

  protected readonly earned = computed(() => shownAchievements(this.data()?.items ?? []));
  protected readonly pins = computed(() => new Set(this.data()?.pins ?? []));
  protected readonly sections = computed(() => {
    const earned = this.earned();
    const progress = this.data()?.progress ?? [];
    return SIDES.map((side) => ({
      side,
      earned: earned.filter((e) => achievementDef(e.key)?.side === side),
      ahead: progress.filter((p) => achievementDef(p.key)?.side === side),
      // Прихованих ще не здобутих сервер не називає: показуємо лише «?» за їхньою кількістю.
      secrets: ACHIEVEMENTS.filter(
        (a) => a.hidden && a.side === side && !earned.some((e) => e.key === a.key),
      ).map((_, i) => i),
    }));
  });
  protected readonly frames = computed(() =>
    ACHIEVEMENT_FRAMES.filter((f) => this.earned().some((e) => e.key === f)),
  );
  protected readonly text = achievementText;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.cancel.abort());
    this.themes.preloadEffect('achievement');
    void this.load();
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    try {
      this.data.set(await firstValueFrom(this.api.mine()));
      this.state.set('ready');
      this.celebrate();
    } catch {
      this.state.set('error');
    }
  }

  /** Сцена на найновішій ще не показаній ачівці; решта нових — просто позначені показаними. */
  private celebrate(): void {
    const fresh = this.moment.take(
      this.publicId(),
      this.earned().map((e) => e.key),
    );
    if (!fresh) return;
    afterNextRender(
      () => {
        const mark = this.host.nativeElement.querySelector<HTMLElement>(
          `[data-achievement="${fresh}"] .nri-mark`,
        );
        // Без сцени (вимкнено анімації) сторінку не рухаємо.
        if (!mark || !this.themes.effectEnabled('achievement')) return;
        mark.scrollIntoView?.({ block: 'center' });
        void this.themes.playEffect('achievement', mark, undefined, this.cancel.signal);
      },
      { injector: this.injector },
    );
  }

  protected togglePin(key: string): void {
    const pins = this.data()?.pins ?? [];
    const next = pins.includes(key) ? pins.filter((p) => p !== key) : [...pins, key];
    if (next.length > ACHIEVEMENT_PINS_MAX) {
      this.full.set(key);
      return;
    }
    void this.save({ pins: next });
  }

  protected setFrame(frame: string | null): void {
    void this.save({ frame });
  }

  protected setVisible(visible: boolean): void {
    void this.save({ visible });
  }

  private async save(patch: Partial<AchievementSettings>): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.message.set(null);
    this.full.set(null);
    try {
      this.data.set(await firstValueFrom(this.api.saveSettings(patch)));
      this.message.set({ key: 'achievements.saved', error: false });
    } catch {
      // Перемикач повертається до збереженого.
      const d = this.data();
      if (d) this.data.set({ ...d });
      this.message.set({ key: 'achievements.saveError', error: true });
    } finally {
      this.saving.set(false);
    }
  }
}
