import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatSelectModule } from '@angular/material/select';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { PlayerCandidateDto, PlayersDto } from '@nri/shared';
import { catchError, firstValueFrom, throwError } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { PlayerRequestsApi } from '../../../core/player-requests/player-requests.api';
import { SelectSearch } from '../../../shared/forms/select-search/select-search';

type Mark = 'yes' | 'part' | 'no';
const ICONS: Record<Mark, string> = { yes: 'check', part: 'contrast', no: 'close' };

/**
 * «Шукають гру» (`/players?gameId=`): запити гравців для майстра з відкритим набором — що з їхніх
 * побажань збігається з вибраною грою, і «Запросити». Порядок дає сервер.
 */
@Component({
  selector: 'nri-players-page',
  imports: [
    SelectSearch,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatSelectModule,
    RouterLink,
    TranslatePipe,
  ],
  templateUrl: './players-page.html',
  styleUrl: './players-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlayersPage {
  private readonly api = inject(PlayerRequestsApi);
  private readonly catalog = inject(CatalogStore);
  private readonly router = inject(Router);

  /** `?gameId=` з адреси. */
  readonly gameId = input<string>();

  protected readonly state = signal<'loading' | 'ready' | 'noGame' | 'error'>('loading');
  protected readonly data = signal<PlayersDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ key: string; name: string; error: boolean } | null>(null);
  private seq = 0;

  protected readonly cards = computed(() =>
    (this.data()?.players ?? []).map((p) => ({
      p,
      marks: this.marks(p),
      wants: this.wants(p),
      avoids: this.avoids(p),
    })),
  );

  constructor() {
    effect(() => {
      const id = this.gameId();
      untracked(() => void this.load(id));
    });
  }

  protected retry(): void {
    void this.load(this.gameId());
  }

  protected pick(id: number): void {
    void this.router.navigate([], { queryParams: { gameId: id }, replaceUrl: true });
  }

  private async load(raw: string | undefined): Promise<void> {
    const seq = ++this.seq;
    if (!this.data()) this.state.set('loading');
    this.message.set(null);
    this.catalog.load().catch(() => undefined);
    const wanted = /^[1-9]\d{0,8}$/.test(raw ?? '') ? Number(raw) : null;
    try {
      const data = await firstValueFrom(
        this.api.players(wanted).pipe(
          // Набір цієї гри вже закрито (стара закладка) — перша з решти.
          catchError((err: unknown) =>
            wanted !== null && toApiError(err).code === 'NOT_FOUND'
              ? this.api.players(null)
              : throwError(() => err),
          ),
        ),
      );
      if (seq !== this.seq) return;
      // Немає гри, що набирає, — звичайний стан (сервер відповідає 200 без ігор).
      if (data.games.length === 0) {
        this.data.set(null);
        this.state.set('noGame');
        return;
      }
      this.data.set(data);
      this.state.set('ready');
    } catch (err) {
      if (seq !== this.seq) return;
      this.data.set(null);
      this.state.set(toApiError(err).code === 'PLAYERS_NO_OPEN_GAME' ? 'noGame' : 'error');
    }
  }

  protected async invite(p: PlayerCandidateDto): Promise<void> {
    const gameId = this.data()?.gameId;
    if (!gameId || this.busy()) return;
    const current = () => this.data()?.gameId === gameId;
    const name = p.player.nickname ?? '';
    this.busy.set(true);
    this.message.set(null);
    try {
      await firstValueFrom(this.api.invite(p.player.publicId, gameId));
      if (!current()) return;
      this.mark(p, 1);
      this.message.set({ key: 'players.invited', name, error: false });
    } catch (err) {
      if (!current()) return;
      const { code } = toApiError(err);
      // Вже запрошено з іншої вкладки.
      if (code === 'INVITE_EXISTS') this.mark(p, 0);
      if (code !== 'UNAUTHENTICATED') {
        this.message.set({ key: `errors.${code}`, name, error: true });
      }
    } finally {
      this.busy.set(false);
    }
  }

  private mark(p: PlayerCandidateDto, spent: number): void {
    this.data.update(
      (d) =>
        d && {
          ...d,
          invitesLeft: Math.max(0, d.invitesLeft - spent),
          players: d.players.map((x) =>
            x.player.publicId === p.player.publicId ? { ...x, invite: 'pending' as const } : x,
          ),
        },
    );
  }

  /** Збіги з грою: байдуже й невідомо не показуються. */
  private marks(p: PlayerCandidateDto): { key: string; mark: Mark; icon: string }[] {
    const { time, ...plain } = p.match;
    const out = (['system', 'genre', 'format', 'kind', 'language', 'price'] as const)
      .filter((k) => plain[k] !== null)
      .map((key): { key: string; mark: Mark } => ({ key, mark: plain[key] ? 'yes' : 'no' }));
    if (time !== 'unknown') out.push({ key: 'time', mark: time });
    return out.map((x) => ({ ...x, icon: ICONS[x.mark] }));
  }

  /** «Не хоче грати в…» (План 59): системи — назвами, жанри — ключами перекладу. */
  private avoids(p: PlayerCandidateDto): { text: string | null; key: string }[] {
    return [
      ...p.excludeSystemIds
        .map((id) => this.catalog.systemName(id))
        .filter((t): t is string => !!t)
        .map((text) => ({ text, key: '' })),
      ...p.excludeGenreIds
        .map((id) => this.catalog.genreKey(id))
        .filter((k): k is string => !!k)
        .map((key) => ({ text: null, key })),
    ];
  }

  /** Побажання людини: назви (системи, місто) і ключі перекладу (решта). */
  private wants(p: PlayerCandidateDto): { text: string | null; key: string }[] {
    const texts = [...p.systemIds.map((id) => this.catalog.systemName(id)), p.city];
    const keys = [
      ...p.genreIds.map((id) => this.catalog.genreKey(id)),
      p.format && `games.format.${p.format}`,
      p.kind && `games.kind.${p.kind}`,
      p.language && `games.language.${p.language}`,
      p.freeOnly && 'players.freeOnly',
    ];
    return [
      ...texts.filter((t) => !!t).map((text) => ({ text: text!, key: '' })),
      ...keys.filter((k) => !!k).map((key) => ({ text: null, key: key as string })),
    ];
  }
}
