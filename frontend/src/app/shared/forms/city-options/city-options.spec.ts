import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatInputModule } from '@angular/material/input';
import { provideTranslateService } from '@ngx-translate/core';
import cities from '../../../../assets/data/ua-cities.json';
import { CityOptions } from './city-options';
import { cityCenters, findCities, isKnownCity, type UaCity } from './ua-cities';

const LIST = cities as UaCity[];

describe('ua-cities (КАТОТТГ)', () => {
  it('the list: ~460 cities, Kyiv first, every oblast centre once with its oblast', () => {
    expect(LIST.length).toBeGreaterThan(450);
    expect(LIST[0]).toEqual({ n: 'Київ', c: 1 });
    const centers = cityCenters(LIST);
    expect(centers.map((c) => c.n)).toContain('Львів');
    expect(centers.find((c) => c.n === 'Миколаїв')!.o).toBe('Миколаївська');
    expect(centers.filter((c) => c.n === 'Миколаїв')).toHaveLength(1);
  });

  it('finds with the oblast, typos, the other layout and latin; centres first among equals', () => {
    const names = (q: string) => findCities(LIST, q).map((c) => `${c.n}|${c.o ?? ''}`);
    expect(names('біла ц')[0]).toBe('Біла Церква|Київська');
    expect(names('kmdsd')[0]).toBe('Львів|Львівська');
    expect(names('lviv')[0]).toBe('Львів|Львівська');
    expect(names('харкві')[0]).toBe('Харків|Харківська');
    expect(names('миколаїв').slice(0, 2)).toEqual(['Миколаїв|Миколаївська', 'Миколаїв|Львівська']);
    expect(findCities(LIST, '')).toEqual([]);
    expect(isKnownCity(LIST, ' київ ')).toBe(true);
    expect(isKnownCity(LIST, 'Нове Село Х')).toBe(false);
  });
});

/* eslint-disable no-restricted-syntax -- тестовий хост лише для цих тестів */
@Component({
  imports: [MatAutocompleteModule, MatInputModule, CityOptions],
  template: `<input
      #cityInput
      matInput
      [matAutocomplete]="cityOpts.panel()"
      [value]="city()"
    /><nri-city-options #cityOpts [for]="cityInput" (picked)="city.set($event)" />`,
})
class Host {
  readonly city = signal('');
}

describe('CityOptions', () => {
  it('loads the list on first focus; centres when empty; typed text can be used as written', async () => {
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideTranslateService()],
    }).compileComponents();
    const fixture = TestBed.createComponent(Host);
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    const http = TestBed.inject(HttpTestingController);
    const input = (fixture.nativeElement as HTMLElement).querySelector('input')!;
    input.dispatchEvent(new Event('focus'));
    input.dispatchEvent(new Event('focusin'));
    http.expectOne('/assets/data/ua-cities.json').flush(LIST);
    await settle();
    const options = () => [...document.querySelectorAll<HTMLElement>('.nri-city-panel mat-option')];
    expect(document.querySelector('.nri-city-panel mat-optgroup')!.textContent).toContain(
      'common.city.centers',
    );
    expect(options()[0]!.textContent).toContain('Київ');

    input.value = 'Мала Вис';
    input.dispatchEvent(new Event('input'));
    await settle();
    expect(options()[0]!.textContent).toContain('Мала Виска');
    expect(options().at(-1)!.textContent).toContain('common.city.useTyped');
    options()[0]!.click();
    await settle();
    expect(fixture.componentInstance.city()).toBe('Мала Виска');
    http.verify();
  });
});
