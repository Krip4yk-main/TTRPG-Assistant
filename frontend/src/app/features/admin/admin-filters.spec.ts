import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import { SocketService } from '../../core/realtime/socket.service';
import { AdminAppeals } from './appeals/appeals';
import { AdminComplaints } from './complaints/complaints';
import { AdminDeadGames } from './dead-games/dead-games';
import { AdminRatings } from './ratings/ratings';
import { AdminTesterReports } from './tester-reports/tester-reports';

const PAGES: [string, Type<unknown>][] = [
  ['appeals', AdminAppeals],
  ['complaints', AdminComplaints],
  ['dead-games', AdminDeadGames],
  ['ratings', AdminRatings],
  ['tester-reports', AdminTesterReports],
];

describe('admin list filters', () => {
  // Гачок .nri-wrap-toggles (styles/_shared-layout.less): без нього крайній сегмент на вузькому
  // екрані обрізається.
  it.each(PAGES)('%s: the filter group may wrap on narrow screens', async (_name, page) => {
    await TestBed.configureTestingModule({
      imports: [page],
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
    const fixture = TestBed.createComponent(page);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const groups = el.querySelectorAll('mat-button-toggle-group');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.classList).toContain('nri-wrap-toggles');
  });
});
