import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import type { AdminAchievementDto } from '@nri/shared';
import { of } from 'rxjs';
import { AdminUserAchievements } from './admin-user-achievements';

const row = (over: Partial<AdminAchievementDto> = {}): AdminAchievementDto => ({
  key: 'first_session',
  earnedAt: '2026-01-01T00:00:00Z',
  revokedAt: null,
  ...over,
});
const URL = '/api/admin/users/abc/achievements';

describe('AdminUserAchievements', () => {
  let f: ComponentFixture<AdminUserAchievements>;
  let http: HttpTestingController;
  let result: unknown;
  const el = () => f.nativeElement as HTMLElement;
  const settle = async () => {
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
  };
  async function open(rows: AdminAchievementDto[] | null, canAct = true) {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        { provide: MatDialog, useValue: { open: () => ({ afterClosed: () => of(result) }) } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    f = TestBed.createComponent(AdminUserAchievements);
    f.componentRef.setInput('publicId', 'abc');
    f.componentRef.setInput('canAct', canAct);
    await settle();
    const req = http.expectOne(URL);
    if (rows) req.flush(rows);
    else req.flush(null, { status: 404, statusText: 'x' });
    await settle();
  }
  afterEach(() => http.verify());

  it('revoke shows the answer of the dialog; restore asks the server', async () => {
    result = [row({ revokedAt: '2026-02-01T00:00:00Z' })];
    await open([row(), row({ key: 'from_the_future' })]);
    expect(el().querySelectorAll('[data-achievement]')).toHaveLength(1);
    el().querySelector<HTMLButtonElement>('.revoke')!.click();
    await settle();
    expect(el().querySelector('.status')).not.toBeNull();
    el().querySelector<HTMLButtonElement>('.restore')!.click();
    http.expectOne(`${URL}/first_session/restore`).flush([row()]);
    await settle();
    expect(el().querySelector('.status')).toBeNull();
  });

  it('no rank — no buttons; an old server — no block', async () => {
    await open([row()], false);
    expect(el().querySelector('button')).toBeNull();
    TestBed.resetTestingModule();
    await open(null);
    expect(el().querySelector('section')).toBeNull();
  });
});
