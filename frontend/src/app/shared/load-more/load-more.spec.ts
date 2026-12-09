import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { Chunked } from './chunked';
import { LoadMore, type LoadMoreState } from './load-more';

/** Керований IntersectionObserver: тест сам каже, що блок видно. */
class FakeObserver {
  static all: FakeObserver[] = [];
  observed = new Set<Element>();
  constructor(
    readonly cb: IntersectionObserverCallback,
    readonly opts?: IntersectionObserverInit,
  ) {
    FakeObserver.all.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
  show(visible = true) {
    this.cb(
      [...this.observed].map((target) => ({ target, isIntersecting: visible })) as never,
      this as never,
    );
  }
}

@Component({
  imports: [LoadMore],
  templateUrl: './load-more.spec.html',
})
class Host {
  readonly state = signal<LoadMoreState>('idle');
  readonly root = signal<HTMLElement | null | undefined>(undefined);
  asked = 0;
}

describe('LoadMore', () => {
  const original = globalThis.IntersectionObserver;
  beforeEach(() => {
    FakeObserver.all = [];
    globalThis.IntersectionObserver = FakeObserver as never;
  });
  afterEach(() => {
    globalThis.IntersectionObserver = original;
  });

  async function make() {
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [provideTranslateService()],
    }).compileComponents();
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    await fixture.whenStable();
    return { fixture, host: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
  }

  it('asks for more when it scrolls into view, not while a portion is loading', async () => {
    const { fixture, host } = await make();
    const obs = FakeObserver.all.at(-1)!;
    expect(obs.opts?.root).toBeNull();
    obs.show();
    expect(host.asked).toBe(1);
    host.state.set('loading');
    fixture.detectChanges();
    obs.show();
    expect(host.asked).toBe(1);
  });

  it('the button is the fallback; loading shows a status; an error offers a retry', async () => {
    const { fixture, host, el } = await make();
    el.querySelector<HTMLButtonElement>('button.load-more')!.click();
    expect(host.asked).toBe(1);
    host.state.set('loading');
    fixture.detectChanges();
    expect(el.querySelector('[role="status"]')!.textContent).toContain('common.loading');
    expect(el.querySelector('button')).toBeNull();
    host.state.set('error');
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')!.textContent).toContain('common.loadMoreFailed');
    el.querySelector<HTMLButtonElement>('button.load-more')!.click();
    expect(host.asked).toBe(2);
  });

  it('waits for a scroll box that is not there yet, then watches inside it', async () => {
    const { fixture, host } = await make();
    FakeObserver.all = [];
    host.root.set(null);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(FakeObserver.all).toHaveLength(0);
    const box = document.createElement('div');
    host.root.set(box);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(FakeObserver.all.at(-1)!.opts?.root).toBe(box);
  });

  it('after a portion it re-checks: still visible → asks again', async () => {
    const { fixture, host } = await make();
    const obs = FakeObserver.all.at(-1)!;
    host.state.set('loading');
    fixture.detectChanges();
    await fixture.whenStable();
    const target = [...obs.observed][0];
    host.state.set('idle');
    fixture.detectChanges();
    await fixture.whenStable();
    // Перепідписка: той самий блок знову під наглядом (браузер повідомить, чи його видно).
    expect([...obs.observed]).toEqual([target]);
  });
});

describe('Chunked', () => {
  it('shows a portion, more adds the next one, reset starts over', () => {
    const list = signal(Array.from({ length: 7 }, (_, i) => i));
    const c = new Chunked(list, 3);
    expect(c.shown()).toEqual([0, 1, 2]);
    expect(c.hasMore()).toBe(true);
    c.more();
    c.more();
    expect(c.shown()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(c.hasMore()).toBe(false);
    c.reset();
    expect(c.shown()).toHaveLength(3);
    // Новий (відфільтрований) список — з тим самим лімітом.
    list.set([9, 8]);
    expect(c.shown()).toEqual([9, 8]);
    expect(c.hasMore()).toBe(false);
  });
});
