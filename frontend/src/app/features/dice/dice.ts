import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { DiceStats, GameRollDto, GameRollsDto } from '@nri/shared';

/** Кидки кубиків гри (`/api/games/:id/rolls`). */
@Injectable({ providedIn: 'root' })
export class DiceApi {
  private readonly http = inject(HttpClient);

  /** Сторінка стрічки, нові першими; `before` — лише старіші за цей id. */
  list(gameId: number, before?: number): Observable<GameRollsDto> {
    return this.http.get<GameRollsDto>(`/api/games/${gameId}/rolls`, {
      params: before === undefined ? {} : { before },
    });
  }

  roll(gameId: number, expression: string, hidden = false): Observable<GameRollDto> {
    return this.http.post<GameRollDto>(`/api/games/${gameId}/rolls`, {
      expression,
      ...(hidden ? { hidden: true } : {}),
    });
  }
}

const percent = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });

/** Імовірність людською мовою: «23,4%», «<0,1%», «>99,9%». */
export function formatChance(p: number): string {
  if (p >= 1) return '100%';
  if (p <= 0) return '0%';
  if (p < 0.0005) return '<0,1%';
  if (p > 0.9995) return '>99,9%';
  return `${percent.format(p * 100)}%`;
}

/** Середнє з одним знаком після коми. */
export function formatMean(n: number): string {
  return percent.format(n);
}

export interface Bar {
  from: number;
  to: number;
  /** Висота відносно найвищого стовпчика, 0…1. */
  height: number;
}

/**
 * Розподіл стовпчиками: не більше `max`; широкі діапазони групуються. Висота — середня
 * ймовірність одного значення в групі: остання група буває вужчою (1d100 по 3 → 34-та лише
 * «100»), і сума зробила б рівномірний розподіл «нерівним».
 */
export function histogram(stats: DiceStats, max = 40): Bar[] {
  const n = stats.dist.length;
  const width = Math.ceil(n / max);
  const bars: { from: number; to: number; p: number }[] = [];
  for (let i = 0; i < n; i += width) {
    const end = Math.min(n, i + width);
    let p = 0;
    for (let j = i; j < end; j++) p += stats.dist[j]!;
    bars.push({ from: stats.min + i, to: stats.min + end - 1, p: p / (end - i) });
  }
  const top = Math.max(...bars.map((b) => b.p)) || 1;
  return bars.map((b) => ({ from: b.from, to: b.to, height: b.p / top }));
}
