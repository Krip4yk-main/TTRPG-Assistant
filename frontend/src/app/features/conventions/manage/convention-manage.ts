import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { toZoned, zonedToUtc, type ConventionDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';
import { eventDateLabel } from '../../events/event-date';
import { ConventionApi, conventionDays, conventionErrorKey } from '../convention-api';

const KYIV = 'Europe/Kyiv';
const pad = (n: number) => String(n).padStart(2, '0');

/** «YYYY-MM-DDTHH:MM» за Києвом (як і час слотів) з ISO; порожньо — без дедлайну. */
export const toKyivInput = (iso: string | null): string => {
  if (!iso) return '';
  const z = toZoned(new Date(iso), KYIV);
  return `${z.year}-${pad(z.month)}-${pad(z.day)}T${pad(z.hour)}:${pad(z.minute)}`;
};

/** Значення поля «Запис до» (час за Києвом) → ISO UTC. */
export const fromKyivInput = (v: string): string => {
  const [date, time] = v.split('T') as [string, string];
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return zonedToUtc({ year, month, day, hour, minute }, KYIV).toISOString();
};

/**
 * Керування конвентом (`/my-clubs/:id/conventions/:cid`, План 91): опис і правила запису, зали,
 * слоти (додати, місця, видалити), посилання на сторінку й аркуші за днями.
 */
@Component({
  selector: 'nri-convention-manage',
  imports: [
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    RouterLink,
    TranslatePipe,
  ],
  templateUrl: './convention-manage.html',
  styleUrl: './convention-manage.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConventionManage {
  private readonly api = inject(ConventionApi);
  private readonly dialog = inject(MatDialog);
  private readonly router = inject(Router);

  readonly id = input.required<string>();
  readonly cid = input.required<string>();

  protected readonly data = signal<ConventionDto | null>(null);
  protected readonly notFound = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'info' | 'error'; key: string } | null>(null);
  protected readonly dateLabel = eventDateLabel;
  protected info: {
    title: string;
    description: string;
    city: string;
    address: string;
    signupUntil: string;
    maxSignups: string | number | null;
  } = {
    title: '',
    description: '',
    city: '',
    address: '',
    signupUntil: '',
    maxSignups: '',
  };
  protected roomName = '';
  protected slot = {
    roomId: 0,
    day: '',
    startTime: '10:00',
    endTime: '13:00',
    title: '',
    gm: '',
    seats: 5,
    note: '',
  };
  protected readonly seats: Record<number, number> = {};

  protected readonly days = computed(() => {
    const d = this.data();
    return d ? conventionDays(d.startsOn, d.endsOn) : [];
  });
  protected readonly roomOf = computed(
    () => new Map((this.data()?.rooms ?? []).map((r) => [r.id, r.name])),
  );

  constructor() {
    effect(() => void this.load(this.cid()));
  }

  private async load(cid: string): Promise<void> {
    try {
      const d = await this.api.get(cid);
      if (!d.manage) {
        this.notFound.set(true);
        return;
      }
      this.apply(d);
    } catch (err) {
      if (toApiError(err).code === 'NOT_FOUND') this.notFound.set(true);
    }
  }

  private apply(d: ConventionDto): void {
    this.data.set(d);
    this.info = {
      title: d.title,
      description: d.description,
      city: d.city,
      address: d.address,
      signupUntil: toKyivInput(d.signupUntil),
      maxSignups: d.maxSignups === null ? '' : String(d.maxSignups),
    };
    for (const s of d.slots) this.seats[s.id] = s.seats;
    if (!this.slot.day) this.slot.day = d.startsOn;
    if (!d.rooms.some((r) => r.id === this.slot.roomId)) this.slot.roomId = d.rooms[0]?.id ?? 0;
  }

  protected saveInfo(): Promise<void> {
    const i = this.info;
    return this.run(
      () =>
        this.api.patch(this.data()!.id, {
          title: i.title.trim(),
          description: i.description.trim(),
          city: i.city.trim(),
          address: i.address.trim(),
          signupUntil: i.signupUntil ? fromKyivInput(i.signupUntil) : null,
          // Порожнє числове поле Angular віддає як null.
          maxSignups:
            i.maxSignups === null || String(i.maxSignups).trim() === ''
              ? null
              : Number(i.maxSignups),
        }),
      'saved',
    );
  }

  protected addRoom(): Promise<void> {
    return this.run(
      () => this.api.addRoom(this.data()!.id, this.roomName.trim()),
      'roomAdded',
    ).then(() => {
      if (this.message()?.kind === 'info') this.roomName = '';
    });
  }

  protected deleteRoom(roomId: number): Promise<void> {
    return this.run(() => this.api.deleteRoom(roomId), 'roomDeleted');
  }

  protected addSlot(): Promise<void> {
    const s = this.slot;
    return this.run(
      () =>
        this.api.addSlot(this.data()!.id, {
          roomId: Number(s.roomId),
          day: s.day,
          startTime: s.startTime,
          endTime: s.endTime,
          title: s.title.trim(),
          gm: s.gm.trim() || null,
          seats: Number(s.seats),
          note: s.note.trim(),
        }),
      'slotAdded',
    ).then(() => {
      if (this.message()?.kind === 'info')
        this.slot = { ...this.slot, title: '', gm: '', note: '' };
    });
  }

  protected saveSeats(slotId: number): Promise<void> {
    return this.run(
      () => this.api.patchSlot(slotId, { seats: Number(this.seats[slotId]) }),
      'saved',
    );
  }

  protected async deleteSlot(slotId: number): Promise<void> {
    if (!(await this.confirm('conventions.deleteSlotTitle', 'conventions.deleteSlotText'))) return;
    await this.run(() => this.api.deleteSlot(slotId), 'slotDeleted');
  }

  protected async deleteConvention(): Promise<void> {
    if (!(await this.confirm('conventions.deleteTitle', 'conventions.deleteText'))) return;
    this.busy.set(true);
    try {
      await this.api.remove(this.data()!.id);
      await this.router.navigate(['/my-clubs', this.id(), 'conventions']);
    } catch (err) {
      const { code, details } = toApiError(err);
      this.message.set({ kind: 'error', key: conventionErrorKey(code, details) });
    } finally {
      this.busy.set(false);
    }
  }

  private confirm(title: string, text: string): Promise<boolean | undefined> {
    return firstValueFrom(
      this.dialog
        .open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
          data: { title, text, confirm: 'conventions.delete', danger: true },
        })
        .afterClosed(),
    );
  }

  private async run(call: () => Promise<ConventionDto>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      this.apply(await call());
      this.message.set({ kind: 'info', key: `conventions.done.${done}` });
    } catch (err) {
      const { code, details } = toApiError(err);
      if (code !== 'UNAUTHENTICATED')
        this.message.set({ kind: 'error', key: conventionErrorKey(code, details) });
    } finally {
      this.busy.set(false);
    }
  }
}
