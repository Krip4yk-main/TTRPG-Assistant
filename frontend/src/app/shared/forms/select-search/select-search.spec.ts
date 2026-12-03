import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatSelectModule } from '@angular/material/select';
import { provideTranslateService } from '@ngx-translate/core';
import { openOptions } from '../../../../testing/mat-select';
import { SelectSearch } from './select-search';
import { SystemSearchPipe } from './system-search.pipe';

const SYSTEMS = [
  { id: 1, name: 'D&D 5e (2014)', slug: 'dnd5e-2014' },
  { id: 2, name: 'Daggerheart', slug: 'daggerheart' },
  { id: 3, name: 'Savage Worlds', slug: 'savage-worlds' },
  { id: 4, name: 'Дике Поле', slug: 'dyke-pole' },
];

/* eslint-disable no-restricted-syntax -- тестовий хост лише для цих тестів */
@Component({
  imports: [MatSelectModule, ReactiveFormsModule, SelectSearch, SystemSearchPipe],
  template: `
    <mat-select class="many" multiple [formControl]="many">
      <nri-select-search />
      @for (s of systems; track s.id) {
        <mat-option [value]="s.id" [attr.data-search]="s.slug | systemSearch">{{
          s.name
        }}</mat-option>
      }
    </mat-select>
    <mat-select class="one" [formControl]="one">
      <nri-select-search />
      @for (s of systems; track s.id) {
        <mat-option [value]="s.id">{{ s.name }}</mat-option>
      }
    </mat-select>
  `,
})
class Host {
  readonly systems = SYSTEMS;
  readonly many = new FormControl<number[]>([1], { nonNullable: true });
  readonly one = new FormControl<number | null>(null);
  readonly ready = signal(true);
}

describe('SelectSearch', () => {
  let host: Host;
  let el: HTMLElement;
  let settle: () => Promise<void>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideTranslateService()],
    }).compileComponents();
    const fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    el = fixture.nativeElement as HTMLElement;
    settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      await new Promise((r) => setTimeout(r));
      fixture.detectChanges();
    };
    await settle();
  });

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((c) => (c.innerHTML = ''));
  });

  const panelOf = (select: HTMLElement) =>
    document.getElementById(select.getAttribute('aria-controls')!)!;
  const visible = (select: HTMLElement) =>
    [...panelOf(select).querySelectorAll<HTMLElement>('mat-option')]
      .filter((o) => !o.classList.contains('nri-filtered-out'))
      .map((o) => o.textContent!.trim());
  const type = async (select: HTMLElement, text: string) => {
    const input = panelOf(select).querySelector<HTMLInputElement>('.nri-select-search-input')!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    await settle();
    return input;
  };
  const CODES: Record<string, number> = {
    Enter: 13,
    Escape: 27,
    ArrowDown: 40,
    ArrowUp: 38,
    s: 83,
  };
  // keyCode — як у браузера: Material (Escape на оверлеї) читає саме його.
  const key = (target: HTMLElement, k: string) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, keyCode: CODES[k], bubbles: true, cancelable: true }),
    );

  it('the search field is focused on open and filters smartly (wrong layout, aliases, typos)', async () => {
    const many = el.querySelector<HTMLElement>('mat-select.many')!;
    await openOptions(many, settle);
    expect(document.activeElement?.classList.contains('nri-select-search-input')).toBe(true);
    expect(visible(many)).toHaveLength(4);
    await type(many, 'вфппук');
    expect(visible(many)).toEqual(['Daggerheart']);
    await type(many, 'шалені');
    expect(visible(many)).toEqual(['Savage Worlds']);
    await type(many, 'dyke');
    expect(visible(many)).toEqual(['Дике Поле']);
    await type(many, 'zzzz');
    expect(visible(many)).toEqual([]);
    expect(panelOf(many).textContent).toContain('common.listSearchEmpty');
  });

  it('a hidden selected option stays selected; Enter picks the first match', async () => {
    const many = el.querySelector<HTMLElement>('mat-select.many')!;
    await openOptions(many, settle);
    const input = await type(many, 'savage');
    key(input, 'Enter');
    await settle();
    expect(host.many.value).toEqual([1, 3]);
  });

  it('arrows move only through matching options', async () => {
    const one = el.querySelector<HTMLElement>('mat-select.one')!;
    await openOptions(one, settle);
    const input = await type(one, 'd');
    key(input, 'ArrowDown');
    key(input, 'Enter');
    await settle();
    // «d»: D&D, Daggerheart, Дике Поле (dyke) — другий видимий.
    expect(host.one.value).toBe(2);
  });

  it('typing on the closed field opens the list with the typed letter', async () => {
    const one = el.querySelector<HTMLElement>('mat-select.one')!;
    one.focus();
    key(one, 's');
    await settle();
    const input = panelOf(one).querySelector<HTMLInputElement>('.nri-select-search-input')!;
    expect(input.value).toBe('s');
    expect(visible(one)).toEqual(['Savage Worlds']);
    expect(host.one.value).toBeNull();
  });

  it('closing clears the search and shows every option again', async () => {
    const many = el.querySelector<HTMLElement>('mat-select.many')!;
    await openOptions(many, settle);
    const input = await type(many, 'savage');
    key(input, 'Escape');
    await settle();
    expect(many.getAttribute('aria-expanded')).toBe('false');
    await openOptions(many, settle);
    expect(visible(many)).toHaveLength(4);
  });

  it('multiple: after a click on an option the focus is back in the search (no hidden picks)', async () => {
    const many = el.querySelector<HTMLElement>('mat-select.many')!;
    const options = await openOptions(many, settle);
    await type(many, 'savage');
    options.find((o) => o.textContent!.includes('Savage'))!.click();
    await settle();
    expect(host.many.value).toEqual([1, 3]);
    expect(document.activeElement?.classList.contains('nri-select-search-input')).toBe(true);
    // Клавіша на полі (якщо фокус таки там) іде в пошук, а не до прихованих пунктів.
    many.focus();
    key(many, 'ArrowDown');
    await settle();
    expect(document.activeElement?.classList.contains('nri-select-search-input')).toBe(true);
  });

  it('Escape returns focus to the field; the search is not a Tab stop', async () => {
    const one = el.querySelector<HTMLElement>('mat-select.one')!;
    await openOptions(one, settle);
    const input = panelOf(one).querySelector<HTMLInputElement>('.nri-select-search-input')!;
    expect(input.tabIndex).toBe(-1);
    expect(input.getAttribute('role')).toBe('combobox');
    key(input, 'Escape');
    await settle();
    expect(document.activeElement).toBe(one);
  });
});
