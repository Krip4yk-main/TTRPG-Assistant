import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  TimePollAnswerCreatedDto,
  TimePollAnswerInput,
  TimePollCreateInput,
  TimePollCreatedDto,
  TimePollDto,
} from '@nri/shared';

/** «Спільний час» без входу (`/api/time-polls`). */
@Injectable({ providedIn: 'root' })
export class TimePollsApi {
  private readonly http = inject(HttpClient);

  create(input: TimePollCreateInput): Observable<TimePollCreatedDto> {
    return this.http.post<TimePollCreatedDto>('/api/time-polls', input);
  }

  get(token: string): Observable<TimePollDto> {
    return this.http.get<TimePollDto>(`/api/time-polls/${encodeURIComponent(token)}`);
  }

  answer(token: string, input: TimePollAnswerInput): Observable<TimePollAnswerCreatedDto> {
    return this.http.post<TimePollAnswerCreatedDto>(
      `/api/time-polls/${encodeURIComponent(token)}/answers`,
      input,
    );
  }

  update(token: string, id: number, input: TimePollAnswerInput): Observable<void> {
    return this.http.put<void>(`/api/time-polls/${encodeURIComponent(token)}/answers/${id}`, input);
  }

  removeAnswer(token: string, id: number, key: string): Observable<void> {
    return this.http.delete<void>(`/api/time-polls/${encodeURIComponent(token)}/answers/${id}`, {
      body: { key },
    });
  }

  remove(token: string, key: string): Observable<void> {
    return this.http.delete<void>(`/api/time-polls/${encodeURIComponent(token)}`, {
      body: { key },
    });
  }
}

/** Що цей браузер знає про опитування: своя відповідь і ключ творця. */
export interface TimePollKeys {
  answerId?: number;
  answerKey?: string;
  adminKey?: string;
}

const storageKey = (token: string) => `nri.timePoll.${token}`;

export function readTimePollKeys(token: string): TimePollKeys {
  try {
    const raw = localStorage.getItem(storageKey(token));
    const v = raw ? (JSON.parse(raw) as TimePollKeys) : {};
    return typeof v === 'object' && v !== null ? v : {};
  } catch {
    return {};
  }
}

export function writeTimePollKeys(token: string, patch: TimePollKeys): void {
  try {
    const next = { ...readTimePollKeys(token), ...patch };
    for (const k of Object.keys(next) as (keyof TimePollKeys)[]) {
      if (next[k] === undefined) delete next[k];
    }
    if (Object.keys(next).length) localStorage.setItem(storageKey(token), JSON.stringify(next));
    else localStorage.removeItem(storageKey(token));
  } catch {
    // Сховище недоступне: ключі житимуть до закриття сторінки.
  }
}

/** Дата `YYYY-MM-DD` + днів → `YYYY-MM-DD`. */
export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

const dayFormat = new Intl.DateTimeFormat('uk-UA', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** «сб, 6 груд.» для дня опитування. */
export function dayLabel(startDate: string, day: number): string {
  return dayFormat.format(new Date(`${addDays(startDate, day)}T00:00:00Z`));
}
