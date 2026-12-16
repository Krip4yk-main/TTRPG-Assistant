import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { OwnerWidgetDto } from '@nri/shared';
import { of } from 'rxjs';
import { ClubWidget } from './club-widget';

const KEY = 'ab'.repeat(16);
const dto: OwnerWidgetDto = {
  live: true,
  widget: { key: KEY, theme: 'dark', accent: '#aa3300' },
  views: { last7: 4, last30: 12 },
};

describe('ClubWidget', () => {
  let fixture: ComponentFixture<ClubWidget>;
  let http: HttpTestingController;
  let el: HTMLElement;
  const confirm = vi.fn(() => ({ afterClosed: () => of(true) }));
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  async function create(initial: OwnerWidgetDto) {
    TestBed.configureTestingModule({
      imports: [ClubWidget],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        { provide: MatDialog, useValue: { open: confirm } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ClubWidget);
    fixture.componentRef.setInput('id', '3');
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/clubs/3/widget').flush(initial);
    await vi.waitFor(async () => {
      await settle();
      expect(el.querySelector('.intro')).not.toBeNull();
    });
  }
  afterEach(() => http.verify());

  it('shows the code line with the key, the views and a preview script that is not counted', async () => {
    await create(dto);
    const snippet = el.querySelector<HTMLTextAreaElement>('textarea.snippet')!.value;
    expect(snippet).toContain(`data-nri-widget="${KEY}"`);
    expect(snippet).toContain('/widget.js');
    expect(el.querySelector('.views')!.textContent).toContain('clubWidget.views');
    const script = el.querySelector<HTMLScriptElement>('.preview script')!;
    expect(script.getAttribute('data-nri-widget')).toBe(KEY);
    expect(script.hasAttribute('data-nri-preview')).toBe(true);
  });

  it('saves the look and replaces the key after confirmation', async () => {
    await create(dto);
    el.querySelector<HTMLButtonElement>('button.save')!.click();
    await settle();
    const put = http.expectOne('/api/clubs/3/widget');
    expect(put.request.body).toEqual({ theme: 'dark', accent: '#aa3300' });
    put.flush(dto);
    await vi.waitFor(async () => {
      await settle();
      expect(el.textContent).toContain('clubWidget.done.saved');
    });
    el.querySelector<HTMLButtonElement>('button.rotate')!.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    const rot = http.expectOne('/api/clubs/3/widget/key');
    rot.flush({ ...dto, widget: { ...dto.widget!, key: 'cd'.repeat(16) } });
    await vi.waitFor(async () => {
      await settle();
      expect(el.querySelector<HTMLTextAreaElement>('textarea.snippet')!.value).toContain(
        'cd'.repeat(16),
      );
    });
  });

  it('not live — no form, no preview', async () => {
    await create({ ...dto, live: false });
    expect(el.querySelector('.not-live')).not.toBeNull();
    expect(el.querySelector('form.look')).toBeNull();
    expect(el.querySelector('.preview')).toBeNull();
  });
});
