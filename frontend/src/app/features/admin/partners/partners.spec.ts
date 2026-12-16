import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type { AdminPartnerDto, AdminPartnershipDto } from '@nri/shared';
import { SocketService } from '../../../core/realtime/socket.service';
import { AdminPartners, shortDate } from './partners';

const base = { createdAt: '2026-11-28T10:00:00.000Z', updatedAt: '2026-11-28T10:00:00.000Z' };
const liveShip: AdminPartnershipDto = {
  ...base,
  id: 10,
  partnerId: 1,
  type: 'listing',
  status: 'active',
  startsOn: '2026-11-01',
  endsOn: '2026-12-31',
  terms: 'Безкоштовно на рік',
  live: true,
};
const club: AdminPartnerDto = {
  ...base,
  id: 1,
  name: 'Клуб Дракон',
  kind: 'club',
  city: 'Львів',
  description: 'Ігри щосуботи.',
  logoUrl: null,
  websiteUrl: 'https://club.example/',
  owner: { publicId: 'own1', nickname: 'Власник' },
  contact: 'tg @club',
  note: 'Домовлялись у грудні',
  partnerships: [liveShip],
  items: [
    {
      id: 21,
      name: 'Кубики d20',
      kind: 'dice',
      url: 'https://club.example/dice',
      inStock: true,
      systemIds: [1],
      clicks30: 7,
    },
  ],
};
const shop: AdminPartnerDto = {
  ...base,
  id: 2,
  name: 'Крамниця',
  kind: 'shop',
  city: null,
  description: '',
  logoUrl: null,
  websiteUrl: null,
  owner: null,
  contact: '',
  note: '',
  partnerships: [],
  items: [],
};

