import { TestBed } from '@angular/core/testing';
import { TOUR_STEPS, TOUR_WELCOME, THEME_IDS, type TourStepKey } from '@nri/shared';
import uk from '../../../assets/i18n/uk.json';
import questBoardShell from '../../theming/themes/quest-board/shell/quest-board-shell.html' with {
  loader: 'text',
};
import sceneShell from '../../theming/themes/scene/shell/scene-shell.html' with { loader: 'text' };
import fallbackShell from '../../theming/fallback/shell/fallback-shell.html' with {
  loader: 'text',
};
import questBoardItem from '../../theming/themes/quest-board/my-game-item/quest-board-my-game-item.html' with {
  loader: 'text',
};
import sceneItem from '../../theming/themes/scene/my-game-item/scene-my-game-item.html' with {
  loader: 'text',
};
import fallbackItem from '../../theming/fallback/my-game-item/fallback-my-game-item.html' with {
  loader: 'text',
};
import searchPage from '../search/search-page/search-page.html' with { loader: 'text' };
import calendarPage from '../calendar/calendar-page/calendar-page.html' with { loader: 'text' };
import notificationSettings from '../notifications/notification-settings/notification-settings.html' with {
  loader: 'text',
};
import accountSettings from '../account/account-settings/account-settings.html' with {
  loader: 'text',
};
import { routes } from '../../app.routes';
import common from './i18n/tour.uk.json';
import { TOUR_MENU_ANCHOR, TOUR_STEP_VIEWS } from './tour-steps';
import { TOUR_TEXT_SOURCE, fillText, loadTourTexts } from './tour-texts';

/** Де шукати якір: у шаблоні сторінки; у кожній оболонці; у кожному варіанті рядка гри. */
const SHELLS = { questBoardShell, sceneShell, fallbackShell };
/** Резервна оболонка меню не має: усе одразу на екрані. */
const MENU_SHELLS = { questBoardShell, sceneShell };
const ITEMS = { questBoardItem, sceneItem, fallbackItem };
const ANCHOR_HOMES: Record<string, Record<string, string>> = {
  'nav-games': SHELLS,
  'nav-gm-games': SHELLS,
  'nav-new-game': SHELLS,
  'view-switch': SHELLS,
  bell: SHELLS,
  'nav-menu': MENU_SHELLS,
  'gm-applications': ITEMS,
  'gm-sessions': ITEMS,
  'search-filters': { searchPage },
  'search-empty': { searchPage },
  'game-card': { searchPage },
  'calendar-editor': { calendarPage },
  'notify-telegram': { notificationSettings },
  'account-profile': { accountSettings },
};

const tags = (html: string, name: string) =>
  (html.match(/<[a-z-]+(?:\s[^>]*)?>/gi) ?? []).filter(
    (tag) =>
      tag.includes(`data-tour="${name}"`) ||
      (tag.includes('[attr.data-tour]') && tag.includes(`'${name}'`)),
  );

type Leaf = [path: string, text: string];
function leaves(node: unknown, path = ''): Leaf[] {
  if (typeof node === 'string') return [[path, node]];
  return Object.entries(node as object).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
}
const params = (text: string) =>
  [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]!).sort();
