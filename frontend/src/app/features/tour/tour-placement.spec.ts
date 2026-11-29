import { placeCard, scrollDelta, unionBox } from './tour-placement';

const view = { width: 1440, height: 900 };
const card = { width: 400, height: 280 };
const overlaps = (
  a: { left: number; top: number; width: number; height: number },
  p: { left: number; top: number },
) =>
  p.left < a.left + a.width &&
  a.left < p.left + card.width &&
  p.top < a.top + a.height &&
  a.top < p.top + card.height;

describe('placeCard', () => {
  it.each([
    ['шапка', { left: 1100, top: 5, width: 220, height: 50 }],
    ['лівий край', { left: 20, top: 90, width: 330, height: 800 }],
    ['правий край', { left: 1080, top: 90, width: 340, height: 800 }],
    ['низ', { left: 300, top: 700, width: 900, height: 190 }],
    ['картка', { left: 380, top: 180, width: 330, height: 390 }],
  ])('%s: не накриває елемент і вміщується у вікно', (_, anchor) => {
    const p = placeCard(anchor, card, view);
    expect(overlaps(anchor, p)).toBe(false);
    expect(p.left).toBeGreaterThanOrEqual(0);
    expect(p.top).toBeGreaterThanOrEqual(0);
    expect(p.left + card.width).toBeLessThanOrEqual(view.width);
    expect(p.top + card.height).toBeLessThanOrEqual(view.height);
  });

  it('елемент на весь екран — правий нижній кут; без елемента — знизу по центру', () => {
    expect(placeCard({ left: 0, top: 0, ...view }, card, view)).toEqual({ left: 1028, top: 608 });
    expect(placeCard(null, card, view)).toEqual({ left: 520, top: 608 });
  });

  it('тісне вікно (масштаб 200%): кут, де накриває найменше', () => {
    const small = { width: 640, height: 360 };
    const menu = { left: 425, top: 56, width: 151, height: 108 };
    const p = placeCard(menu, { width: 400, height: 293 }, small);
    expect(overlaps(menu, p)).toBe(false);
  });

  it('картка, вища за вікно (масштаб 200%), починається згори', () => {
    expect(placeCard(null, { width: 400, height: 500 }, { width: 700, height: 450 }).top).toBe(12);
  });
});

describe('unionBox', () => {
  it('обіймає всі елементи й обрізається вікном; поза вікном — нічого', () => {
    const r = (left: number, top: number, right: number, bottom: number) => ({
      left,
      top,
      right,
      bottom,
    });
    expect(unionBox([r(10, 10, 60, 40), r(70, 10, 120, 45)], view)).toEqual({
      left: 10,
      top: 10,
      width: 110,
      height: 35,
    });
    expect(unionBox([r(-5, 800, 50, 2000)], view)).toEqual({
      left: 0,
      top: 800,
      width: 50,
      height: 100,
    });
    expect(unionBox([r(0, 1000, 50, 1200)], view)).toBeNull();
    expect(unionBox([], view)).toBeNull();
  });
});

describe('scrollDelta', () => {
  it('прокручує рівно стільки, щоб елемент став у вільну смугу', () => {
    expect(scrollDelta({ top: 100, bottom: 200 }, 80, 300)).toBe(0);
    expect(scrollDelta({ top: 400, bottom: 500 }, 80, 300)).toBe(200);
    expect(scrollDelta({ top: 20, bottom: 120 }, 80, 300)).toBe(-60);
    expect(scrollDelta({ top: 200, bottom: 900 }, 80, 300)).toBe(120);
  });
});
