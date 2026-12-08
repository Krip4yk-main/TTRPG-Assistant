import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { filter, map } from 'rxjs';
import { chapterLink, NEWCOMER_CHAPTERS, NEWCOMERS_ROOT } from '../newcomers-chapters';

/** Розділ за адресою: `/newcomers/<path>` (без запиту й якоря); невідомий — огляд. */
export function chapterIndex(url: string): number {
  const path = url
    .split(/[?#]/)[0]!
    .slice(NEWCOMERS_ROOT.length)
    .replace(/^\/|\/$/g, '');
  const i = NEWCOMER_CHAPTERS.findIndex((c) => c.path === path);
  return i < 0 ? 0 : i;
}

/**
 * «Новачку» (План 73): вкладки розділів зверху, сам розділ і «Назад / Далі» внизу. Кожен
 * розділ — окрема адреса, тож ним можна поділитися, а «Назад» браузера працює звично.
 */
@Component({
  selector: 'nri-newcomers-shell',
  imports: [RouterLink, RouterLinkActive, RouterOutlet, MatIconModule, TranslatePipe],
  templateUrl: './newcomers-shell.html',
  styleUrl: './newcomers-shell.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewcomersShell {
  private readonly router = inject(Router);

  protected readonly chapters = NEWCOMER_CHAPTERS.map((c) => ({ ...c, link: chapterLink(c) }));

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  protected readonly index = computed(() => chapterIndex(this.url()));
  protected readonly prev = computed(() => this.chapters[this.index() - 1] ?? null);
  protected readonly next = computed(() => this.chapters[this.index() + 1] ?? null);
}
