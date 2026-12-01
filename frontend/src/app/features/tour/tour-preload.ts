import { inject, Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom, from, isObservable } from 'rxjs';

/**
 * Наперед завантажує код сторінок, на які вестимуть наступні кроки: поки людина читає картку,
 * «Далі» вже не чекатиме мережі. Помилка — тихо: сторінку завантажить сам перехід.
 */
@Injectable({ providedIn: 'root' })
export class TourPreload {
  private readonly router = inject(Router);
  private readonly done = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  /** `paths` — за порядком кроків; по одній, щоб не забивати повільну мережу. */
  ahead(paths: readonly string[]): void {
    const connection = (globalThis.navigator as { connection?: { saveData?: boolean } } | undefined)
      ?.connection;
    // Ощадний режим: лише найближча сторінка.
    for (const path of connection?.saveData ? paths.slice(0, 1) : paths) {
      if (this.done.has(path)) continue;
      this.done.add(path);
      this.queue = this.queue.then(() => this.load(path));
    }
  }

  private async load(path: string): Promise<void> {
    const route = this.router.config.find((r) => r.path === path.replace(/^\//, ''));
    try {
      const code: unknown = route?.loadComponent?.();
      await (isObservable(code) ? firstValueFrom(from(code)) : code);
    } catch {
      this.done.delete(path);
    }
  }
}
