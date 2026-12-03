import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { openOptions } from '../../../../testing/mat-select';
import { TriSelect, type TriSelectOption, type TriSelectValue } from './tri-select';
import { OTHER_SYSTEM, systemsToTri, triToSystems, type SystemChoice } from './catalog-options';
import { UsageHints } from '../../../core/tour/usage-hints';

const OPTIONS: TriSelectOption<SystemChoice>[] = [
  { value: 1, label: 'D&D 5e' },
  { value: 2, label: 'Mörk Borg' },
  { value: 3, label: 'Fate' },
  { value: OTHER_SYSTEM, label: 'Інша система', divider: true },
];

/* eslint-disable no-restricted-syntax -- тестовий хост лише для цих тестів */
@Component({
  imports: [TriSelect],
  template: `<nri-tri-select
    label="Системи"
    [options]="options"
    [included]="v().included"
    [excluded]="v().excluded"
    [max]="max()"
    (changed)="v.set($event)"
  />`,
})
class Host {
  readonly options = OPTIONS;
  readonly v = signal<TriSelectValue<SystemChoice>>({ included: [], excluded: [] });
  readonly max = signal<number | null>(null);
}

describe('TriSelect', () => {
  let host: Host;
  let el: HTMLElement;
  let settle: () => Promise<void>;

  beforeEach(async () => {
    localStorage.removeItem('nri.hints.done');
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

  const select = () => el.querySelector<HTMLElement>('mat-select')!;
  const option = (options: HTMLElement[], text: string) =>
    options.find((o) => o.textContent!.includes(text))!;

  it('a click cycles: nothing → only → except → nothing', async () => {
    const options = await openOptions(select(), settle);
    const dnd = option(options, 'D&D');
    dnd.click();
    await settle();
    expect(host.v()).toEqual({ included: [1], excluded: [] });
    dnd.click();
    await settle();
    expect(host.v()).toEqual({ included: [], excluded: [1] });
    expect(dnd.classList.contains('nri-excluded')).toBe(true);
    expect(dnd.getAttribute('aria-selected')).toBe('false');
    dnd.click();
    await settle();
    expect(host.v()).toEqual({ included: [], excluded: [] });
    expect(dnd.classList.contains('nri-excluded')).toBe(false);
    expect(dnd.getAttribute('aria-selected')).toBe('false');
  });

  it('the field shows «only» names and «except …»; only exclusions — «Крім: …»', async () => {
    host.v.set({ included: [1], excluded: [2] });
    await settle();
    expect(select().textContent).toContain('D&D 5e');
    expect(select().textContent).toContain('common.triSelect.alsoExcept');
    host.v.set({ included: [], excluded: [2] });
    await settle();
    expect(el.querySelector('mat-form-field')!.classList).toContain('nri-tri-has-excluded');
  });

  it('with a full «only» list a click goes straight to «except»; both full — locked', async () => {
    host.max.set(1);
    host.v.set({ included: [1], excluded: [] });
    await settle();
    const options = await openOptions(select(), settle);
    option(options, 'Mörk').click();
    await settle();
    expect(host.v()).toEqual({ included: [1], excluded: [2] });
    expect(option(options, 'Fate').getAttribute('aria-disabled')).toBe('true');
  });

  it('the hint shows until the first exclusion, then nowhere; resetting the tutorial brings it back', async () => {
    const panel = () => document.getElementById(select().getAttribute('aria-controls')!)!;
    let options = await openOptions(select(), settle);
    expect(panel().querySelector('.nri-tri-hint')).not.toBeNull();
    const fate = option(options, 'Fate');
    fate.click();
    await settle();
    expect(panel().querySelector('.nri-tri-hint')).not.toBeNull();
    fate.click(); // перше виключення
    await settle();
    expect(panel().querySelector('.nri-tri-hint')).toBeNull();
    expect(JSON.parse(localStorage.getItem('nri.hints.done')!)).toEqual(['exclude']);
    TestBed.inject(UsageHints).reset();
    await settle();
    options = [...panel().querySelectorAll<HTMLElement>('mat-option')];
    expect(options.length).toBeGreaterThan(0);
    expect(panel().querySelector('.nri-tri-hint')).not.toBeNull();
  });

  it('the hint about the states is in the list', async () => {
    await openOptions(select(), settle);
    const panel = document.getElementById(select().getAttribute('aria-controls')!)!;
    expect(panel.querySelector('.nri-tri-hint')!.textContent).toContain('common.triSelect.hint');
    expect(panel.querySelector('.nri-tri-divider')).not.toBeNull();
  });
});

describe('catalog-options', () => {
  it('«other system» maps to otherSystem both ways', () => {
    expect(systemsToTri([1], [2], 'only')).toEqual({ included: [1, 'other'], excluded: [2] });
    expect(systemsToTri([], [], 'exclude')).toEqual({ included: [], excluded: ['other'] });
    expect(triToSystems({ included: [1, 'other'], excluded: [2] })).toEqual({
      systemIds: [1],
      excludeSystemIds: [2],
      otherSystem: 'only',
    });
    expect(triToSystems({ included: [], excluded: [] }).otherSystem).toBeUndefined();
  });
});
