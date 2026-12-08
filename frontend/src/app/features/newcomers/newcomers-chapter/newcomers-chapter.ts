import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { CHAPTER_SECTIONS } from '../newcomers-chapters';

/**
 * Розділ «Новачку», зібраний з частин (План 73): «Що таке НРІ», «Після Baldur's Gate 3», «Як знайти
 * гру тут». Яке саме — дані маршруту `chapter` (прив'язка вхідних даних з маршруту). Довгі
 * частини (словничок) — згорнуті «Детальніше».
 */
@Component({
  selector: 'nri-newcomers-chapter',
  imports: [NgTemplateOutlet, RouterLink, MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './newcomers-chapter.html',
  styleUrl: './newcomers-chapter.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewcomersChapter {
  readonly chapter = input.required<keyof typeof CHAPTER_SECTIONS>();

  protected readonly base = computed(() => `newcomers.guide.${this.chapter()}`);
  protected readonly sections = computed(() => CHAPTER_SECTIONS[this.chapter()]);
}
