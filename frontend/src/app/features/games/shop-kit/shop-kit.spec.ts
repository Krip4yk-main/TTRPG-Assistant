import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideTranslateService } from '@ngx-translate/core';
import type { ShopKitDto } from '@nri/shared';
import { ShopKit } from './shop-kit';

const kit = (patch: Partial<ShopKitDto> = {}): ShopKitDto => ({
  hidden: false,
  canHide: false,
  shops: [
    {
      partner: { id: 3, name: 'Ящик', city: 'Львів', logoUrl: null },
      items: [{ id: 9, name: 'Стартовий набір', kind: 'set' }],
    },
  ],
  ...patch,
});

describe('ShopKit', () => {
  let fixture: ComponentFixture<ShopKit>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  async function open(dto: ShopKitDto) {
    fixture = TestBed.createComponent(ShopKit);
    fixture.componentRef.setInput('gameId', 5);
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/games/5/shop-kit').flush(dto);
    await vi.waitFor(async () => {
      await settle();
      expect(el.querySelector('.shop-kit') !== null || dto.shops.length === 0).toBe(true);
    });
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ShopKit],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideTranslateService()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('lists shops with the partner label; links go through the counter', async () => {
    await open(kit());
    const shop = el.querySelector<HTMLElement>('[data-shop="3"]')!;
    expect(shop.textContent).toContain('Ящик');
    expect(shop.querySelector('.ad')!.textContent).toContain('games.shopKit.ad');
    const a = shop.querySelector<HTMLAnchorElement>('a.item')!;
    expect(a.getAttribute('href')).toBe('/api/partner-items/9/go');
    expect(a.getAttribute('rel')).toBe('sponsored noopener');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(el.querySelector('button.hide')).toBeNull();
  });

  it('renders nothing without shops', async () => {
    await open(kit({ shops: [] }));
    expect(el.querySelector('.shop-kit')).toBeNull();
  });

  it('the GM hides the block and can show it again', async () => {
    await open(kit({ canHide: true }));
    el.querySelector<HTMLButtonElement>('button.hide')!.click();
    await settle();
    const req = http.expectOne('/api/games/5/shop-kit');
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({ hidden: true });
    req.flush(kit({ canHide: true, hidden: true }));
    await vi.waitFor(async () => {
      await settle();
      expect(el.querySelector('.hidden-note')).not.toBeNull();
    });
    expect(el.querySelector('a.item')).toBeNull();
    expect(el.querySelector('button.show')).not.toBeNull();
  });
});
