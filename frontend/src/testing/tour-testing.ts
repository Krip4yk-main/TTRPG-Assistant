import { signal, type Provider } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import {
  DEFAULT_THEME,
  type MeDto,
  type ThemeId,
  type TourDto,
  type TourState,
  type TourStepKey,
} from '@nri/shared';
import { SocketService } from '../app/core/realtime/socket.service';
import { ThemeService } from '../app/theming/theme.service';
import common from '../app/features/tour/i18n/tour.uk.json';
import { TourDom } from '../app/features/tour/tour-dom';
import { TOUR_TEXT_SOURCE, type TourVoice } from '../app/features/tour/tour-texts';

/** Спільне для spec-ів навчання. */
export const tourMe: MeDto = {
  id: 1,
  publicId: 'abcdefghjk',
  nickname: 'Gandalf',
  avatarUrl: null,
  birthDate: '1990-01-01',
  role: 'user',
  status: 'active',
  timezone: 'Europe/Kyiv',
  locale: 'uk',
  uiTheme: 'quest-board',
  availableThemes: ['quest-board'],
  uiPrefs: { tearAnimation: true, sendAnimation: true },
  myLimits: [],
  defaultView: 'player',
  avatarSource: 'auto',
  customAvatarUrl: null,
  avatarOptions: [],
  identities: [],
};

export function tourDtoOf(
  steps: TourStepKey[],
  over: Partial<TourDto> = {},
  state: Partial<TourState> = {},
): TourDto {
  return {
    state: {
      role: steps.length > 1 ? 'player' : null,
      seen: {},
      status: 'new',
      postponedUntil: null,
      run: steps.length > 1 ? steps : null,
      step: steps[0] ?? null,
      offeredOtherRole: false,
      ...state,
    },
    steps,
    step: steps[0] ?? null,
    due: true,
    hasNew: false,
    roleTraining: [],
    roleOffer: null,
    serverNow: '2026-11-29T10:00:00.000Z',
    ...over,
  };
}

/** Сторінка, якої навчання питає: тести вмикають «зайнято». */
export class FakeTourDom {
  anchors: HTMLElement[] = [];
  busy = false;
  isTyping = false;
  isHidden = false;
  find = vi.fn(() => this.anchors);
  reveal = vi.fn(() => Promise.resolve());
  closeMenu = vi.fn();
  short = false;
  inTheWay = false;
  menuInTheWay = () => this.inTheWay;
  shortViewLabels = () => this.short;
  overlayOpen = () => this.busy;
  foreignOverlay = () => this.busy;
  menu: Element | null = null;
  menuPane = () => this.menu;
  menuFocus: Element | null = null;
  ownsMenuFocus = (el: Element) => el === this.menuFocus;
  typing = () => this.isTyping;
  hidden = () => this.isHidden;
}

export function tourProviders(voices: Partial<Record<ThemeId, TourVoice>> = {}) {
  const theme = signal<ThemeId>(DEFAULT_THEME);
  const dom = new FakeTourDom();
  const providers: Provider[] = [
    { provide: TourDom, useValue: dom },
    { provide: ThemeService, useValue: { theme: theme.asReadonly(), slots: signal(null) } },
    {
      provide: TOUR_TEXT_SOURCE,
      useValue: {
        common: () => Promise.resolve(common),
        voices: Object.fromEntries(
          Object.entries(voices).map(([id, v]) => [id, () => Promise.resolve(v)]),
        ),
      },
    },
    {
      provide: SocketService,
      useValue: {
        connect: vi.fn(),
        disconnect: vi.fn(),
        on: () => new Subject(),
        connected$: new Subject(),
        isConnected: () => false,
        sessionLost$: new Subject(),
      },
    },
  ];
  return {
    theme,
    dom,
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideTranslateService({ fallbackLang: 'uk' }),
      ...providers,
    ],
  };
}
