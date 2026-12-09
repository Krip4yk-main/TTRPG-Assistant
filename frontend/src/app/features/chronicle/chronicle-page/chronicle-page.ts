import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import type { ChronicleDto, ChronicleSessionDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { achievementText } from '../../../core/achievements/achievement-view';
import { AuthStore } from '../../../core/auth/auth.store';
import { ChronicleApi } from '../../../core/chronicle/chronicle.api';
import { formatHours } from '../../../core/i18n/duration';
import { AchievementMark } from '../../achievements/achievement-mark/achievement-mark';
import { drawYearImage, loadFonts, saveCanvas } from '../year-image';
import { LoadMore } from '../../../shared/load-more/load-more';
import { Chunked } from '../../../shared/load-more/chunked';

interface MonthGroup {
  key: string;
  label: string;
  sessions: (ChronicleSessionDto & { day: string })[];
}

const plural = new Intl.PluralRules('uk-UA');

/**
 * «Мій літопис» (`/chronicle?year=`): підсумок року й стрічка сесій, де людина була. Лише для неї
 * самої; порівнянь з іншими немає.
 */
@Component({
  selector: 'nri-chronicle-page',
  imports: [MatButtonModule, MatIconModule, RouterLink, TranslatePipe, AchievementMark, LoadMore],
  templateUrl: './chronicle-page.html',
  styleUrl: './chronicle-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChroniclePage {
  private readonly api = inject(ChronicleApi);
  private readonly auth = inject(AuthStore);
  private readonly translate = inject(TranslateService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** `?year=` з адреси. */
  readonly year = input<string>();

  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly data = signal<ChronicleDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly imageError = signal(false);
  private seq = 0;

  private readonly zone = computed(() => this.auth.me()?.timezone);
  protected readonly recap = computed(() => this.data()?.recap ?? null);
  protected readonly facts = computed(() => {
    const r = this.recap();
    if (!r) return [];
    return [
      { key: 'played', n: r.played, value: String(r.played) },
      { key: 'led', n: r.led, value: String(r.led) },
      { key: 'hours', n: Math.round(r.minutes / 60), value: formatHours(r.minutes) },
      { key: 'games', n: r.games, value: String(r.games) },
      { key: 'people', n: r.people, value: String(r.people) },
      { key: 'systems', n: r.systems.length, value: String(r.systems.length) },
    ]
      .filter((f) => f.n > 0)
      .map((f) => ({ ...f, labelKey: `chronicle.facts.${f.key}.${plural.select(f.n)}` }));
  });
  protected readonly months = computed(() => {
    const r = this.recap();
    if (!r) return [];
    const top = Math.max(1, ...r.months);
    const short = new Intl.DateTimeFormat('uk-UA', { month: 'short', timeZone: 'UTC' });
    const long = new Intl.DateTimeFormat('uk-UA', { month: 'long', timeZone: 'UTC' });
    return r.months.map((n, i) => {
      const at = new Date(Date.UTC(2024, i, 15));
      return { n, share: (n / top) * 100, short: short.format(at), long: long.format(at) };
    });
  });
  /** Сесії року вже всі на сторінці — показуємо частинами без запитів (План 77). */
  protected readonly chunk = new Chunked(computed(() => this.data()?.sessions ?? []));

  protected readonly groups = computed<MonthGroup[]>(() => {
    const timeZone = this.zone();
    const month = new Intl.DateTimeFormat('uk-UA', { month: 'long', year: 'numeric', timeZone });
    const day = new Intl.DateTimeFormat('uk-UA', {
      day: 'numeric',
      month: 'long',
      weekday: 'short',
      timeZone,
    });
    const out: MonthGroup[] = [];
    for (const s of this.chunk.shown()) {
      const at = new Date(s.startsAt);
      const label = month.format(at);
      let group = out.at(-1);
      if (group?.label !== label) {
        group = { key: label, label, sessions: [] };
        out.push(group);
      }
      group.sessions.push({ ...s, day: day.format(at) });
    }
    return out;
  });
  protected readonly text = achievementText;
  protected readonly hours = formatHours;
  protected readonly playersKey = (n: number) => `chronicle.players.${plural.select(n)}`;

  constructor() {
    effect(() => {
      const y = this.year();
      untracked(() => void this.load(y));
    });
  }

  protected retry(): void {
    void this.load(this.year());
  }

  private async load(raw: string | undefined): Promise<void> {
    const seq = ++this.seq;
    // Перемикання року лишає сторінку (і фокус) на місці.
    if (this.data()) this.busy.set(true);
    else this.state.set('loading');
    this.imageError.set(false);
    const year = /^2[01]\d{2}$/.test(raw ?? '') ? Number(raw) : null;
    try {
      const data = await firstValueFrom(this.api.load(year));
      if (seq !== this.seq) return;
      this.data.set(data);
      this.chunk.reset();
      this.state.set('ready');
    } catch {
      if (seq === this.seq) this.state.set('error');
    } finally {
      if (seq === this.seq) this.busy.set(false);
    }
  }

  protected async download(): Promise<void> {
    const recap = this.recap();
    if (!recap) return;
    const style = getComputedStyle(this.host.nativeElement);
    const heading = this.host.nativeElement.querySelector('h1');
    const canvas = document.createElement('canvas');
    const font = heading ? getComputedStyle(heading).fontFamily : style.fontFamily;
    await loadFonts([`700 84px ${font}`, `600 44px ${font}`, `400 32px ${style.fontFamily}`]);
    const t = (key: string, params?: object) => this.translate.instant(key, params) as string;
    drawYearImage(
      canvas,
      recap,
      this.auth.me()?.nickname ?? '',
      {
        title: t('chronicle.image.title'),
        site: t('app.title'),
        facts: this.facts().map((f) => ({ value: f.value, label: t(f.labelKey) })),
        months: this.months().map((m) => m.short.slice(0, 3)),
      },
      style,
      font,
    );
    this.imageError.set(!(await saveCanvas(canvas, `nri-${recap.year}.png`)));
  }
}
