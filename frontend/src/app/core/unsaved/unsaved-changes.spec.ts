import { TestBed } from '@angular/core/testing';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import { AvailabilityEditor } from '../../features/calendar/availability-editor/availability-editor';
import { MyLimits } from '../../features/profile/my-limits/my-limits';
import { ProfileEdit } from '../../features/profile/profile-edit/profile-edit';
import { tourMe } from '../../../testing/tour-testing';
import { AuthStore } from '../auth/auth.store';
import { SocketService } from '../realtime/socket.service';
import { UnsavedChanges } from './unsaved-changes';

describe('UnsavedChanges', () => {
  let unsaved: UnsavedChanges;

  beforeEach(() => {
    TestBed.configureTestingModule({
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
    });
    TestBed.inject(AuthStore).setMe(tourMe);
    unsaved = TestBed.inject(UnsavedChanges);
  });

  it('хоч один редактор із незбереженим', () => {
    expect(unsaved.any()).toBe(false);
    const drop = unsaved.add(() => true);
    unsaved.add(() => false);
    expect(unsaved.any()).toBe(true);
    drop();
    expect(unsaved.any()).toBe(false);
  });

  it('мої межі: змінений текст, доки поле на сторінці', () => {
    const fixture = TestBed.createComponent(MyLimits);
    fixture.detectChanges();
    expect(unsaved.any()).toBe(false);
    const field = (fixture.nativeElement as HTMLElement).querySelector('textarea')!;
    field.value = 'павуки';
    field.dispatchEvent(new Event('input'));
    expect(unsaved.any()).toBe(true);
    fixture.destroy();
    expect(unsaved.any()).toBe(false);
  });

  it('календар: позначена клітинка', async () => {
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(AvailabilityEditor);
    await fixture.whenStable();
    expect(unsaved.any()).toBe(false); // ще вантажиться
    http
      .expectOne('/api/me/availability')
      .flush({ timezone: 'Europe/Kyiv', slots: [], busyDates: [] });
    await fixture.whenStable();
    expect(unsaved.any()).toBe(false);
    const cells = (
      fixture.componentInstance as unknown as {
        cells: { update(f: (c: boolean[]) => boolean[]): void };
      }
    ).cells;
    cells.update((c) => c.map((on, i) => i === 0 || on));
    expect(unsaved.any()).toBe(true);
    fixture.destroy();
  });

  it('профіль: змінена форма', () => {
    const fixture = TestBed.createComponent(ProfileEdit);
    const page = fixture.componentInstance as unknown as {
      state: { set(v: string): void };
      form: { markAsDirty(): void };
    };
    page.state.set('ready');
    expect(unsaved.any()).toBe(false);
    page.form.markAsDirty();
    expect(unsaved.any()).toBe(true);
    fixture.destroy();
  });
});
