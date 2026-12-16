import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { ClubMembershipDto, OwnedClubDto } from '@nri/shared';
import { MyClubs } from './my-clubs';

const owned: OwnedClubDto = {
  club: { id: 1, name: 'Дракон', city: 'Львів', logoUrl: null },
  live: true,
  gms: [
    {
      gm: { publicId: 'gm1', nickname: 'Олена', avatarUrl: null },
      status: 'accepted',
      invitedAt: '2026-12-16T10:00:00.000Z',
    },
  ],
};
const invite: ClubMembershipDto = {
  club: { id: 2, name: 'Брама', city: null, logoUrl: null },
  owner: { publicId: 'own', nickname: 'Іван', avatarUrl: null },
  status: 'invited',
  live: true,
};

describe('MyClubs', () => {
  let fixture: ComponentFixture<MyClubs>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const eventually = (check: () => void) =>
    vi.waitFor(async () => {
      await settle();
      check();
    });

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [MyClubs],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MyClubs);
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/clubs/mine').flush({ items: [owned] });
    http.expectOne('/api/clubs/memberships').flush({ items: [invite] });
    await eventually(() => expect(el.querySelector('[data-club="1"]')).not.toBeNull());
  });

  afterEach(() => http.verify());

  it('shows owned clubs with their GMs and invitations to answer', () => {
    const club = el.querySelector<HTMLElement>('[data-club="1"]')!;
    expect(club.textContent).toContain('Олена');
    expect(club.textContent).toContain('clubs.statuses.accepted');
    const m = el.querySelector<HTMLElement>('[data-membership="2"]')!;
    expect(m.textContent).toContain('Брама');
    expect(m.querySelector('button.accept')).not.toBeNull();
    expect(m.querySelector('button.decline')).not.toBeNull();
  });

  it('the owner invites a GM by nickname', async () => {
    const input = el.querySelector<HTMLInputElement>('input.invite-input')!;
    input.value = ' Петро ';
    input.dispatchEvent(new Event('input'));
    await settle();
    el.querySelector<HTMLFormElement>('form.invite')!.dispatchEvent(new Event('submit'));
    await settle();
    const req = http.expectOne('/api/clubs/1/gms');
    expect(req.request.body).toEqual({ nickname: 'Петро' });
    req.flush({ items: [owned] });
    await eventually(() => expect(el.textContent).toContain('clubs.done.invited'));
  });

  it('an unknown nickname shows a clear message', async () => {
    const input = el.querySelector<HTMLInputElement>('input.invite-input')!;
    input.value = 'nobody';
    input.dispatchEvent(new Event('input'));
    await settle();
    el.querySelector<HTMLFormElement>('form.invite')!.dispatchEvent(new Event('submit'));
    await settle();
    http
      .expectOne('/api/clubs/1/gms')
      .flush(
        { error: { code: 'NOT_FOUND', details: { reason: 'user' } } },
        { status: 404, statusText: 'NF' },
      );
    await eventually(() => expect(el.textContent).toContain('clubs.errors.userNotFound'));
  });

  it('the GM accepts an invitation', async () => {
    el.querySelector<HTMLButtonElement>('[data-membership="2"] button.accept')!.click();
    await settle();
    const req = http.expectOne('/api/clubs/2/accept');
    expect(req.request.method).toBe('POST');
    req.flush({ items: [{ ...invite, status: 'accepted' }] });
    await eventually(() =>
      expect(el.querySelector('[data-membership="2"] button.leave')).not.toBeNull(),
    );
  });
});
