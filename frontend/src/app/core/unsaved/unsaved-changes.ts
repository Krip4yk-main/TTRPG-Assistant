import { DestroyRef, Injectable, inject } from '@angular/core';

/** Незбережене на відкритій сторінці: редактори повідомляють, перехід «сам собою» спершу питає. */
@Injectable({ providedIn: 'root' })
export class UnsavedChanges {
  private readonly checks = new Set<() => boolean>();

  any(): boolean {
    return [...this.checks].some((check) => check());
  }

  add(check: () => boolean): () => void {
    this.checks.add(check);
    return () => this.checks.delete(check);
  }
}

/** У конструкторі редактора: чи є в ньому незбережене (доки редактор живий). */
export function trackUnsaved(check: () => boolean): void {
  inject(DestroyRef).onDestroy(inject(UnsavedChanges).add(check));
}
