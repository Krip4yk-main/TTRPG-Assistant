import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  type OnInit,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import {
  TRAFFIC_DAYS,
  TRAFFIC_METRICS,
  type TrafficCounts,
  type TrafficDays,
  type TrafficDto,
  type TrafficSource,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AdminApi } from '../../../core/moderation/admin.api';

const zero = (): TrafficCounts => ({ visit: 0, signup: 0, application: 0, game: 0, poll: 0 });

/**
 * Вкладка «Звідки приходять» (адмін і власник, План 79): скільки відкриттів дала кожна мережа й
 * що люди зробили після них. Самі лічильники, без даних про людей.
 */
@Component({
  selector: 'nri-admin-traffic',
  imports: [MatButtonModule, MatFormFieldModule, MatSelectModule, TranslatePipe],
  templateUrl: './traffic.html',
  styleUrls: ['../admin-list.less', './traffic.less'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminTraffic implements OnInit {
  private readonly api = inject(AdminApi);

  protected readonly periods = TRAFFIC_DAYS;
  protected readonly metrics = TRAFFIC_METRICS;
  protected readonly days = signal<TrafficDays>(7);
  protected readonly data = signal<TrafficDto | null>(null);
  protected readonly failed = signal(false);
  /** Джерело таблиці «За днями»; порожньо — усі. */
  protected readonly only = signal<TrafficSource | ''>('');

  protected readonly byDay = computed(() => {
    const only = this.only();
    const days = this.data()?.days ?? [];
    if (!only) return days;
    return days.flatMap((d) => {
      const row = d.sources.find((s) => s.source === only);
      return row ? [{ ...row, day: d.day }] : [];
    });
  });

  protected readonly total = computed(() =>
    (this.data()?.sources ?? []).reduce((sum, s) => {
      for (const m of TRAFFIC_METRICS) sum[m] += s[m];
      return sum;
    }, zero()),
  );

  private request = 0;

  ngOnInit(): void {
    void this.load();
  }

  protected pick(days: TrafficDays): void {
    this.days.set(days);
    void this.load();
  }

  protected async load(): Promise<void> {
    const request = ++this.request;
    this.failed.set(false);
    try {
      const data = await firstValueFrom(this.api.traffic(this.days()));
      if (request !== this.request) return;
      this.data.set(data);
      // Вибраного джерела в новому періоді може не бути.
      if (!data.sources.some((s) => s.source === this.only())) this.only.set('');
    } catch {
      if (request === this.request) this.failed.set(true);
    }
  }

  /** «пн, 14 грудня». */
  protected dayLabel(day: string): string {
    return new Intl.DateTimeFormat('uk-UA', {
      weekday: 'short',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    }).format(new Date(`${day}T12:00:00Z`));
  }
}
