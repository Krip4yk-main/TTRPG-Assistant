import type { TourStepKey, ViewMode } from '@nri/shared';

/**
 * Елемент сторінки, який підсвічує крок: значення атрибута `data-tour` у шаблонах оболонок,
 * слотів і сторінок (тест `tour-guard.spec.ts` перевіряє, що кожен досі існує).
 */
export interface TourAnchor {
  name: string;
  /** Підсвітити всі видимі елементи з цим іменем разом (сусідні посилання навігації). */
  all?: boolean;
}

/** Кнопка меню вузького екрана: відкривається, якщо елемента кроку не видно. */
export const TOUR_MENU_ANCHOR = 'nav-menu';

/** Де на сайті живе крок. Тексти — `i18n/tour.uk.json`, перелік і версії — `TOUR_STEPS`. */
export interface TourStepView {
  /** Сторінка кроку; без неї крок показується там, де людина зараз. */
  route?: string;
  /** Вид, у якому крок має сенс. */
  view?: ViewMode;
  /** Елементи за пріоритетом: підсвічується перший видимий. Немає — картка без підсвітки. */
  anchors: readonly TourAnchor[];
  /** На вузькому екрані елемент — у меню навігації: відкрити його. */
  menu?: boolean;
  /** Підстановки текстів: ім'я → ключ `uk.json` (назви кнопок сайту завжди справжні). */
  names?: Readonly<Record<string, string>>;
  /** Те саме для вузького екрана, де перемикач виду показує короткі підписи. */
  shortNames?: Readonly<Record<string, string>>;
}

export const TOUR_STEP_VIEWS: Readonly<Record<TourStepKey, TourStepView>> = {
  welcome: { anchors: [] },
  search: {
    route: '/',
    view: 'player',
    anchors: [{ name: 'search-filters' }],
    names: {
      saveFilter: 'search.saved.saveButton',
      newcomers: 'search.filters.newcomers',
      firstGame: 'newcomers.firstGameShort',
    },
  },
  gameCard: {
    route: '/',
    view: 'player',
    anchors: [{ name: 'game-card' }, { name: 'search-empty' }],
    names: { apply: 'games.details.apply' },
  },
  myGames: {
    view: 'player',
    anchors: [{ name: 'nav-games', all: true }],
    menu: true,
    names: {
      myGames: 'shell.myGames',
      myApplications: 'shell.myApplications',
      going: 'sessions.rsvp.going',
      notGoing: 'sessions.rsvp.not_going',
    },
  },
  calendar: {
    route: '/calendar',
    anchors: [{ name: 'calendar-editor' }],
    names: { calendar: 'account.profile.calendar', paint: 'calendar.paint.toggle' },
  },
  viewSwitch: {
    anchors: [{ name: 'view-switch' }],
    names: { player: 'shell.viewMode.player', gm: 'shell.viewMode.gm' },
    shortNames: { player: 'shell.viewMode.playerShort', gm: 'shell.viewMode.gmShort' },
  },
  createGame: {
    view: 'gm',
    anchors: [{ name: 'nav-new-game' }],
    menu: true,
    names: { newGame: 'shell.newGame', channel: 'games.form.channel.label' },
  },
  applications: {
    route: '/my-games',
    view: 'gm',
    anchors: [{ name: 'gm-applications' }, { name: 'nav-gm-games' }],
    menu: true,
    names: { applications: 'games.my.applications', myGames: 'shell.myGames' },
  },
  sessions: {
    route: '/my-games',
    view: 'gm',
    anchors: [{ name: 'gm-sessions' }, { name: 'nav-gm-games' }],
    menu: true,
  },
  notifications: {
    route: '/settings/notifications',
    anchors: [{ name: 'notify-telegram' }, { name: 'bell' }],
  },
  profile: {
    route: '/account',
    anchors: [{ name: 'account-profile' }],
    names: {
      edit: 'account.profile.edit',
      theme: 'account.theme.title',
      block: 'profile.page.block.block',
      tour: 'account.tour.title',
    },
  },
};
