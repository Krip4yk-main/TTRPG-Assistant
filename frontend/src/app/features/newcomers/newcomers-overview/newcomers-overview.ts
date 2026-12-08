import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { chapterLink, NEWCOMER_CHAPTERS } from '../newcomers-chapters';

const byKey = (key: string) => chapterLink(NEWCOMER_CHAPTERS.find((c) => c.key === key)!);

/** Три стежки за досвідом: розділ, з якого варто почати. */
const PATHS = [
  { key: 'zero', icon: 'emoji_people', link: byKey('whatIs') },
  { key: 'heard', icon: 'eco', link: byKey('firstGame') },
  { key: 'bg3', icon: 'sports_esports', link: byKey('afterBg3') },
] as const;

/** Огляд «Новачку» (План 73): з чого почати, найкоротший шлях до гри, перелік розділів. */
@Component({
  selector: 'nri-newcomers-overview',
  imports: [RouterLink, MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './newcomers-overview.html',
  styleUrl: './newcomers-overview.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewcomersOverview {
  protected readonly paths = PATHS;
  protected readonly chapters = NEWCOMER_CHAPTERS.filter((c) => c.key !== 'overview').map((c) => ({
    ...c,
    link: chapterLink(c),
  }));
}
