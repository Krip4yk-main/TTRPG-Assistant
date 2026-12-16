import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { CabinetPartnerDto } from '@nri/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { PartnerCabinet } from './partner-cabinet';

const partner = (patch: Partial<CabinetPartnerDto> = {}): CabinetPartnerDto => ({
  id: 3,
  name: 'Крамниця',
  kind: 'shop',
  city: 'Київ',
  description: 'Кубики',
  logoUrl: null,
  websiteUrl: null,
  contacts: '',
  verified: true,
  role: 'owner',
  canEditProfile: true,
  liveTypes: ['listing', 'poster'],
  team: [{ publicId: 'c1', nickname: 'Олена', canEditProfile: false }],
  items: [],
  ...patch,
});

describe('PartnerCabinet', () => {
  let http: HttpTestingController;

  async function create(items: CabinetPartnerDto[]) {
    TestBed.configureTestingModule({
      imports: [PartnerCabinet],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        { provide: AuthStore, useValue: { me: signal({ publicId: 'me1' }) } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(PartnerCabinet);
    fixture.detectChanges();
    http.expectOne('/api/partner-cabinet').flush({ items });
    const el = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelector('[role="status"]')).toBeNull();
    });
    return { fixture, el };
  }
  afterEach(() => http.verify());

  it('owner: sections of live types, verified mark, profile saved trimmed, team with rights', async () => {
    const { fixture, el } = await create([partner()]);
    expect(el.querySelector('.verified')).not.toBeNull();
    const links = [...el.querySelectorAll<HTMLAnchorElement>('a.section')].map((a) =>
      a.getAttribute('href'),
    );
    expect(links).toEqual(['/my-clubs/3/poster']);
    expect(el.querySelector('[data-member="c1"]')).not.toBeNull();
    const city = el.querySelector<HTMLInputElement>('input[name="city3"]')!;
    city.value = ' Львів ';
    city.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('button.save-profile')!.click();
    const req = http.expectOne('/api/partner-cabinet/3/profile');
    expect(req.request.body).toEqual({
      description: 'Кубики',
      city: 'Львів',
      logoUrl: null,
      websiteUrl: null,
      contacts: '',
    });
    req.flush(partner({ city: 'Львів' }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.textContent).toContain('partnerCabinet.done.profile');
    });
  });

  it('coordinator without rights: no profile, no team, can leave', async () => {
    const { fixture, el } = await create([
      partner({ role: 'coordinator', canEditProfile: false, team: [] }),
    ]);
    expect(el.querySelector('form.profile')).toBeNull();
    expect(el.querySelector('.team')).toBeNull();
    el.querySelector<HTMLButtonElement>('button.leave')!.click();
    http.expectOne('/api/partner-cabinet/3/team/me1').flush({ partner: null });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('[data-partner="3"]')).toBeNull();
    });
  });
});