describe('AdminPartners', () => {
  let fixture: ComponentFixture<AdminPartners>;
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
  const card = (id: number) => el.querySelector<HTMLElement>(`[data-partner="${id}"]`)!;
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
      imports: [AdminPartners],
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
    fixture = TestBed.createComponent(AdminPartners);
    el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    await settle();
    http.expectOne('/api/admin/partners').flush({ items: [club, shop] });
    // Блок допису афіші (План 88) — окремий запит.
    http.expectOne('/api/admin/poster-post').flush({
      channel: false,
      week: '2026-12-14',
      count: 0,
      text: '',
      state: null,
      postedAt: null,
    });
    await eventually(() => expect(card(2)).not.toBeNull());
  });

  afterEach(() => {
    http.verify();
    el.remove();
    clearOverlay();
  });

  it('shows partners with private fields and partnerships with dates and visibility', () => {
    const text = card(1).textContent!;
    expect(text).toContain('Клуб Дракон');
    expect(text).toContain('admin.partners.kinds.club');
    expect(text).toContain('Львів');
    expect(text).toContain('tg @club');
    expect(text).toContain('Домовлялись у грудні');
    expect(card(1).querySelector('.owner a')!.getAttribute('href')).toBe('/users/own1');
    expect(text).toContain('admin.partners.ships.types.listing');
    expect(text).toContain('admin.partners.ships.statuses.active');
    expect(text).toContain('admin.partners.ships.live');
    expect(text).toContain('Безкоштовно на рік');
    expect(card(1).querySelector('.ship')!.classList).toContain('live');
    expect(card(2).textContent).toContain('admin.partners.ships.none');
    expect(shortDate('2026-12-31')).toBe('31.12.2026');
  });

  it('edit partner sends only changed fields, empty strings become null', async () => {
    card(1).querySelector<HTMLButtonElement>('button.edit')!.click();
    await settle();
    expect(overlay().querySelector('h2')!.textContent).toBe('admin.partners.editTitle');
    await typeIn('input.city', '');
    await typeIn('textarea.note', 'Нова нотатка');
    await submitDialog();
    const req = http.expectOne('/api/admin/partners/1');
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ city: null, note: 'Нова нотатка' });
    req.flush({ ...club, city: null, note: 'Нова нотатка' });
    await eventually(() => expect(card(1).textContent).toContain('Нова нотатка'));
    expect(el.textContent).toContain('admin.partners.done.updated');
  });

  it('create partner: name and kind are required, https links only', async () => {
    el.querySelector<HTMLButtonElement>('button.add-partner')!.click();
    await settle();
    await typeIn('input.websiteUrl', 'http://insecure.example');
    await submitDialog();
    const text = overlay().textContent!;
    expect(text).toContain('admin.partners.errors.required');
    expect(text).toContain('admin.partners.errors.https');
    http.expectNone('/api/admin/partners');
  });

  it('adds a partnership: draft listing from today by default, response replaces the card', async () => {
    card(2).querySelector<HTMLButtonElement>('button.add-ship')!.click();
    await settle();
    const start = overlay().querySelector<HTMLInputElement>('input.starts-on')!;
    expect(start.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await typeIn('input.starts-on', '2027-01-01');
    await typeIn('input.ends-on', '2026-12-01');
    await submitDialog();
    expect(overlay().textContent).toContain('admin.partners.errors.endsBeforeStart');
    http.expectNone('/api/admin/partners/2/partnerships');

    await typeIn('input.ends-on', '2027-06-30');
    await typeIn('textarea.terms', ' Обмін посиланнями ');
    await submitDialog();
    const req = http.expectOne('/api/admin/partners/2/partnerships');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      type: 'listing',
      status: 'draft',
      startsOn: '2027-01-01',
      endsOn: '2027-06-30',
      terms: 'Обмін посиланнями',
    });
    req.flush({
      ...shop,
      partnerships: [
        {
          ...liveShip,
          id: 11,
          partnerId: 2,
          status: 'draft',
          live: false,
          startsOn: '2027-01-01',
          endsOn: '2027-06-30',
          terms: 'Обмін посиланнями',
        },
      ],
    });
    await eventually(() => expect(card(2).querySelector('[data-ship="11"]')).not.toBeNull());
    expect(card(2).textContent).toContain('admin.partners.ships.notLive');
    expect(el.textContent).toContain('admin.partners.done.shipCreated');
  });

  it('edits a partnership: only changed fields; clearing the end makes it open-ended', async () => {
    card(1).querySelector<HTMLButtonElement>('button.edit-ship')!.click();
    await settle();
    await typeIn('input.ends-on', '');
    await submitDialog();
    const req = http.expectOne('/api/admin/partnerships/10');
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ endsOn: null });
    req.flush({ ...club, partnerships: [{ ...liveShip, endsOn: null }] });
    await eventually(() => expect(card(1).textContent).toContain('admin.partners.ships.noEnd'));
  });

  it('shows items with clicks; a partner without a live shop kit is flagged', () => {
    const item = card(1).querySelector<HTMLElement>('[data-item="21"]')!;
    expect(item.textContent).toContain('Кубики d20');
    expect(item.textContent).toContain('admin.partners.items.kinds.dice');
    expect(item.textContent).toContain('admin.partners.items.clicks');
    // У клубу жива лише «Картка», не «Що потрібно для гри» — товари зараз не показуються.
    expect(card(1).textContent).toContain('admin.partners.items.notShown');
    expect(card(2).textContent).toContain('admin.partners.items.none');
  });

  it('edits an item: only changed fields are sent', async () => {
    card(1).querySelector<HTMLButtonElement>('button.edit-item')!.click();
    await settle();
    http.expectOne('/api/admin/catalog/systems').flush({ items: [] });
    await settle();
    await typeIn('input.name', 'Кубики d20 (набір)');
    await submitDialog();
    const req = http.expectOne('/api/admin/partner-items/21');
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ name: 'Кубики d20 (набір)' });
    req.flush({ ...club, items: [{ ...club.items[0]!, name: 'Кубики d20 (набір)' }] });
    await eventually(() => expect(card(1).textContent).toContain('Кубики d20 (набір)'));
    expect(el.textContent).toContain('admin.partners.done.itemUpdated');
  });

  it('deletes a partner after confirmation', async () => {
    card(2).querySelector<HTMLButtonElement>('button.delete')!.click();
    await settle();
    const confirm = [
      ...overlay().querySelectorAll<HTMLButtonElement>('mat-dialog-actions button'),
    ].find((b) => b.textContent!.includes('admin.partners.delete'))!;
    confirm.click();
    await settle();
    const req = await vi.waitFor(() => http.expectOne('/api/admin/partners/2'));
    expect(req.request.method).toBe('DELETE');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await eventually(() => expect(card(2)).toBeNull());
    expect(el.textContent).toContain('admin.partners.done.deleted');
  });
});
