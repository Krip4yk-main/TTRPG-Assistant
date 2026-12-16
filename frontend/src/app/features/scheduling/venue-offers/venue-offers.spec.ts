import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import type { VenueOfferDto } from '@nri/shared';
import { VenueOffers } from './venue-offers';

const offer = (id: number): VenueOfferDto => ({
  venueId: id,
  name: `Заклад ${id}`,
  address: 'вул. 1',
  offer: '−20%',
  weekday: 5,
  start: '12:00',
  end: '16:00',
});

describe('VenueOffers', () => {
  it('shows two offers, the rest behind «ще N»; all after expanding', async () => {
    TestBed.configureTestingModule({
      imports: [VenueOffers],
      providers: [provideTranslateService()],
    });
    const fixture = TestBed.createComponent(VenueOffers);
    fixture.componentRef.setInput('offers', [offer(1), offer(2), offer(3), offer(4)]);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('.offer')).toHaveLength(2);
    expect(el.querySelector('.ad')!.textContent).toContain('scheduling.venueOffers.ad');
    el.querySelector<HTMLButtonElement>('button.more')!.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('.offer')).toHaveLength(4);
    expect(el.querySelector('button.more')).toBeNull();
  });

  it('renders nothing without offers', () => {
    TestBed.configureTestingModule({
      imports: [VenueOffers],
      providers: [provideTranslateService()],
    });
    const fixture = TestBed.createComponent(VenueOffers);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.venue-offers')).toBeNull();
  });
});
