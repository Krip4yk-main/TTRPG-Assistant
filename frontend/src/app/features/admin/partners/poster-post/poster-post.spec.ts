import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import type { PosterPostDto } from '@nri/shared';
import { of } from 'rxjs';
import { AdminPosterPost } from './poster-post';

const draft: PosterPostDto = {
  channel: true,
  week: '2026-12-14',
  count: 2,
  text: 'Афіша партнерів на тиждень\n\n• сб, 19 грудня, 18:30 — Турнір (Гільдія, Київ)',
  state: null,
  postedAt: null,
};

describe('AdminPosterPost', () => {
  let fixture: ComponentFixture<AdminPosterPost>;
  let http: HttpTestingController;
  let el: HTMLElement;
  const confirm = vi.fn(() => ({ afterClosed: () => of(true) }));

  async function create(dto: PosterPostDto) {
    TestBed.configureTestingModule({
      imports: [AdminPosterPost],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        { provide: MatDialog, useValue: { open: confirm } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminPosterPost);
    el = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    http.expectOne('/api/admin/poster-post').flush(dto);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.state, .no-channel')).not.toBeNull();
    });
  }
  afterEach(() => http.verify());

  it('shows the prepared text and publishes after confirmation', async () => {
    await create(draft);
    expect(el.querySelector('pre.text')!.textContent).toContain('Турнір');
    el.querySelector<HTMLButtonElement>('button.publish')!.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    const req = http.expectOne('/api/admin/poster-post');
    expect(req.request.method).toBe('POST');
    req.flush({ ...draft, state: 'pending' });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('[data-state="pending"]')).not.toBeNull();
    });
    expect(el.querySelector('button.publish')).toBeNull();
  });

  it('no channel on the server — nothing to publish', async () => {
    await create({ ...draft, channel: false });
    expect(el.querySelector('.no-channel')).not.toBeNull();
    expect(el.querySelector('button.publish')).toBeNull();
  });
});
