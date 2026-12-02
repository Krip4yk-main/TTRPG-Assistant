import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { CatalogDto } from '@nri/shared';
import { SystemsPage } from './systems-page';

const catalog: CatalogDto = {
  systems: [
    {
      id: 1,
      slug: 'dnd5e',
      name: 'D&D 5e',
      defaultGenreId: 10,
      diceRules: null,
      publisher: 'Wizards of the Coast',
      publisherUrl: 'https://dnd.wizards.com',
    },
    {
      id: 2,
      slug: 'homebrew',
      name: 'Своя',
      defaultGenreId: 10,
      diceRules: null,
      publisher: null,
      publisherUrl: null,
    },
  ],
  genres: [],
  contentWarnings: [],
};

describe('SystemsPage', () => {
  it('lists systems with the rights holder link, a search link and the disclaimer', async () => {
    await TestBed.configureTestingModule({
      imports: [SystemsPage],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(SystemsPage);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/catalog').flush(catalog);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const dnd = el.querySelector('[data-system="dnd5e"]')!;
    const link = dnd.querySelector<HTMLAnchorElement>('.publisher a')!;
    expect(link.href).toBe('https://dnd.wizards.com/');
    expect(link.rel).toBe('noopener noreferrer');
    expect(link.target).toBe('_blank');
    expect(dnd.querySelector('a.find')!.getAttribute('href')).toBe('/games?systems=1');
    expect(el.querySelector('[data-system="homebrew"]')!.textContent).toContain(
      'systems.noPublisher',
    );
    expect(el.querySelector('.disclaimer')!.textContent).toContain('systems.disclaimer');
  });
});
