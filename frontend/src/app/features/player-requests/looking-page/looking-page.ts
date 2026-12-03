import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  GAME_FORMATS,
  GAME_KINDS,
  GAME_LANGUAGES,
  PLAYER_REQUEST_ABOUT_MAX,
  PLAYER_REQUEST_DAYS,
  PLAYER_REQUEST_LIST_MAX,
  type MyPlayerRequestDto,
  type PlayerRequestInput,
} from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AuthStore } from '../../../core/auth/auth.store';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { PlayerRequestsApi } from '../../../core/player-requests/player-requests.api';
import { TextCheck } from '../../../shared/text-check/text-check';
import { SelectSearch } from '../../../shared/forms/select-search/select-search';
import { TriSelect } from '../../../shared/forms/tri-select/tri-select';
import {
  genreOptions,
  systemOptions,
  type SystemChoice,
} from '../../../shared/forms/tri-select/catalog-options';
import { CityOptions } from '../../../shared/forms/city-options/city-options';
import { MatAutocompleteModule } from '@angular/material/autocomplete';

const EMPTY: PlayerRequestInput = {
  systemIds: [],
  genreIds: [],
  excludeSystemIds: [],
  excludeGenreIds: [],
  format: null,
  city: null,
  kind: null,
  language: null,
  freeOnly: false,
  about: '',
};

/**
 * «Шукаю гру» (`/looking`): запит гравця, який 30 днів бачать майстри з відкритим набором, і
 * отримані запрошення. Запрошення нічого не вирішує — заявку подає людина.
 */
@Component({
  selector: 'nri-looking-page',
  imports: [
    CityOptions,
    MatAutocompleteModule,
    SelectSearch,
    TriSelect,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    MatSlideToggleModule,
    RouterLink,
    TranslatePipe,
    TextCheck,
  ],
  templateUrl: './looking-page.html',
  styleUrl: './looking-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LookingPage {
  private readonly api = inject(PlayerRequestsApi);
  private readonly auth = inject(AuthStore);
  private readonly catalogStore = inject(CatalogStore);

  protected readonly catalog = this.catalogStore.catalog;
  private readonly translate = inject(TranslateService);
  /** Системи без «Іншої»: побажання — лише з каталогу. */
  protected readonly systemChoices = computed(() => systemOptions(this.catalog()?.systems ?? []));
  protected readonly genreChoices = computed(() =>
    genreOptions(
      this.catalog()?.genres ?? [],
      (slug) => this.translate.instant(`genres.${slug}`) as string,
    ),
  );
  protected readonly asIds = (xs: SystemChoice[]): number[] =>
    xs.filter((x): x is number => typeof x === 'number');
  protected readonly formats = GAME_FORMATS;
  protected readonly kinds = GAME_KINDS;
  protected readonly languages = GAME_LANGUAGES;
  protected readonly aboutMax = PLAYER_REQUEST_ABOUT_MAX;
  protected readonly listMax = PLAYER_REQUEST_LIST_MAX;
  protected readonly days = PLAYER_REQUEST_DAYS;

  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly data = signal<MyPlayerRequestDto | null>(null);
  protected readonly form = signal<PlayerRequestInput>(EMPTY);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ key: string; error: boolean } | null>(null);

  protected readonly saveKey = computed(() => {
    const status = this.data()?.status;
    if (status === 'active') return 'looking.actions.save';
    return status === 'none' ? 'looking.actions.publish' : 'looking.actions.renew';
  });
  protected readonly until = computed(() => {
    const at = this.data()?.expiresAt;
    return at
      ? new Intl.DateTimeFormat('uk-UA', {
          day: 'numeric',
          month: 'long',
          timeZone: this.auth.me()?.timezone,
        }).format(new Date(at))
      : '';
  });

  constructor() {
    void this.load();
  }

  protected patch(p: Partial<PlayerRequestInput>): void {
    this.form.update((f) => ({ ...f, ...p }));
  }

  protected value(e: Event): string {
    return (e.target as HTMLInputElement).value;
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    this.catalogStore.load().catch(() => undefined);
    try {
      this.show(await firstValueFrom(this.api.mine()));
      this.state.set('ready');
    } catch {
      this.state.set('error');
    }
  }

  private show(dto: MyPlayerRequestDto, keepForm = false): void {
    this.data.set(dto);
    if (!keepForm) this.form.set(dto.request ?? EMPTY);
  }

  protected save(): Promise<void> {
    return this.run(this.api.save(this.form()), 'looking.saved');
  }

  protected pause(): Promise<void> {
    return this.run(this.api.pause(), 'looking.pausedDone', true);
  }

  protected remove(): Promise<void> {
    return this.run(this.api.remove(), 'looking.removed');
  }

  protected async decline(gameId: number): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      const { invite } = await firstValueFrom(this.api.decline(gameId));
      this.data.update(
        (d) =>
          d && {
            ...d,
            invites: d.invites.map((i) =>
              i.gameId === gameId ? { ...i, status: invite ?? i.status } : i,
            ),
          },
      );
      this.message.set({ key: 'looking.invites.declined', error: false });
    } catch (err) {
      this.fail(err);
    } finally {
      this.busy.set(false);
    }
  }

  private async run(
    call: Observable<MyPlayerRequestDto>,
    key: string,
    keepForm = false,
  ): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      this.show(await firstValueFrom(call), keepForm);
      this.message.set({ key, error: false });
    } catch (err) {
      this.fail(err);
    } finally {
      this.busy.set(false);
    }
  }

  private fail(err: unknown): void {
    const { code } = toApiError(err);
    if (code !== 'UNAUTHENTICATED') this.message.set({ key: `errors.${code}`, error: true });
  }
}
