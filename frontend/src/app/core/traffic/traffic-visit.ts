import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { VisitInput } from '@nri/shared';
import { TrafficOrigin } from './traffic-origin';

/** Повідомляє серверу про відкриття сайту за посиланням: лише назва джерела. */
@Injectable({ providedIn: 'root' })
export class TrafficVisit {
  private readonly http = inject(HttpClient);
  private readonly origin = inject(TrafficOrigin);

  /** Після першого запиту `/api/me` (він ставить куку CSRF). Збій — без повтору й повідомлень. */
  report(): void {
    const { source, visit } = this.origin;
    if (!visit || !source || source === 'none') return;
    this.http.post('/api/visits', { source } satisfies VisitInput).subscribe({ error: () => null });
  }
}
