import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { OwnerPosterDto } from '@nri/shared';
import { ClubPoster } from './club-poster';

const dto: OwnerPosterDto = {
  live: true,
  items: [
    {
      id: 5,
      title: 'Турнір',
      description: '',
      date: '2026-12-19',
      startTime: '18:30',
      place: 'вул. Сонячна, 1',
      url: null,
    },
  ],
};

describe('ClubPoster', () => {
  let fixture: ComponentFixture<ClubPoster>;
  let http: HttpTestingController;
  let el: HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const type = async (selector: string, value: string) => {
    const input = el.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [ClubPoster],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ClubPoster);
    fixture.componentRef.setInput('id', '3');
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/clubs/3/poster').flush(dto);
    await vi.waitFor(async () => {
      await settle();
      expect(el.querySelector('[data-event="5"]')).not.toBeNull();
    });
  });
  afterEach(() => http.verify());

  it('adds an event with trimmed fields and an empty link as null', async () => {
    await type('input.title-input', ' Презентація ');
    await type('input.date', '2026-12-24');
    el.querySelector<HTMLButtonElement>('button.add')!.click();
    await settle();
    const req = http.expectOne('/api/clubs/3/poster');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      title: 'Презентація',
      date: '2026-12-24',
      startTime: '19:00',
      place: '',
      url: null,
      description: '',
    });
    req.flush(dto);
    await vi.waitFor(async () => {
      await settle();
      expect(el.textContent).toContain('clubPoster.done.added');
    });
  });

  it('shows the server reason when the partnership is not live', async () => {
    el.querySelector<HTMLButtonElement>('[data-event="5"] button.delete')!.click();
    await settle();
    http
      .expectOne('/api/clubs/3/poster/5')
      .flush(
        { error: { code: 'VALIDATION', details: { reason: 'poster_not_live' } } },
        { status: 400, statusText: 'Bad Request' },
      );
    await vi.waitFor(async () => {
      await settle();
      expect(el.textContent).toContain('clubPoster.errors.poster_not_live');
    });
  });

  it('a dead partnership hides the add form', async () => {
    fixture.componentRef.setInput('id', '4');
    await settle();
    http.expectOne('/api/clubs/4/poster').flush({ live: false, items: [] });
    await vi.waitFor(async () => {
      await settle();
      expect(el.querySelector('.not-live')).not.toBeNull();
    });
    expect(el.querySelector('form.add-form')).toBeNull();
  });
});