const at = (root: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((n, k) => (n as Record<string, unknown> | undefined)?.[k], root);

const KEYS = TOUR_STEPS.map((s) => s.key) as TourStepKey[];

describe('навчання: кроки не застарівають', () => {
  const used = new Set([
    TOUR_MENU_ANCHOR,
    ...KEYS.flatMap((k) => TOUR_STEP_VIEWS[k].anchors.map((a) => a.name)),
  ]);

  it.each([...used])('якір %s є в шаблонах своїх сторінок і всіх оболонок', (name) => {
    const homes = ANCHOR_HOMES[name];
    expect(homes, `додайте ${name} до ANCHOR_HOMES`).toBeDefined();
    for (const [file, html] of Object.entries(homes!)) {
      expect(tags(html, name).length, `${name} у ${file}`).toBeGreaterThan(0);
    }
  });

  it.each(['nav-games', 'nav-gm-games', 'nav-new-game'])(
    'посилання %s є і в рядку навігації, і в меню вузького екрана',
    (name) => {
      for (const [file, html] of Object.entries(MENU_SHELLS)) {
        const found = tags(html, name);
        const inMenu = found.filter((t) => t.includes('mat-menu-item'));
        expect(inMenu.length, file).toBeGreaterThan(0);
        expect(found.length - inMenu.length, file).toBe(inMenu.length);
      }
    },
  );

  it('кожен крок має опис місця, і навпаки; сторінки кроків існують', () => {
    expect(Object.keys(TOUR_STEP_VIEWS).sort()).toEqual([...KEYS].sort());
    const paths = routes.map((r) => `/${r.path}`);
    for (const key of KEYS) {
      const { route } = TOUR_STEP_VIEWS[key];
      if (route) expect(paths, key).toContain(route);
      if (key !== TOUR_WELCOME) {
        expect(TOUR_STEP_VIEWS[key].anchors.length, key).toBeGreaterThan(0);
      }
    }
  });

  it('кожен крок має тексти, а підстановки — справжні назви з uk.json', () => {
    expect(Object.keys(common.steps).sort()).toEqual(KEYS.filter((k) => k !== TOUR_WELCOME).sort());
    for (const key of KEYS) {
      const own = key === TOUR_WELCOME ? common.welcome : common.steps[key];
      const names = TOUR_STEP_VIEWS[key].names ?? {};
      for (const [path, text] of leaves(own)) {
        if (path === 'title' || path === 'text') expect(text, `${key}.${path}`).not.toBe('');
        const known = ['nickname', 'postpone', 'decline', ...Object.keys(names)];
        for (const p of params(text)) expect(known, `${key}.${path}`).toContain(p);
      }
      for (const [name, id] of Object.entries(names)) {
        expect(typeof at(uk, id), `${key}: ${name} → ${id}`).toBe('string');
      }
    }
  });

  describe('голоси', () => {
    const source = TestBed.runInInjectionContext(() => TestBed.inject(TOUR_TEXT_SOURCE));
    const voices = Object.entries(source.voices);

    it('лише наявних дизайнів', () => {
      expect(voices.map(([id]) => id).filter((id) => !THEME_IDS.includes(id as never))).toEqual([]);
    });

    it('ті самі ключі й підстановки, що в спільних текстах; кнопок не міняють', async () => {
      for (const [id, load] of voices) {
        for (const [path, text] of leaves(await load())) {
          const base = at(common, path);
          expect(typeof base, `${id}: зайвий ключ ${path}`).toBe('string');
          expect(path.startsWith('ui.'), `${id}: ${path}`).toBe(false);
          expect(params(text), `${id}: ${path}`).toEqual(params(base as string));
        }
      }
    });

    it('звертання на «ви», без роду', async () => {
      const all: Leaf[] = leaves(common);
      for (const [, load] of voices) all.push(...leaves(await load()));
      const bad =
        /(?<![\p{L}’ʼ'])(ти|тебе|тобі|твій|твоя|твоє|твої|можеш|хочеш|натисни|відкрий|вибери)(?![\p{L}’ʼ'])|\(-?[а-яіїєґ]{1,5}\)/iu;
      expect(all.filter(([, t]) => bad.test(t))).toEqual([]);
    });
  });
});

describe('loadTourTexts', () => {
  const base = { common: () => Promise.resolve(common) };

  it('голос лягає поверх спільних; дизайн без голосу — голос «Дошки»', async () => {
    const source = {
      ...base,
      voices: {
        'quest-board': () =>
          Promise.resolve({ guide: 'Корчмар', steps: { search: { lead: 'Сідайте ближче.' } } }),
        'night-city': () => Promise.resolve({ guide: 'Диспетчер' }),
      },
    };
    const board = await loadTourTexts(source, 'quest-board');
    expect(board.guide).toBe('Корчмар');
    expect(board.steps.search.lead).toBe('Сідайте ближче.');
    expect(board.steps.search.text).toBe(common.steps.search.text);
    expect((await loadTourTexts(source, 'night-city')).guide).toBe('Диспетчер');
    expect((await loadTourTexts(source, 'dungeon')).guide).toBe('Корчмар');
  });

  it('голос не завантажився — спільні', async () => {
    const source = { ...base, voices: { dungeon: () => Promise.reject(new Error('x')) } };
    expect(await loadTourTexts(source, 'dungeon')).toEqual(common);
  });

  it('fillText', () => {
    expect(fillText('Крок {{n}} з {{ total }}{{x}}', { n: 1, total: 2 })).toBe('Крок 1 з 2');
  });
});
