import { Component, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TOUR_STEPS, TOUR_WELCOME, THEME_IDS, type TourStepKey } from '@nri/shared';
import uk from '../../../assets/i18n/uk.json';
import { routes } from '../../app.routes';
import { FALLBACK_SLOTS } from '../../theming/fallback/fallback-slots';
import type { ThemeSlots } from '../../theming/slots';
import { THEMES } from '../../theming/theme.registry';
import common from './i18n/tour.uk.json';
import { TOUR_MENU_ANCHOR, TOUR_STEP_VIEWS } from './tour-steps';
import { TOUR_TEXT_SOURCE, fillText, loadTourTexts } from './tour-texts';

/** Скомпільований компонент: статичні атрибути шаблону (разом із вкладеними) і залежності. */
interface Compiled {
  consts: unknown[] | (() => unknown[]) | null;
  directiveDefs: unknown[] | (() => unknown[]) | null;
}
const listOf = (v: unknown[] | (() => unknown[]) | null) =>
  (typeof v === 'function' ? v() : v) ?? [];

/** Якорі `data-tour` компонента; `deep` — і вкладених компонентів. По разу на елемент. */
function anchorsOf(cmp: unknown, deep: boolean, seen = new Set<unknown>()): Element[] {
  const def = (cmp as { ɵcmp?: Compiled }).ɵcmp ?? (cmp as Compiled);
  if (!('consts' in def) || seen.has(def)) return []; // директива чи pipe
  seen.add(def);
  const own = listOf(def.consts)
    .filter((c): c is unknown[] => Array.isArray(c) && c.includes('data-tour'))
    .map((c) => ({
      name: String(c[c.indexOf('data-tour') + 1]),
      menuItem: c.includes('mat-menu-item'),
    }));
  const inner = deep ? listOf(def.directiveDefs).flatMap((d) => anchorsOf(d, true, seen)) : [];
  return [...own, ...inner];
}
interface Element {
  name: string;
  menuItem: boolean;
}

/** Усі варіанти слоту: кожного дизайну з реєстру й резервний. */
async function variants(slot: keyof ThemeSlots): Promise<[string, Element[]][]> {
  const all: [string, ThemeSlots][] = [['fallback', FALLBACK_SLOTS]];
  for (const t of Object.values(THEMES)) all.push([t.id, await t.loadSlots()]);
  return all.map(([id, slots]) => [id, anchorsOf(slots[slot], false)]);
}
/** Якорі сторінки за маршрутом кроку (сторінка й усе, що в ній). */
async function pageAnchors(route: string): Promise<Element[]> {
  const found = routes.find((r) => `/${r.path}` === route);
  expect(found?.loadComponent, `сторінка ${route}`).toBeDefined();
  return anchorsOf(await (found!.loadComponent!() as Promise<Type<unknown>>), true);
}
const has = (list: Element[], name: string) => list.some((a) => a.name === name);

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
  it('страж бачить атрибути компонентів', () => {
    /* eslint-disable no-restricted-syntax -- приклад для самої перевірки */
    @Component({
      selector: 'nri-guard-probe',
      template: '@if (true) { <i data-tour="probe"></i> }',
    })
    class Probe {}
    /* eslint-enable no-restricted-syntax */
    expect(has(anchorsOf(Probe, true), 'probe')).toBe(true);
    expect(has(anchorsOf(Probe, true), 'інший')).toBe(false);
  });

  it.each(KEYS)(
    '%s: кожен якір — на сторінці кроку чи в усіх оболонках або рядках гри',
    async (key) => {
      const { anchors, route } = TOUR_STEP_VIEWS[key];
      const page = route ? await pageAnchors(route) : [];
      const shells = await variants('shell');
      const items = await variants('my-game-item');
      for (const { name } of anchors) {
        if (has(page, name)) continue;
        // Рядок гри — лише на сторінці «Мої ігри».
        const homes = route === '/my-games' && items.some(([, l]) => has(l, name)) ? items : shells;
        expect(
          homes.filter(([, l]) => !has(l, name)).map(([id]) => id),
          `немає ${name}`,
        ).toEqual([]);
      }
    },
  );

  it('оболонки з меню: елементи кроків меню — і в рядку навігації, і в меню', async () => {
    const menu = (await variants('shell')).filter(([, l]) => has(l, TOUR_MENU_ANCHOR));
    expect(menu.length).toBe(Object.keys(THEMES).length); // без меню — лише резервна
    const names = KEYS.filter((k) => TOUR_STEP_VIEWS[k].menu).map(
      (k) => TOUR_STEP_VIEWS[k].anchors.find((a) => a.name.startsWith('nav-'))!.name,
    );
    for (const [id, list] of menu) {
      for (const name of names) {
        const kinds = new Set(list.filter((a) => a.name === name).map((a) => a.menuItem));
        expect([...kinds].sort(), `${id}: ${name}`).toEqual([false, true]);
      }
    }
  });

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
      const { names = {}, shortNames = {} } = TOUR_STEP_VIEWS[key];
      for (const name of Object.keys(shortNames)) expect(names).toHaveProperty(name);
      for (const [path, text] of leaves(own)) {
        if (path === 'title' || path === 'text') expect(text, `${key}.${path}`).not.toBe('');
        const known = ['nickname', 'postpone', 'decline', ...Object.keys(names)];
        for (const p of params(text)) expect(known, `${key}.${path}`).toContain(p);
      }
      for (const [name, id] of [...Object.entries(names), ...Object.entries(shortNames)]) {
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

    it('кожен дизайн має свій голос зі своїм провідником', async () => {
      expect(voices.map(([id]) => id).sort()).toEqual([...THEME_IDS].sort());
      const names = await Promise.all(voices.map(async ([, load]) => (await load()).guide ?? ''));
      expect(new Set(names).size).toBe(THEME_IDS.length);
    });

    it('голос повний (вітання, репліка кожного кроку, пропозиції), а суть кроків — спільна', async () => {
      const full = [
        'guide',
        'welcome.title',
        'welcome.lead',
        'resume.lead',
        'leave.lead',
        'offer.gm',
        'offer.player',
        ...Object.keys(common.steps).map((k) => `steps.${k}.lead`),
      ].sort();
      for (const [id, load] of voices) {
        const own = leaves(await load());
        expect(own.map(([path]) => path).sort(), id).toEqual(full);
        expect(
          own.filter(([, t]) => t.trim() === ''),
          id,
        ).toEqual([]);
      }
    });

    it('репліки короткі; пропозиція прямо каже, що це за навчання', async () => {
      const max = (path: string) =>
        path === 'guide' ? 24 : path.startsWith('offer.') ? 90 : path === 'welcome.title' ? 45 : 80;
      for (const [id, load] of voices) {
        for (const [path, text] of leaves(await load())) {
          expect(text.length, `${id}: ${path}`).toBeLessThanOrEqual(max(path));
          if (path === 'offer.gm') expect(text, id).toContain('навчання для майстра');
          if (path === 'offer.player') expect(text, id).toContain('навчання для гравця');
        }
      }
    });

    it('звертання на «ви», без роду', async () => {
      const all: Leaf[] = leaves(common);
      for (const [, load] of voices) all.push(...leaves(await load()));
      const bad =
        /(?<![\p{L}’ʼ'])(ти|тебе|тобі|твій|твоя|твоє|твої|можеш|хочеш|шукаєш|маєш|натисни|відкрий|вибери|глянь|сідай|лиши|скажи|познач)(?![\p{L}’ʼ'])|\(-?[а-яіїєґ]{1,5}\)/iu;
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
