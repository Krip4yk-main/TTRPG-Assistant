import { TestBed } from '@angular/core/testing';
import { TourDom } from './tour-dom';

/** Розмітка шапки: «Мої ігри» видно на широкому екрані, на вузькому — лише в меню. */
function page(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

describe('TourDom', () => {
  let dom: TourDom;
  let root: HTMLElement | undefined;
  const never = () => false;

  beforeEach(() => {
    // jsdom не має розкладки: елемент із data-hidden — невидимий.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const size = this.closest('[data-hidden]') ? 0 : 10;
      return new DOMRect(0, 0, size, size);
    });
    dom = TestBed.inject(TourDom);
  });

  afterEach(() => {
    root?.remove();
    root = undefined;
    vi.restoreAllMocks();
  });

  const menuStep = { anchors: [{ name: 'nav-x', all: true }], menu: true };

  it('перший видимий із переліку; all — усі видимі; немає — порожньо', () => {
    root = page(`
      <i data-tour="a" data-hidden></i><i data-tour="b" id="b1"></i><i data-tour="b" id="b2"></i>`);
    const ids = (all: boolean) =>
      dom.find({ anchors: [{ name: 'a' }, { name: 'b', all }] }).map((e) => e.id);
    expect(ids(false)).toEqual(['b1']);
    expect(ids(true)).toEqual(['b1', 'b2']);
    expect(dom.find({ anchors: [{ name: 'a' }] })).toEqual([]);
  });

  it('елемент у згорнутому меню — відкриває його, потім сама закриває', async () => {
    root = page(`
      <a data-tour="nav-x" data-hidden></a>
      <button data-tour="nav-menu" aria-expanded="false"></button>`);
    const button = root.querySelector('button')!;
    let item: HTMLElement | null = null;
    button.addEventListener('click', () => {
      const open = button.getAttribute('aria-expanded') !== 'true';
      button.setAttribute('aria-expanded', String(open));
      if (open) {
        item = document.createElement('a');
        item.dataset['tour'] = 'nav-x';
        root!.append(item);
      } else item?.remove();
    });
    expect(dom.find(menuStep)).toEqual([button]);
    await dom.reveal(menuStep, never);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(dom.find(menuStep)).toEqual([item]);
    expect(dom.menuInTheWay([item!])).toBe(true); // не в меню — уже на сторінці
    expect(dom.menuInTheWay([button])).toBe(false);
    button.dataset['hidden'] = ''; // екран став широким — закривається однаково
    dom.closeMenu();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    dom.closeMenu();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('головного ще немає, а запасний є — чекає недовго; немає жодного — довше', async () => {
    const step = { anchors: [{ name: 'a' }, { name: 'b' }] };
    const took = async () => {
      const from = performance.now();
      await dom.reveal(step, never);
      return performance.now() - from;
    };
    root = page('<i data-tour="b"></i>');
    expect(await took()).toBeLessThan(900);
    root.innerHTML = '';
    expect(await took()).toBeGreaterThan(1200);
  });

  it('елемент на екрані — меню не чіпає', async () => {
    root = page('<a data-tour="nav-x"></a><button data-tour="nav-menu" data-hidden></button>');
    const click = vi.spyOn(root.querySelector('button')!, 'click');
    await dom.reveal(menuStep, never);
    expect(click).not.toHaveBeenCalled();
  });

  it('чужа накладка — не меню навчання; фокус у ньому чи на його кнопці — його', async () => {
    root = page(`
      <a data-tour="nav-x" data-hidden></a>
      <button data-tour="nav-menu" aria-expanded="false"></button>`);
    const button = root.querySelector('button')!;
    button.addEventListener('click', () => {
      button.setAttribute('aria-expanded', 'true');
      button.setAttribute('aria-controls', 'tour-menu');
      const pane = document.createElement('div');
      pane.className = 'cdk-overlay-pane';
      pane.innerHTML = '<div id="tour-menu"><a data-tour="nav-x" id="item"></a></div>';
      root!.append(pane);
    });
    await dom.reveal(menuStep, never);
    const item = root.querySelector('#item')!;
    expect([dom.overlayOpen(), dom.foreignOverlay()]).toEqual([true, false]);
    expect([dom.ownsMenuFocus(item), dom.ownsMenuFocus(button)]).toEqual([true, true]);
    expect(dom.ownsMenuFocus(document.body)).toBe(false);
    const dialog = document.createElement('div');
    dialog.className = 'cdk-overlay-pane';
    dialog.innerHTML = '<p></p>';
    root.append(dialog);
    expect(dom.foreignOverlay()).toBe(true);
  });

  it('зайнято: відкрита накладка (не підказка) чи поле введення', () => {
    expect(dom.overlayOpen()).toBe(false);
    root = page(`
      <div class="cdk-overlay-pane mat-mdc-tooltip-panel"><b></b></div>
      <div class="cdk-overlay-pane" id="pane"></div><input />`);
    expect(dom.overlayOpen()).toBe(false);
    root.querySelector('#pane')!.append(document.createElement('b'));
    expect(dom.overlayOpen()).toBe(true);
    expect(dom.typing()).toBe(false);
    root.querySelector('input')!.focus();
    expect(dom.typing()).toBe(true);
  });
});
