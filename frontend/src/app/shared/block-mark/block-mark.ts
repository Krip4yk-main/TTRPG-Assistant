import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';

/** Попередження про заблоковану людину (лише тому, хто заблокував); текст — вміст. */
@Component({
  selector: 'nri-block-mark',
  imports: [MatIconModule],
  templateUrl: './block-mark.html',
  styleUrl: './block-mark.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BlockMark {}
