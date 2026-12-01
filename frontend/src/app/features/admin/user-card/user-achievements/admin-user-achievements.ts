import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { TranslatePipe } from '@ngx-translate/core';
import { achievementDef, type AdminAchievementDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { achievementText } from '../../../../core/achievements/achievement-view';
import { AdminApi } from '../../../../core/moderation/admin.api';
import { AdminDatePipe } from '../../admin-date.pipe';
import { DialogConflict } from '../../dialog-conflict';
import { openTextDialog } from '../../dialogs';

/**
 * Ачівки в картці користувача: відкликати за накрутку (з причиною в журнал) чи повернути.
 * Старий сервер чи збій — блоку немає.
 */
@Component({
  selector: 'nri-admin-user-achievements',
  imports: [MatButtonModule, TranslatePipe, AdminDatePipe],
  templateUrl: './admin-user-achievements.html',
  styleUrls: ['../../admin-list.less'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminUserAchievements {
  private readonly api = inject(AdminApi);
  private readonly dialog = inject(MatDialog);

  readonly publicId = input.required<string>();
  /** Можна відкликати й повертати (ранг нижчий за мій). */
  readonly canAct = input(false);

  protected readonly rows = signal<AdminAchievementDto[]>([]);
  protected readonly busy = signal(false);
  protected readonly error = signal(false);
  protected readonly text = achievementText;
  private seq = 0;

  constructor() {
    effect(() => {
      const id = this.publicId();
      untracked(() => void this.load(id));
    });
  }

  private async load(id: string): Promise<void> {
    const seq = ++this.seq;
    this.rows.set([]);
    this.error.set(false);
    try {
      const rows = await firstValueFrom(this.api.achievements(id));
      if (seq === this.seq) this.show(rows);
    } catch {
      // Блоку немає.
    }
  }

  /** Невідомі (новіші) ключі пропускаються. */
  private show(rows: AdminAchievementDto[]): void {
    this.rows.set(rows.filter((r) => achievementDef(r.key)));
  }

  protected async revoke(key: string): Promise<void> {
    const id = this.publicId();
    const saved = await openTextDialog<AdminAchievementDto[]>(this.dialog, {
      title: 'admin.users.achievements.revokeTitle',
      text: 'admin.users.achievements.revokeText',
      label: 'admin.users.achievements.reason',
      required: true,
      confirm: 'admin.users.achievements.revoke',
      submit: (reason) => this.api.revokeAchievement(id, key, reason ?? ''),
    });
    // Доки діалог був відкритий, картка могла перейти до іншої людини.
    if (!saved || saved instanceof DialogConflict || id !== this.publicId()) return;
    this.show(saved);
  }

  protected async restore(key: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(false);
    const id = this.publicId();
    try {
      const rows = await firstValueFrom(this.api.restoreAchievement(id, key));
      if (id === this.publicId()) this.show(rows);
    } catch {
      if (id === this.publicId()) this.error.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
