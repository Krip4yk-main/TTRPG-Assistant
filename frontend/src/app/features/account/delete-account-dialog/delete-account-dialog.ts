import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { TranslatePipe } from '@ngx-translate/core';

export interface DeleteAccountDialogData {
  /** Персонал втрачає роль — і після відновлення теж. */
  staff: boolean;
  /** З екрана блокування: відновити можна лише після нього. */
  banned?: boolean;
}

/**
 * Підтвердження видалення акаунта (його можна відновити); закривається з `true`, якщо користувач
 * погодився.
 */
@Component({
  selector: 'nri-delete-account-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslatePipe],
  templateUrl: './delete-account-dialog.html',
  styleUrl: '../account-dialogs.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DeleteAccountDialog {
  protected readonly data = inject<DeleteAccountDialogData>(MAT_DIALOG_DATA);
}
