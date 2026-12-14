import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { AuthStore } from '../../../core/auth/auth.store';
import { ViewModeStore } from '../../../core/view-mode/view-mode.store';
import { MyGames } from '../../games/my-games/my-games';
import { SearchPage } from '../../search/search-page/search-page';
import { GuestLanding } from '../guest-landing/guest-landing';

/**
 * Мітки джерела переходу (`utm_*`: з Telegram, соцмереж): вони потрібні лише обліку переходів
 * (`TrafficOrigin`), тож не роблять посилання пошуком. Не `from`: це фільтр пошуку «з дати».
 */
const SOURCE_TAG = /^utm_[a-z_]+$/;

/** Чи адреса головної — посилання на пошук: є хоч один параметр, крім міток джерела. */
export function isSearchLink(keys: readonly string[]): boolean {
  return keys.some((k) => !SOURCE_TAG.test(k));
}

/**
 * Головна за видом: майстер (активний) бачить «Мої ігри», гравець — пошук ігор. Гість — головну
 * для гостей; з параметрами пошуку в адресі (посилання з фільтрами) — теж пошук; мітка джерела
 * (`?utm_source=tg`, `utm_*`) лишає головну для гостей.
 */
@Component({
  selector: 'nri-home-page',
  imports: [MyGames, SearchPage, GuestLanding],
  templateUrl: './home-page.html',
  styleUrl: './home-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePage {
  private readonly auth = inject(AuthStore);
  private readonly viewMode = inject(ViewModeStore);

  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap);

  protected readonly gmHome = computed(() => this.viewMode.mode() === 'gm' && this.auth.isActive());
  protected readonly landing = computed(
    () => !this.auth.isAuthenticated() && !isSearchLink(this.params()?.keys ?? []),
  );
}
