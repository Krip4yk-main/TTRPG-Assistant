import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { RANK_APPEARANCE, byDanger } from '../../../../shared/action-rank';
import type {
  MyGameActionEvent,
  MyGameActionVm,
  MyGameItemVm,
} from '../../../../core/games/my-game-item.vm';
import type { MyGameItemSlot } from '../../../slots';
import { TruncateTooltip } from '../../../../shared/truncate-tooltip/truncate-tooltip';
import { isCardOpenClick } from '../../../shared/card-click';
import { LinePipe } from '../../../../core/i18n/line.pipe';
import { neonOf } from '../neon';
import { SceneAttachment } from '../attachment/scene-attachment';

/**
 * Слот `my-game-item` родини сцени: панель на стіні з лінією-акцентом кольору варіанта гри
 * (`data-neon`, той самий, що в картці пошуку; ті самі гачки декору `sc-d*` / `sc-p*`) — статус, позначки «давно не
 * проводилась / мертва / підозріла», дати й місця, заявки, дії внизу. Обкладинка — знімок за
 * кутом панелі (`nri-sc-attachment`, та сама поведінка, що в картці пошуку).
 */
@Component({
  selector: 'nri-sc-my-game-item',
  imports: [RouterLink, MatButtonModule, TranslatePipe, TruncateTooltip, LinePipe, SceneAttachment],
  templateUrl: './scene-my-game-item.html',
  styleUrl: './scene-my-game-item.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Клік по картці — як у картці пошуку; з клавіатури — посилання-назва.
  host: { '[attr.data-neon]': 'neon()', '(click)': 'onCardClick($event)' },
})
export class SceneMyGameItem implements MyGameItemSlot {
  readonly item = input.required<MyGameItemVm>();
  readonly busy = input(false);
  readonly action = output<MyGameActionEvent>();
  private readonly router = inject(Router);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  /** Вигляд кнопки за рангом дії (залита / обведена / текстова). */
  protected readonly appearance = RANK_APPEARANCE;
  /** Дії двома групами: звичайні й небезпечні (завжди останні, `byRank`); порожніх немає. */
  protected readonly actionGroups = computed(() => byDanger(this.item().actions));
  /** Колір неону за id гри (спільне правило з карткою пошуку). */
  protected readonly neon = computed(() => neonOf(this.item().id));

  /** Клік по назві робить її посилання: воно скасовує типову дію, тож сюди не доходить двічі. */
  protected onCardClick(event: MouseEvent): void {
    if (!isCardOpenClick(event, this.host, { respectSelection: true })) return;
    void this.router.navigate(this.item().link);
  }

  protected emit(a: MyGameActionVm): void {
    if (a.id !== 'edit') this.action.emit({ action: a.id });
  }
}
