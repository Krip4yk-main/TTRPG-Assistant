import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type { AdminSponsorDto } from '@nri/shared';
import { SocketService } from '../../../core/realtime/socket.service';
import { AdminSponsors } from './sponsors';

const base = { createdAt: '2026-11-28T10:00:00.000Z', updatedAt: '2026-11-28T10:00:00.000Z' };
const dice: AdminSponsorDto = {
  ...base,
  id: 1,
  name: 'Кубики',
  description: 'Крамниця кубиків.',
  logoUrl: 'https://img.example/dice.png',
  websiteUrl: 'https://dice.example/',
  sort: 0,
  status: 'published',
};
const tavern: AdminSponsorDto = {
  ...base,
  id: 2,
  name: 'Таверна',
  description: 'Простір для ігор.',
  logoUrl: 'https://img.example/tavern.png',
  websiteUrl: null,
  sort: 1,
  status: 'draft',
};
const BASE = '/api/admin/sponsors';

describe('AdminSponsors', () => {
  let fixture: ComponentFixture<AdminSponsors>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const overlay = () => document.querySelector<HTMLElement>('.cdk-overlay-container')!;
  const clearOverlay = () =>
    document.querySelectorAll('.cdk-overlay-container').forEach((c) => (c.innerHTML = ''));
  const row = (id: number) => el.querySelector<HTMLElement>(`[data-sponsor="${id}"]`)!;
  const dialogButton = (text: string) =>
    [...overlay().querySelectorAll<HTMLButtonElement>('mat-dialog-actions button')].find((b) =>
      b.textContent!.includes(text),
    )!;
  const typeIn = async (selector: string, value: string) => {
    const input = overlay().querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const submitDialog = async () => {
    overlay().querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit'));
    await settle();
  };
  const eventually = (check: () => void) =>
    vi.waitFor(() => {
      fixture.detectChanges();
      check();
    });

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AdminSponsors],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(),
            disconnect: vi.fn(),
            on: () => new Subject(),
            connected$: new Subject(),
            sessionLost$: new Subject(),
          },
        },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminSponsors);
    el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    await settle();
    http.expectOne(BASE).flush({ items: [dice, tavern] });
    await eventually(() => expect(row(2)).not.toBeNull());
  });

  afterEach(() => {
    http.verify();
    el.remove();
    clearOverlay();
  });

  it('lists all sponsors including drafts with their status; edges cannot move further', () => {
    expect(row(1).textContent).toContain('Кубики');
    expect(row(1).textContent).toContain('admin.sponsors.status.published');
    expect(row(2).classList).toContain('draft');
    expect(row(2).textContent).toContain('admin.sponsors.status.draft');
    expect(row(1).querySelector('button.toggle')!.textContent).toContain(
      'admin.sponsors.unpublish',
    );
    expect(row(2).querySelector('button.toggle')!.textContent).toContain('admin.sponsors.publish');
    expect(row(1).querySelector<HTMLButtonElement>('button.move-up')!.disabled).toBe(true);
    expect(row(1).querySelector<HTMLButtonElement>('button.move-down')!.disabled).toBe(false);
    expect(row(2).querySelector<HTMLButtonElement>('button.move-down')!.disabled).toBe(true);
    expect(row(1).querySelector('img')!.getAttribute('alt')).toBe('Кубики');
  });

  it('create: validates required, lengths and https, then POSTs trimmed values', async () => {
    el.querySelector<HTMLButtonElement>('button.add-sponsor')!.click();
    await settle();
    // Без пробілів по краях: інакше назва зсувається вправо (inline ::before Material).
    expect(overlay().querySelector('h2')!.textContent).toBe('admin.sponsors.createTitle');
    await submitDialog();
    expect(overlay().textContent).toContain('admin.sponsors.errors.required');
    await typeIn('input.name', 'x'.repeat(81));
    await typeIn('textarea.description', 'y'.repeat(301));
    await typeIn('input.logo-url', 'http://img.example/logo.png');
    await typeIn('input.website-url', 'not a url');
    await submitDialog();
    const text = overlay().textContent!;
    expect(text).toContain('admin.sponsors.errors.tooLong');
    expect(text).toContain('admin.sponsors.errors.https');
    http.expectNone(BASE);

    await typeIn('input.name', '  Нова крамниця ');
    await typeIn('textarea.description', ' Опис ');
    await typeIn('input.logo-url', 'https://img.example/new.png');
    await typeIn('input.website-url', '');
    await submitDialog();
    const req = http.expectOne(BASE);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      name: 'Нова крамниця',
      description: 'Опис',
      logoUrl: 'https://img.example/new.png',
      websiteUrl: null,
    });
    req.flush({ ...tavern, id: 3, name: 'Нова крамниця', sort: 2 });
    await eventually(() => expect(row(3).textContent).toContain('Нова крамниця'));
    expect(el.textContent).toContain('admin.sponsors.done.created');
  });

  it('the logo field shows a live preview of a valid https link', async () => {
    el.querySelector<HTMLButtonElement>('button.add-sponsor')!.click();
    await settle();
    expect(overlay().querySelector('.preview img')).toBeNull();
    await typeIn('input.name', 'Прев’ю');
    await typeIn('input.logo-url', 'https://img.example/preview.png');
    await vi.waitFor(async () => {
      await settle();
      const img = overlay().querySelector<HTMLImageElement>('.preview img')!;
      expect(img.getAttribute('src')).toBe('https://img.example/preview.png');
      expect(img.getAttribute('alt')).toBe('Прев’ю');
    });
    dialogButton('common.cancel').click();
    await settle();
  });

  it('edit sends only the changed fields; logoUrl only when it changed', async () => {
    row(1).querySelector<HTMLButtonElement>('button.edit')!.click();
    await settle();
    await typeIn('textarea.description', 'Новий опис.');
    await typeIn('input.website-url', '');
    await submitDialog();
    const req = http.expectOne(`${BASE}/1`);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ description: 'Новий опис.', websiteUrl: null });
    req.flush({ ...dice, description: 'Новий опис.', websiteUrl: null });
    await eventually(() => expect(row(1).textContent).toContain('Новий опис.'));
    expect(el.textContent).toContain('admin.sponsors.done.updated');
  });

  it('saving the edit dialog without changes sends nothing', async () => {
    row(2).querySelector<HTMLButtonElement>('button.edit')!.click();
    await settle();
    await typeIn('input.name', ' Таверна ');
    await submitDialog();
    http.expectNone(`${BASE}/2`);
  });

  it('maps IMAGE_URL_INVALID to the logo or the website field; 429 to the limit text', async () => {
    row(1).querySelector<HTMLButtonElement>('button.edit')!.click();
    await settle();
    await typeIn('input.logo-url', 'https://img.example/other.png');
    await submitDialog();
    let req = http.expectOne(`${BASE}/1`);
    expect(req.request.body).toEqual({ logoUrl: 'https://img.example/other.png' });
    req.flush(
      { error: { code: 'IMAGE_URL_INVALID', details: { field: 'logoUrl', reason: 'not_image' } } },
      { status: 422, statusText: 'U' },
    );
    await eventually(() => expect(overlay().textContent).toContain('errors.imageUrl.not_image'));
    expect(overlay().textContent).not.toContain('admin.sponsors.errors.websiteUrl');

    // Повтор без зміни логотипа можливий: помилка сервера не блокує форму.
    await typeIn('input.website-url', 'https://shop.internal/');
    await submitDialog();
    req = http.expectOne(`${BASE}/1`);
    expect(req.request.body).toEqual({
      logoUrl: 'https://img.example/other.png',
      websiteUrl: 'https://shop.internal/',
    });
    req.flush(
      {
        error: {
          code: 'IMAGE_URL_INVALID',
          details: { field: 'websiteUrl', reason: 'forbidden_address' },
        },
      },
      { status: 422, statusText: 'U' },
    );
    await eventually(() =>
      expect(overlay().textContent).toContain('admin.sponsors.errors.websiteUrl'),
    );
    expect(overlay().textContent).not.toContain('errors.imageUrl.not_image');
    await typeIn('input.website-url', 'https://shop.example/');
    await submitDialog();
    req = http.expectOne(`${BASE}/1`);
    req.flush({ error: { code: 'RATE_LIMITED' } }, { status: 429, statusText: 'T' });
    await eventually(() =>
      expect(overlay().querySelector('.submit-error')!.textContent).toContain(
        'admin.sponsors.errors.rateLimited',
      ),
    );
    expect(overlay().textContent).not.toContain('admin.sponsors.errors.websiteUrl');
    dialogButton('common.cancel').click();
    await settle();
  });

  it('publish / unpublish without confirmation', async () => {
    row(2).querySelector<HTMLButtonElement>('button.toggle')!.click();
    await settle();
    const req = http.expectOne(`${BASE}/2/publish`);
    expect(req.request.method).toBe('POST');
    req.flush({ ...tavern, status: 'published' });
    await eventually(() => expect(row(2).classList).not.toContain('draft'));
    expect(el.textContent).toContain('admin.sponsors.done.published');

    row(1).querySelector<HTMLButtonElement>('button.toggle')!.click();
    await settle();
    http.expectOne(`${BASE}/1/unpublish`).flush({ ...dice, status: 'draft' });
    await eventually(() => expect(row(1).classList).toContain('draft'));
  });

  it('moving down replaces the list with the server order', async () => {
    row(1).querySelector<HTMLButtonElement>('button.move-down')!.click();
    await settle();
    const req = http.expectOne(`${BASE}/1/move`);
    expect(req.request.body).toEqual({ direction: 'down' });
    req.flush({
      items: [
        { ...tavern, sort: 0 },
        { ...dice, sort: 1 },
      ],
    });
    await eventually(() =>
      expect(
        [...el.querySelectorAll('[data-sponsor]')].map((r) => r.getAttribute('data-sponsor')),
      ).toEqual(['2', '1']),
    );
  });

  it('delete asks for confirmation with a filled danger button; only then DELETEs', async () => {
    row(2).querySelector<HTMLButtonElement>('button.delete')!.click();
    await settle();
    expect(overlay().textContent).toContain('admin.sponsors.deleteTitle');
    expect(dialogButton('admin.sponsors.delete').classList).toContain('nri-danger-filled');
    dialogButton('common.cancel').click();
    await settle();
    http.expectNone(`${BASE}/2`);

    row(2).querySelector<HTMLButtonElement>('button.delete')!.click();
    await settle();
    dialogButton('admin.sponsors.delete').click();
    await settle();
    const req = await vi.waitFor(() => http.expectOne(`${BASE}/2`));
    expect(req.request.method).toBe('DELETE');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await eventually(() => expect(row(2)).toBeNull());
    expect(el.textContent).toContain('admin.sponsors.done.deleted');
  });

  const deleteRow = async (id: number) => {
    row(id).querySelector<HTMLButtonElement>('button.delete')!.click();
    await settle();
    dialogButton('admin.sponsors.delete').click();
    await settle();
    const req = await vi.waitFor(() => http.expectOne(`${BASE}/${id}`));
    req.flush(null, { status: 204, statusText: 'No Content' });
    await eventually(() => expect(row(id)).toBeNull());
  };

  it('after delete, focus moves to the previous row Edit, then to Add when the list is empty', async () => {
    await deleteRow(2);
    await eventually(() =>
      expect(document.activeElement).toBe(row(1).querySelector('button.edit')),
    );
    expect(el.querySelector('ol.sponsors')).not.toBeNull();

    await deleteRow(1);
    await eventually(() =>
      expect(document.activeElement).toBe(el.querySelector('button.add-sponsor')),
    );
    expect(el.querySelector('ol.sponsors')).toBeNull();
    expect(el.textContent).toContain('admin.sponsors.empty');
  });
});
