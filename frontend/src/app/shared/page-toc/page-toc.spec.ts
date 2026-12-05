import { TOC_TOP_GAP, tocItems, tocScrollTarget } from './page-toc';

describe('tocItems', () => {
  it('collects section headings with ids, in page order, skipping empty ones', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <section><h2 id="a">Профіль</h2></section>
      <nri-x><section><h2 id="b"> Вигляд </h2></section></nri-x>
      <section><h2>Без id</h2></section>
      <section><h2 id="c"></h2></section>
      <div><h2 id="d">Не розділ</h2></div>`;
    expect(tocItems(root)).toEqual([
      { id: 'a', label: 'Профіль' },
      { id: 'b', label: 'Вигляд' },
    ]);
  });
});

describe('tocScrollTarget', () => {
  // Вікно 900 px, шапка 64 px → видно 836 px.
  it('a section that fits is centred in the visible area below the header', () => {
    // Розділ 300 px, зараз на 1000 px нижче верху вікна, сторінку прокручено на 200.
    expect(tocScrollTarget({ top: 1000, height: 300 }, 200, 900, 64)).toBe(1200 - 64 - 268);
  });

  it('a section taller than the screen starts with a gap below the header, not flush', () => {
    expect(tocScrollTarget({ top: 1000, height: 2000 }, 0, 900, 64)).toBe(1000 - 64 - TOC_TOP_GAP);
  });

  it('never scrolls above the page top', () => {
    expect(tocScrollTarget({ top: 50, height: 100 }, 0, 900, 64)).toBe(0);
  });
});
