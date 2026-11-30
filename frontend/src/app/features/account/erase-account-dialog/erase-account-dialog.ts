import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';

export interface EraseAccountDialogData {
  /** `null` — ніка немає: замість нього вводиться слово «СТЕРТИ». */
  nickname: string | null;
  /** Акаунт уже видалено (сторінка відновлення): ігри й заявки зачепило ще видалення. */
  alreadyDeleted: boolean;
  staff: boolean;
  /** З екрана блокування: воно лишається. */
  banned?: boolean;
}

/** Без пробілів по краях і без регістру (клавіатура телефона ставить велику літеру сама). */
const norm = (s: string) => s.trim().normalize('NFC').toLocaleLowerCase('uk');

/**
 * «Стерти назавжди»: незворотно, тож кнопка вимкнена, доки не введено свій нік, а Enter у полі
 * нічого не робить. Закривається з `true`; сам запит робить викликач.
 */
@Component({
  selector: 'nri-erase-account-dialog',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    TranslatePipe,
  ],
  templateUrl: './erase-account-dialog.html',
  styleUrl: '../account-dialogs.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EraseAccountDialog {
  protected readonly data = inject<EraseAccountDialogData>(MAT_DIALOG_DATA);
  private readonly translate = inject(TranslateService);
  /** Що саме треба ввести. */
  protected readonly expected: string =
    this.data.nickname ?? (this.translate.instant('account.erase.word') as string);
  protected readonly typed = new FormControl('', { nonNullable: true });
  private readonly value = toSignal(this.typed.valueChanges, { initialValue: '' });
  protected readonly matches = computed(() => norm(this.value()) === norm(this.expected));

  /** Поле — в кінці довгого тексту: у фокусі видно його цілком разом із рядком «збігається». */
  protected showField(status: HTMLElement): void {
    status.scrollIntoView({ block: 'nearest' });
  }
}
