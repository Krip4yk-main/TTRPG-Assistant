import { tocItems } from './page-toc';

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
