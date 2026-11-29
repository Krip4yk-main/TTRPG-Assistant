import type { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import {
  DeleteAccountDialog,
  type DeleteAccountDialogData,
} from './delete-account-dialog/delete-account-dialog';
import {
  EraseAccountDialog,
  type EraseAccountDialogData,
} from './erase-account-dialog/erase-account-dialog';

/** Фокус — на заголовок: текст довгий, тож і екранний диктор, і телефон починають згори. */
const CONFIG = {
  autoFocus: 'first-heading',
  restoreFocus: true,
  width: '560px',
  maxWidth: 'calc(100vw - 32px)',
} as const;

/** Підтвердження видалення з можливістю відновити; `true` — погодились. */
export async function confirmDeleteAccount(
  dialog: MatDialog,
  data: DeleteAccountDialogData,
): Promise<boolean> {
  const ref = dialog.open<DeleteAccountDialog, DeleteAccountDialogData, boolean>(
    DeleteAccountDialog,
    { ...CONFIG, data, ariaDescribedBy: 'delete-account-text' },
  );
  return (await firstValueFrom(ref.afterClosed())) === true;
}

/** Підтвердження «Стерти назавжди» введенням ніка; `true` — нік збігся й кнопку натиснуто. */
export async function confirmEraseAccount(
  dialog: MatDialog,
  data: EraseAccountDialogData,
): Promise<boolean> {
  const ref = dialog.open<EraseAccountDialog, EraseAccountDialogData, boolean>(EraseAccountDialog, {
    ...CONFIG,
    data,
    ariaDescribedBy: 'erase-account-warning',
  });
  return (await firstValueFrom(ref.afterClosed())) === true;
}
