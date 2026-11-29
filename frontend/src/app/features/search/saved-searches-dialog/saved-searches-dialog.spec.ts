import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { SavedSearchDto, SavedSearchesDto, SearchFiltersInput } from '@nri/shared';
import { SavedSearchesDialog, type SavedSearchesDialogData } from './saved-searches-dialog';

const URL = '/api/me/saved-searches';
const current: SearchFiltersInput = { format: 'online', calendar: { mode: 'off' } };
const item = (id: number, over: Partial<SavedSearchDto> = {}): SavedSearchDto => ({
  id,
  name: `Фільтр ${id}`,
  filters: { format: 'online' },
  notify: false,
  createdAt: '2026-11-29T10:00:00.000Z',
  ...over,
});
const list = (
  items: SavedSearchDto[],
  discovery = { site: false, telegram: false },
): SavedSearchesDto => ({ items, max: 5, discovery });

describe('SavedSearchesDialog', () => {
  let fixture: ComponentFixture<SavedSearchesDialog>;
  let http: HttpTestingController;
  let el: HTMLElement;
  const close = vi.fn();
  const open = vi.fn();

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  };

  async function create(dto: SavedSearchesDto, data: Partial<SavedSearchesDialogData> = {}) {
    close.mockReset();
    open.mockReset();
    await TestBed.configureTestingModule({
      imports: [SavedSearchesDialog],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        { provide: MatDialogRef, useValue: { close } },
        {
          provide: MAT_DIALOG_DATA,
          useValue: { focus: 'save', current, invalidDates: false, ...data },
        },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(SavedSearchesDialog);
    const { dialog } = fixture.componentInstance as unknown as { dialog: { open: unknown } };
    vi.spyOn(dialog as { open: () => unknown }, 'open').mockImplementation(open);
    el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    await settle();
    http.expectOne(URL).flush(dto);
    await settle();
  }

  afterEach(() => {
    http.verify();
    el.remove();
  });

  const q = <T extends HTMLElement>(s: string) => el.querySelector<T>(s);
  const type = async (selector: string, value: string) => {
    const input = q<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const click = async (selector: string) => {
    q<HTMLElement>(selector)!.click();
    await settle();
  };
  const message = () => q('.message')?.textContent?.trim();
  const answer = async (req: { flush(b: object, o?: object): void }, b: object, o?: object) => {
    req.flush(b, o);
    await settle();
    await settle();
  };

  it('saves the current search under a name; focus starts on the name', async () => {
    await create(list([]));
    expect(document.activeElement).toBe(q('.name input'));
    expect(q('.name input')!.getAttribute('maxlength')).toBe('60');

    await click('.save-button');
    expect(q('.field-error')!.textContent).toContain('search.saved.nameRequired');

    await type('.name input', '  Вечірні  ');
    await click('.save-button');
    const req = http.expectOne({ method: 'POST', url: URL });
    expect(req.request.body).toEqual({ name: 'Вечірні', filters: current, notify: false });
    await answer(req, list([item(1)]));
    expect(message()).toBe('search.saved.done.saved');
    expect(q('[data-saved="1"]')).not.toBeNull();
    expect(q<HTMLInputElement>('.name input')!.value).toBe('');
  });

  it('turning the digest on explains beforehand that it turns the category on', async () => {
    await create(list([]));
    expect(q('#saved-notify-hint')!.textContent).toContain('search.saved.turnsOn');
    await click('.new-notify button');
    await type('.name input', 'А');
    await click('.save-button');
    const req = http.expectOne({ method: 'POST', url: URL });
    expect(req.request.body.notify).toBe(true);
    await answer(req, list([item(1, { notify: true })], { site: true, telegram: true }));
    expect(message()).toBe('search.saved.done.savedDiscovery');
    expect(el.textContent).not.toContain('search.saved.turnsOn');
  });

  it('category already on: no such hint; Telegram off — the digest is only on the site', async () => {
    await create(list([item(1, { notify: true })], { site: true, telegram: false }));
    expect(el.textContent).not.toContain('search.saved.turnsOn');
    expect(q('.site-only')!.querySelector('a')!.getAttribute('href')).toBe(
      '/settings/notifications',
    );
    expect(q('.muted-digest')).toBeNull();
  });

  it.each([
    ['five saved', [1, 2, 3, 4, 5].map((id) => item(id))],
    ['muted', [item(1, { notify: true })]],
  ])('the category hint is above the list: %s', async (_, items) => {
    await create(list(items));
    expect(q('.turns-on')).not.toBeNull();
  });

  it('digest on but the category off: says nothing comes and links to the settings', async () => {
    await create(list([item(1, { notify: true })]));
    expect(q('.muted-digest')!.querySelector('a')!.getAttribute('href')).toBe(
      '/settings/notifications',
    );
  });

  it('toggling the digest of a saved filter; an error puts the toggle back', async () => {
    await create(list([item(1)]));
    await click('[data-notify="1"] button');
    let req = http.expectOne({ method: 'PATCH', url: `${URL}/1` });
    expect(req.request.body).toEqual({ notify: true });
    await answer(req, list([item(1, { notify: true })], { site: true, telegram: true }));
    expect(message()).toBe('search.saved.done.notifyOnDiscovery');

    await click('[data-notify="1"] button');
    req = http.expectOne({ method: 'PATCH', url: `${URL}/1` });
    expect(req.request.body).toEqual({ notify: false });
    await answer(req, { error: { code: 'RATE_LIMITED' } }, { status: 429, statusText: 'x' });
    expect(message()).toBe('errors.RATE_LIMITED');
    expect(q('[data-notify="1"] button')!.getAttribute('aria-checked')).toBe('true');
  });

  it('five saved: no form; the server limit reloads the list', async () => {
    await create(list([1, 2, 3, 4].map((id) => item(id))));
    await type('.name input', 'П’ятий');
    await click('.save-button');
    http
      .expectOne({ method: 'POST', url: URL })
      .flush({ error: { code: 'SAVED_SEARCH_LIMIT' } }, { status: 409, statusText: 'x' });
    await settle();
    http.expectOne({ method: 'GET', url: URL }).flush(list([1, 2, 3, 4, 5].map((id) => item(id))));
    await settle();
    await settle();
    expect(message()).toBe('errors.SAVED_SEARCH_LIMIT');
    expect(q('.name')).toBeNull();
    expect(q('.limit')).not.toBeNull();
  });

  it('apply closes with the filter', async () => {
    await create(list([item(1)]), { focus: 'list' });
    expect(document.activeElement).toBe(q('.list-title'));
    await click('[data-saved="1"] .apply');
    expect(close).toHaveBeenCalledWith({ format: 'online' });
  });

  it('an unparsable filter can only be deleted', async () => {
    await create(list([item(1, { filters: null })]));
    expect(q('.broken')).not.toBeNull();
    expect(q('.apply')).toBeNull();
    expect(q('.rename-start')).toBeNull();
    expect(q('[data-notify]')).toBeNull();
    open.mockReturnValueOnce({ afterClosed: () => of(false) });
    await click('.remove');
    open.mockReturnValueOnce({ afterClosed: () => of(true) });
    await click('.remove');
    await answer(http.expectOne({ method: 'DELETE', url: `${URL}/1` }), list([]));
    expect(q('.empty')).not.toBeNull();
    expect(message()).toBe('search.saved.done.removed');
    expect(document.activeElement).toBe(q('.list-title'));
  });

  it('dates: already past in the list, fixed when saving, invalid — nothing to save', async () => {
    await create(
      list([
        item(1, { filters: { dateTo: '2020-01-01T00:00:00.000Z' } }),
        item(2, { filters: { dateFrom: '2020-01-01T00:00:00.000Z' } }),
      ]),
      { current: { dateTo: '2099-01-01T00:00:00.000Z' } },
    );
    expect(q('[data-saved="1"] .past')).not.toBeNull();
    expect(q('[data-saved="2"] .past')).toBeNull();
    expect(q('.dates-hint')).not.toBeNull();
    expect(q('.calendar-hint')).toBeNull();
    TestBed.resetTestingModule();
    el.remove();
    await create(list([]), { invalidDates: true });
    expect(q('.name')).toBeNull();
    expect(q('.invalid-dates')).not.toBeNull();
  });

  it('rename: Esc cancels only the renaming, Enter saves, an empty name is refused', async () => {
    await create(list([item(1)]));
    await click('.rename-start');
    expect(document.activeElement).toBe(q('.rename input'));
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const outer = vi.fn();
    el.addEventListener('keydown', outer);
    q('.rename input')!.dispatchEvent(escape);
    await settle();
    expect(outer).not.toHaveBeenCalled();
    expect(q('.rename')).toBeNull();
    expect(document.activeElement).toBe(q('.rename-start'));

    await click('.rename-start');
    await type('.rename input', ' ');
    await click('.rename button[type="submit"]');
    expect(q('.rename .field-error')).not.toBeNull();
    await type('.rename input', 'Нова назва');
    await click('.rename button[type="submit"]');
    const req = http.expectOne({ method: 'PATCH', url: `${URL}/1` });
    expect(req.request.body).toEqual({ name: 'Нова назва' });
    await answer(req, list([item(1, { name: 'Нова назва' })]));
    expect(q('.item-name')!.textContent).toBe('Нова назва');
  });

  it('a failed load offers a retry', async () => {
    await create(list([]));
    const cmp = fixture.componentInstance as unknown as { load(): Promise<void> };
    void cmp.load();
    http.expectOne(URL).flush({}, { status: 500, statusText: 'x' });
    await settle();
    await click('.load-error button');
    http.expectOne(URL).flush(list([item(3)]));
    await settle();
    expect(q('[data-saved="3"]')).not.toBeNull();
  });
});
