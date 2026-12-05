import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, Validators } from '@angular/forms';
import { provideTranslateService } from '@ngx-translate/core';
import { timezoneValidator } from '../profile-validators';
import { timezoneLabel } from '@nri/shared';
import { TimezoneField } from './timezone-field';

/** Як поле показує пояс (без перекладів у тесті — місто латиницею). */
const label = (tz: string) => timezoneLabel(tz);

describe('TimezoneField', () => {
  let fixture: ComponentFixture<TimezoneField>;
  let tz: FormControl<string>;
  let el: HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const input = () => el.querySelector('input')!;
  const arrow = () => el.querySelector<HTMLButtonElement>('button.toggle')!;
  const options = () =>
    [...document.querySelectorAll<HTMLElement>('mat-option')].map((o) => o.textContent!.trim());
  const type = async (v: string) => {
    input().value = v;
    input().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [provideTranslateService()] });
    tz = new FormControl('Europe/Kyiv', {
      nonNullable: true,
      validators: [Validators.required, timezoneValidator],
    });
    fixture = TestBed.createComponent(TimezoneField);
    fixture.componentRef.setInput('control', tz);
    fixture.componentRef.setInput('label', 'l');
    fixture.componentRef.setInput('hint', 'h');
    fixture.componentRef.setInput('describedBy', 'd');
    el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    await settle();
  });
  afterEach(() => el.remove());

  it('the arrow opens all zones (ordered by UTC offset, minus first) even when one is chosen, and closes them', async () => {
    arrow().click();
    await settle();
    // Від «−» до «+»: перший — з найменшим зміщенням (UTC−11/−12), Київ — серед «+».
    expect(options()[0]).toMatch(/\(UTC−1[0-2]\)$/);
    expect(options().indexOf(label('Europe/Kyiv'))).toBeGreaterThan(
      options().indexOf(label('America/Toronto')),
    );
    expect(options().length).toBeGreaterThan(100);
    expect(options().filter((o) => o === label('Europe/Kyiv'))).toHaveLength(1);
    expect(options()).not.toContain('Europe/Moscow');
    arrow().click();
    await settle();
    expect(options()).toEqual([]);
  });

  it('the zone in the field is marked, even when it was not chosen from the list', async () => {
    const marked = () =>
      [...document.querySelectorAll<HTMLElement>('mat-option[aria-selected="true"]')].map((o) =>
        o.textContent!.trim(),
      );
    arrow().click();
    await settle();
    expect(marked()).toEqual([label('Europe/Kyiv')]);
    arrow().click();
    tz.setValue('Asia/Tokyo');
    await settle();
    arrow().click();
    await settle();
    expect(marked()).toEqual([label('Asia/Tokyo')]);
    expect(tz.value).toBe('Asia/Tokyo');
  });

  it('no native list; the input is described and not part of browser autofill', () => {
    expect(el.querySelector('datalist')).toBeNull();
    expect(input().hasAttribute('list')).toBe(false);
    expect(input().getAttribute('autocomplete')).toBe('off');
    expect(input().getAttribute('aria-describedby')).toContain('d');
    expect(arrow().tabIndex).toBe(-1);
  });

  it('typing filters; choosing sets the control; the next opening shows all again', async () => {
    input().focus();
    await type('new york');
    expect(options()).toEqual([label('America/New_York')]);
    document.querySelector<HTMLElement>('mat-option')!.click();
    await settle();
    expect(tz.value).toBe('America/New_York');
    arrow().click();
    await settle();
    // Знову весь список у тому самому порядку (обраний — позначений, не переставлений).
    expect(options()).toContain(label('America/New_York'));
    expect(options().length).toBeGreaterThan(100);
  });

  it('cleared: all zones, the required error', async () => {
    input().focus();
    await type('');
    expect(options().length).toBeGreaterThan(100);
    expect(el.textContent).toContain('profile.errors.REQUIRED');
  });

  it('an unknown or blocked zone — an error', async () => {
    for (const bad of ['Nope/Zone', 'Europe/Moscow']) {
      await type(bad);
      expect(el.textContent).toContain('profile.errors.TIMEZONE');
    }
  });
});
