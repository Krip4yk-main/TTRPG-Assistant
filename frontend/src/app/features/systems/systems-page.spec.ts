import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { CatalogDto } from '@nri/shared';
import { SystemsPage } from './systems-page';
import { CHUNK_SIZE } from '../../shared/load-more/chunked';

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
      isFan: false,
    },
    {
      id: 2,
      slug: 'homebrew',
      name: 'Своя',
      defaultGenreId: 10,
      diceRules: null,
      publisher: null,
      publisherUrl: null,
      isFan: false,
    },
    {
      id: 3,
      slug: 'uesrpg',
      name: 'UESRPG',
      defaultGenreId: 10,
      diceRules: null,
      publisher: 'Bethesda Softworks',
      publisherUrl: 'https://bethesda.net',
      isFan: true,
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
    expect(dnd.querySelector('a.find')!.getAttribute('href')).toBe('/games/system/dnd5e');
    expect(el.querySelector('[data-system="homebrew"]')!.textContent).toContain(
      'systems.noPublisher',
    );
    expect(el.querySelector('.disclaimer')!.textContent).toContain('systems.disclaimer');
    // Офіційна — без позначки фанатської.
    expect(dnd.querySelector('.fan')).toBeNull();
    expect(dnd.textContent).toContain('systems.publisher');
    // Фанатська: позначка, «правовласник світу» з одним посиланням (на нього) і примітка.
    const fan = el.querySelector('[data-system="uesrpg"]')!;
    expect(fan.querySelector('.fan')!.textContent).toContain('systems.fan');
    expect(fan.textContent).toContain('systems.worldOwner');
    expect(fan.querySelector('.fan-note')!.textContent).toContain('systems.fanNote');
    const fanLinks = [...fan.querySelectorAll<HTMLAnchorElement>('a[href^="https://"]')];
    expect(fanLinks.map((a) => a.href)).toEqual(['https://bethesda.net/']);
  });

  it('a long catalog is shown in portions without new requests', async () => {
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
    const http = TestBed.inject(HttpTestingController);
    const many = Array.from({ length: CHUNK_SIZE + 5 }, (_, i) => ({
      ...catalog.systems[0]!,
      id: 100 + i,
      slug: `s${i}`,
    }));
    http.expectOne('/api/catalog').flush({ ...catalog, systems: many });
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('li.system')).toHaveLength(CHUNK_SIZE);
    el.querySelector<HTMLButtonElement>('nri-load-more button')!.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('li.system')).toHaveLength(CHUNK_SIZE + 5);
    expect(el.querySelector('nri-load-more')).toBeNull();
    http.verify();
  });
});
