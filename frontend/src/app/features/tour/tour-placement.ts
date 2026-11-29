export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface Size {
  width: number;
  height: number;
}
type Edges = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

/** Проміжок між підсвіткою й карткою. */
const GAP = 16;
/** Відступ картки від краю вікна. */
const MARGIN = 12;
/** Вузький екран: картка — смугою знизу. */
export const TOUR_SHEET_QUERY = '(max-width: 599.98px)';

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));

/**
 * Місце картки на широкому екрані: під елементом, праворуч, ліворуч чи над ним — де вміщується;
 * ніде (елемент майже на весь екран) — у куті, де накриває найменше. Без елемента — знизу по центру.
 */
export function placeCard(
  anchor: Box | null,
  card: Size,
  view: Size,
): { left: number; top: number } {
  const maxLeft = Math.max(MARGIN, view.width - card.width - MARGIN);
  const maxTop = Math.max(MARGIN, view.height - card.height - MARGIN);
  if (!anchor) return { left: clamp((view.width - card.width) / 2, MARGIN, maxLeft), top: maxTop };
  const right = anchor.left + anchor.width;
  const bottom = anchor.top + anchor.height;
  const top = clamp(anchor.top, MARGIN, maxTop);
  const left = clamp(anchor.left + (anchor.width - card.width) / 2, MARGIN, maxLeft);
  if (bottom + GAP + card.height + MARGIN <= view.height) return { left, top: bottom + GAP };
  if (right + GAP + card.width + MARGIN <= view.width) return { left: right + GAP, top };
  if (anchor.left - GAP - card.width >= MARGIN) {
    return { left: anchor.left - GAP - card.width, top };
  }
  if (anchor.top - GAP - card.height >= MARGIN) {
    return { left, top: anchor.top - GAP - card.height };
  }
  // Ніде не вміщується: кут, де накриває найменше (за рівних — правий нижній).
  const covered = (p: { left: number; top: number }) =>
    Math.max(0, Math.min(p.left + card.width, right) - Math.max(p.left, anchor.left)) *
    Math.max(0, Math.min(p.top + card.height, bottom) - Math.max(p.top, anchor.top));
  return [
    { left: maxLeft, top: maxTop },
    { left: MARGIN, top: maxTop },
    { left: maxLeft, top: MARGIN },
    { left: MARGIN, top: MARGIN },
  ].reduce((best, p) => (covered(p) < covered(best) ? p : best));
}

/** Спільна рамка елементів, обрізана вікном; поза вікном — `null`. */
export function unionBox(rects: readonly Edges[], view: Size): Box | null {
  if (rects.length === 0) return null;
  const left = Math.max(0, Math.min(...rects.map((r) => r.left)));
  const top = Math.max(0, Math.min(...rects.map((r) => r.top)));
  const right = Math.min(view.width, Math.max(...rects.map((r) => r.right)));
  const bottom = Math.min(view.height, Math.max(...rects.map((r) => r.bottom)));
  if (right - left < 4 || bottom - top < 4) return null;
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * На скільки прокрутити сторінку, щоб елемент став у вільну смугу `from…to` (під шапкою, над
 * карткою внизу): уже там — 0; не вміщується — його верх під верхом смуги.
 */
export function scrollDelta(rect: { top: number; bottom: number }, from: number, to: number) {
  if (rect.top >= from && rect.bottom <= to) return 0;
  if (rect.bottom - rect.top > to - from || rect.top < from) return Math.round(rect.top - from);
  return Math.round(rect.bottom - to);
}
