import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import {
  ADMIN_HEALTH_UNWATCH_EVENT,
  ADMIN_HEALTH_WATCH_EVENT,
  HEALTH_CHANGED_EVENT,
  type HealthServiceDto,
  type HealthServicesResponse,
  type HealthStatus,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AdminHealthApi } from '../../../core/moderation/admin-health.api';
import { SocketService } from '../../../core/realtime/socket.service';
import { AdminDatePipe } from '../admin-date.pipe';

/** Порядок у списку: спершу те, що потребує уваги. */
const STATUS_ORDER: Record<HealthStatus, number> = {
  down: 0,
  stale: 1,
  degraded: 2,
  unknown: 3,
  ok: 4,
  not_configured: 5,
};

const byAttention = (a: HealthServiceDto, b: HealthServiceDto) =>
  STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.id.localeCompare(b.id);

/**
 * «Стан сервісів» (План 75): наші сервіси й сторонні, наживо. Після підключення сокета сторінка
 * просить сервер слати їй зміни (`admin.health.watch`); на кожну зміну — перечитує знімок.
 */
@Component({
  selector: 'nri-admin-health',
  imports: [MatButtonModule, MatIconModule, TranslatePipe, AdminDatePipe],
  templateUrl: './health.html',
  styleUrl: './health.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminHealth {
  private readonly api = inject(AdminHealthApi);
  private readonly socket = inject(SocketService);

  protected readonly snapshot = signal<HealthServicesResponse | null>(null);
  protected readonly failed = signal(false);
  protected readonly checking = signal(false);
  /** Сервер прийняв підписку: зміни приходять самі. */
  protected readonly live = signal(false);

  protected readonly ours = computed(() =>
    (this.snapshot()?.services ?? []).filter((s) => s.kind === 'internal').sort(byAttention),
  );
  protected readonly theirs = computed(() =>
    (this.snapshot()?.services ?? []).filter((s) => s.kind === 'external').sort(byAttention),
  );

  /** Наші сервіси, далі сторонні. */
  protected readonly groups = computed(() => [
    { key: 'ours', list: this.ours() },
    { key: 'theirs', list: this.theirs() },
  ]);

  constructor() {
    const destroyRef = inject(DestroyRef);
    void this.load();
    this.socket
      .on<unknown>(HEALTH_CHANGED_EVENT)
      .pipe(takeUntilDestroyed())
      .subscribe(() => void this.load());
    // Після (пере)підключення сокета кімнату треба просити знову.
    this.socket.connected$.pipe(takeUntilDestroyed()).subscribe(() => void this.watch());
    void this.watch();
    destroyRef.onDestroy(() => this.socket.send(ADMIN_HEALTH_UNWATCH_EVENT, {}));
  }

  private async watch(): Promise<void> {
    const ack = await this.socket.request<{ ok: boolean }>(ADMIN_HEALTH_WATCH_EVENT, {});
    this.live.set(ack?.ok === true);
  }

  protected async load(): Promise<void> {
    try {
      this.snapshot.set(await firstValueFrom(this.api.snapshot()));
      this.failed.set(false);
    } catch {
      this.failed.set(true);
    }
  }

  protected async check(): Promise<void> {
    if (this.checking()) return;
    this.checking.set(true);
    try {
      this.snapshot.set(await firstValueFrom(this.api.check()));
      this.failed.set(false);
    } catch {
      this.failed.set(true);
    } finally {
      this.checking.set(false);
    }
  }
}
