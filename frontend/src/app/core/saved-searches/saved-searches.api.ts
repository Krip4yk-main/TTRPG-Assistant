import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { SavedSearchesDto, SavedSearchInput, SavedSearchPatch } from '@nri/shared';

/** Тонкий шар над HTTP API збережених фільтрів; кожна зміна повертає весь список. */
@Injectable({ providedIn: 'root' })
export class SavedSearchesApi {
  private readonly http = inject(HttpClient);

  list(): Observable<SavedSearchesDto> {
    return this.http.get<SavedSearchesDto>('/api/me/saved-searches');
  }

  create(input: SavedSearchInput): Observable<SavedSearchesDto> {
    return this.http.post<SavedSearchesDto>('/api/me/saved-searches', input);
  }

  update(id: number, patch: SavedSearchPatch): Observable<SavedSearchesDto> {
    return this.http.patch<SavedSearchesDto>(`/api/me/saved-searches/${id}`, patch);
  }

  remove(id: number): Observable<SavedSearchesDto> {
    return this.http.delete<SavedSearchesDto>(`/api/me/saved-searches/${id}`);
  }
}
