import { TestBed } from '@angular/core/testing';
import { MatIconRegistry } from '@angular/material/icon';
import { provideHttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { STAR_ICON, registerStarIcon } from './star-icon';

describe('registerStarIcon', () => {
  it('registers the rating star as an svg icon with a single star path', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    TestBed.runInInjectionContext(() => registerStarIcon());
    const svg = await firstValueFrom(TestBed.inject(MatIconRegistry).getNamedSvgIcon(STAR_ICON));
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.querySelectorAll('path')).toHaveLength(1);
  });
});
