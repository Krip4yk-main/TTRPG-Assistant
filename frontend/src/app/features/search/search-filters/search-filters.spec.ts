import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { EMPTY_FILTERS, type SearchFilterState } from '../search-query';
import { SearchFilters } from './search-filters';

describe('SearchFilters — reset all, groups and fields', () => {
  let fixture: ComponentFixture<SearchFilters>;
  let el: HTMLElement;
  let patches: Partial<SearchFilterState>[];
  let resets: number;

  async function render(f: Partial<SearchFilterState>): Promise<void> {
    fixture.componentRef.setInput('filters', { ...EMPTY_FILTERS, ...f });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SearchFilters],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(SearchFilters);
    el = fixture.nativeElement as HTMLElement;
    patches = [];
    resets = 0;
    fixture.componentInstance.changed.subscribe((p) => patches.push(p));
    fixture.componentInstance.resetAll.subscribe(() => resets++);
  });

  const groupReset = (g: string) =>
    el.querySelector<HTMLButtonElement>(`button.group-reset[data-group="${g}"]`);

  it('nothing chosen — no reset buttons anywhere', async () => {
    await render({});
    expect(el.querySelectorAll('button.reset')).toHaveLength(0);
    expect(el.querySelectorAll('button.group-reset')).toHaveLength(0);
    expect(el.querySelectorAll('nri-field-clear')).toHaveLength(0);
  });

  it('«Reset filters» is at the top and at the bottom of the panel', async () => {
    await render({ kind: 'oneshot' });
    const buttons = [...el.querySelectorAll<HTMLButtonElement>('button.reset')];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]!.classList).toContain('reset-top');
    buttons[0]!.click();
    buttons[1]!.click();
    expect(resets).toBe(2);
  });

  it('a group reset clears only that group; other groups keep their filters', async () => {
    await render({ kind: 'oneshot', excludeGenreIds: [3], otherSystem: 'exclude', city: 'Львів' });
    expect(groupReset('game')).not.toBeNull();
    expect(groupReset('place')).not.toBeNull();
    expect(groupReset('dates')).toBeNull();
    groupReset('game')!.click();
    expect(patches.at(-1)).toEqual({
      systemIds: [],
      excludeSystemIds: [],
      otherSystem: undefined,
      genreIds: [],
      excludeGenreIds: [],
      kind: undefined,
      sessionsEstimates: [],
      playStyles: [],
      experience: undefined,
      language: undefined,
    });
    groupReset('place')!.click();
    expect(patches.at(-1)).toMatchObject({ city: undefined, format: undefined });
  });

  it('«up to, UAH» is shown only with «paid only»; another mode drops the limit', async () => {
    const priceMax = () => el.querySelector('input[name="priceMax"]');
    await render({});
    expect(priceMax()).toBeNull();
    await render({ priceMode: 'free' });
    expect(priceMax()).toBeNull();
    await render({ priceMode: 'paid', priceMax: 300 });
    expect(priceMax()).not.toBeNull();
    (fixture.componentInstance as unknown as { onPriceMode(m: string): void }).onPriceMode('any');
    expect(patches.at(-1)).toEqual({ priceMode: 'any', priceMax: undefined });
    (fixture.componentInstance as unknown as { onPriceMode(m: string): void }).onPriceMode('paid');
    expect(patches.at(-1)).toEqual({ priceMode: 'paid' });
  });

  it('every set field has its own clear button', async () => {
    await render({
      kind: 'campaign',
      city: 'Київ',
      platform: 'Discord',
      excludePlatform: true,
      dateFrom: '2026-12-10',
      priceMode: 'paid',
      priceMax: 300,
      genreIds: [1],
    });
    const clears = [...el.querySelectorAll<HTMLElement>('nri-field-clear')];
    // Тип, місто, платформа, дата «від», ціна, ціна до, жанри.
    expect(clears).toHaveLength(7);
    const clear = (label: string) =>
      clears
        .find((c) =>
          c.closest('mat-form-field')!.querySelector('mat-label')!.textContent!.includes(label),
        )!
        .querySelector('button')!;
    clear('search.filters.platform').click();
    expect(patches.at(-1)).toEqual({ platform: undefined, excludePlatform: false });
    clear('search.filters.kind').click();
    expect(patches.at(-1)).toEqual({ kind: undefined });
    clear('search.filters.genres').click();
    expect(patches.at(-1)).toEqual({ genreIds: [], excludeGenreIds: [] });
  });
});
