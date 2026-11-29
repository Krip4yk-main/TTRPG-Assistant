import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  type TestRequest,
} from '@angular/common/http/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { SEARCH_GMS_MAX, type SearchGmDto, type SearchGmsInput } from '@nri/shared';
import { GM_DEBOUNCE_MS, GmFilter } from './gm-filter';

const URL = '/api/games/search/gms';
const gm = (publicId: string, games = 2): SearchGmDto => ({
  publicId,
  nickname: `Майстер ${publicId}`,
  avatarUrl: null,
  rating: 4.5,
  games,
});

describe('GmFilter', () => {
  let fixture: ComponentFixture<GmFilter>;
  let http: HttpTestingController;
  let el: HTMLElement;
  let changed: string[][];
  let vanished: string[][];

  const settle = async () => {
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();
  };

  async function create(selected: string[] = []) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await TestBed.configureTestingModule({
      imports: [GmFilter],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideTranslateService()],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(GmFilter);
    changed = [];
    vanished = [];
    fixture.componentInstance.changed.subscribe((ids) => changed.push(ids));
    fixture.componentInstance.vanished.subscribe((ids) => vanished.push(ids));
    fixture.componentRef.setInput('selected', selected);
    fixture.componentRef.setInput('request', { format: 'online', gmPublicIds: selected });
    el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    await settle();
  }

  afterEach(() => {
    http.verify();
    el.remove();
    vi.useRealTimers();
  });

  const field = () => el.querySelector<HTMLInputElement>('input[name="gms"]')!;
  const options = () => [...document.querySelectorAll<HTMLElement>('mat-option')];
  const body = (req: TestRequest) => req.request.body as SearchGmsInput;
  const status = () => el.querySelector('.status')!.textContent!.trim();
  const focus = async () => {
    field().blur();
    field().focus();
    await settle();
  };
  const type = async (value: string) => {
    field().focus();
    field().value = value;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const wait = async (ms = GM_DEBOUNCE_MS) => {
    vi.advanceTimersByTime(ms);
    await settle();
  };
  const answer = async (
    req: TestRequest,
    items: SearchGmDto[],
    nextCursor: string | null = null,
  ) => {
    req.flush({ items, nextCursor });
    await settle();
    await wait(0);
  };

  it('asks for the list narrowed by the other filters, without the chosen GMs', async () => {
    await create();
    await focus();
    http.expectNone(URL);
    await wait();
    const req = http.expectOne(URL);
    expect(body(req)).toEqual({ filters: { format: 'online' }, q: undefined, cursor: undefined });
    await answer(req, [gm('a'), gm('b')]);
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining('Майстер a'),
      expect.stringContaining('Майстер b'),
    ]);
    expect(options()[0]!.textContent).toContain('search.filters.gms.games');
  });

  it('typing waits 300 ms and cancels the stale request', async () => {
    await create();
    await type('ga');
    await wait(GM_DEBOUNCE_MS - 1);
    http.expectNone(URL);
    await wait(1);
    const stale = http.expectOne(URL);
    expect(body(stale).q).toBe('ga');
    await type('gan');
    expect(stale.cancelled).toBe(true);
    await wait();
    await answer(http.expectOne(URL), []);
    expect(status()).toBe('search.filters.gms.none');
  });

  it('choosing adds the GM, clears the field and needs no label request', async () => {
    await create(['a']);
    await answer(http.expectOne(URL), [gm('a')]);
    await type('b');
    await wait();
    await answer(http.expectOne(URL), [gm('a'), gm('b')]);
    expect(options()).toHaveLength(1);
    options()[0]!.click();
    await settle();
    expect(changed).toEqual([['a', 'b']]);
    expect(field().value).toBe('');
    fixture.componentRef.setInput('selected', ['a', 'b']);
    await settle();
    expect(el.querySelector('[data-gm="b"]')!.textContent).toContain('Майстер b');
  });

  it('after a choice the focused field gets a fresh list: ArrowDown opens it', async () => {
    await create();
    await focus();
    await wait();
    await answer(http.expectOne(URL), [gm('a'), gm('b')]);
    options()[0]!.click();
    fixture.componentRef.setInput('selected', ['a']);
    fixture.componentRef.setInput('request', { format: 'online', gmPublicIds: ['a'] });
    await settle();
    expect(document.activeElement).toBe(field());
    await wait();
    await answer(http.expectOne(URL), [gm('a'), gm('b')]);
    field().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true } as never),
    );
    await settle();
    expect(options().map((o) => o.textContent)).toEqual([expect.stringContaining('Майстер b')]);
  });

  it.each(['click', 'keydown'])('an idle list is asked for on %s', async (kind) => {
    await create();
    field().dispatchEvent(
      kind === 'click'
        ? new Event('click', { bubbles: true })
        : new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    await settle();
    await wait();
    await answer(http.expectOne(URL), [gm('a')]);
  });

  it.each([
    ['another filter', { format: 'offline' as const }, { format: 'offline' }],
    [
      'the calendar resolved',
      { calendar: { mode: 'mine' as const } },
      { calendar: { mode: 'mine' } },
    ],
  ])('%s while typing: asked again with the typed text', async (_, request, filters) => {
    await create();
    await type('ga');
    fixture.componentRef.setInput('request', request);
    await settle();
    await wait();
    const req = http.expectOne(URL);
    expect(body(req)).toMatchObject({ filters, q: 'ga' });
    await answer(req, [gm('a')]);
    expect(options()).toHaveLength(1);
    expect(field().value).toBe('ga');
  });

  it('the tenth choice turns the field off: the focus goes to its chip', async () => {
    const ids = Array.from({ length: SEARCH_GMS_MAX - 1 }, (_, i) => `g${i}`);
    await create(ids);
    await answer(
      http.expectOne(URL),
      ids.map((id) => gm(id)),
    );
    await type('z');
    await wait();
    await answer(http.expectOne(URL), [gm('z')]);
    options()[0]!.click();
    fixture.componentRef.setInput('selected', [...ids, 'z']);
    await settle();
    expect(field().disabled).toBe(true);
    expect(document.activeElement).toBe(el.querySelector('[data-gm="z"] .chip-remove'));
  });

  it('«more» loads the next page by the cursor; empty pages go on by themselves', async () => {
    await create();
    await type('x');
    await wait();
    await answer(http.expectOne(URL), [], 'c1');
    let req = http.expectOne(URL);
    expect(body(req).cursor).toBe('c1');
    await answer(req, [gm('a')], 'c2');
    const more = options().at(-1)!;
    expect(more.textContent).toContain('search.loadMore');
    more.click();
    await settle();
    expect(field().value).toBe('x');
    req = http.expectOne(URL);
    expect(body(req)).toMatchObject({ q: 'x', cursor: 'c2' });
    await answer(req, [gm('a'), gm('b')]);
    expect(options()).toHaveLength(2);
  });

  it('labels of a linked choice: one without games stays marked, a missing one vanishes', async () => {
    await create(['a', 'b', 'c']);
    const req = http.expectOne(URL);
    expect(body(req)).toEqual({ filters: {}, publicIds: ['a', 'b', 'c'] });
    await answer(req, [gm('a'), gm('b', 0)]);
    expect(vanished).toEqual([['c']]);
    expect(el.querySelector('[data-gm="a"] .no-games')).toBeNull();
    expect(el.querySelector('[data-gm="b"] .no-games')).not.toBeNull();
    // Рішення «прибрати» — за сторінкою: доти чип на місці.
    expect(el.querySelector('[data-gm="c"]')).not.toBeNull();
  });

  it('labels failed: the choice stays, with a retry', async () => {
    await create(['a']);
    http.expectOne(URL).flush({}, { status: 500, statusText: 'x' });
    await settle();
    expect(vanished).toEqual([]);
    expect(el.querySelector('[data-gm="a"]')!.textContent).toContain('search.filters.gms.unknown');
    el.querySelector<HTMLButtonElement>('.labels-error button')!.click();
    await answer(http.expectOne(URL), [gm('a')]);
    expect(el.querySelector('[data-gm="a"]')!.textContent).toContain('Майстер a');
  });

  it.each([
    [404, 'search.filters.gms.unavailable'],
    [429, 'errors.RATE_LIMITED'],
    [500, 'search.filters.gms.loadError'],
  ])('list error %s is explained, with a retry', async (code, key) => {
    await create();
    await type('a');
    await wait();
    http.expectOne(URL).flush({}, { status: code, statusText: 'x' });
    await settle();
    expect(status()).toContain(key);
    el.querySelector<HTMLButtonElement>('.list-error button')!.click();
    await wait();
    await answer(http.expectOne(URL), [gm('a')]);
    expect(options()).toHaveLength(1);
  });

  it('removing moves the focus to the next chosen, then to the field', async () => {
    await create(['a', 'b']);
    await answer(http.expectOne(URL), [gm('a'), gm('b')]);
    const remove = () => el.querySelector<HTMLButtonElement>('.chip-remove')!;
    remove().click();
    fixture.componentRef.setInput('selected', ['b']);
    await settle();
    expect(changed.at(-1)).toEqual(['b']);
    expect(document.activeElement).toBe(remove());
    remove().click();
    fixture.componentRef.setInput('selected', []);
    await settle();
    expect(document.activeElement).toBe(field());
    await wait();
    http.match(URL);
  });

  it('ten chosen: the field is off with an explanation', async () => {
    const ids = Array.from({ length: SEARCH_GMS_MAX }, (_, i) => `g${i}`);
    await create(ids);
    await answer(
      http.expectOne(URL),
      ids.map((id) => gm(id)),
    );
    expect(field().disabled).toBe(true);
    expect(status()).toBe('search.filters.gms.full');
  });

  it('other filters changed without focus: dropped, asked again on focus', async () => {
    await create();
    await focus();
    await wait();
    await answer(http.expectOne(URL), [gm('a')]);
    field().blur();
    fixture.componentRef.setInput('request', { format: 'offline' });
    await settle();
    await wait();
    expect(options()).toHaveLength(0);
    await focus();
    await wait();
    const req = http.expectOne(URL);
    expect(body(req).filters).toEqual({ format: 'offline' });
    await answer(req, []);
  });
});
