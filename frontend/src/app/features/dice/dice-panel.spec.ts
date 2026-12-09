import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import { diceStats, parseDice, type GameChangedPing, type GameRollDto } from '@nri/shared';
import { SocketService } from '../../core/realtime/socket.service';
import { DicePanel } from './dice-panel';
import { formatChance, histogram } from './dice';

const roll = (over: Partial<GameRollDto> = {}): GameRollDto => ({
  id: 1,
  roller: { publicId: 'p1', nickname: 'Марта', avatarUrl: null },
  mine: false,
  expression: '1d6 + 1d20 + 5',
  parts: [
    { kind: 'dice', sign: 1, sides: 6, values: [3] },
    { kind: 'dice', sign: 1, sides: 20, values: [17] },
    { kind: 'number', sign: 1, value: 5 },
  ],
  total: 25,
  hidden: false,
  outcome: null,
  createdAt: '2026-12-02T10:00:00.000Z',
  ...over,
});

describe('dice helpers', () => {
  it('formats chances and groups wide ranges into bars', () => {
    expect(formatChance(1)).toBe('100%');
    expect(formatChance(0.234)).toBe('23,4%');
    expect(formatChance(0.00001)).toBe('<0,1%');
    expect(formatChance(0.99999)).toBe('>99,9%');
    const p = parseDice('100d6');
    const bars = histogram(diceStats(p.ok ? p.terms : []), 40);
    expect(bars.length).toBeLessThanOrEqual(40);
    expect(bars[0]!.from).toBe(100);
    expect(bars.at(-1)!.to).toBe(600);
    expect(Math.max(...bars.map((b) => b.height))).toBe(1);
    // Рівномірний 1d100 лишається рівним і з вужчою останньою групою (лише «100»).
    const q = parseDice('1d100');
    const flat = histogram(diceStats(q.ok ? q.terms : []), 40);
    expect(flat.at(-1)).toMatchObject({ from: 100, to: 100 });
    expect(new Set(flat.map((b) => b.height.toFixed(9)))).toEqual(new Set(['1.000000000']));
  });
});

describe('DicePanel', () => {
  const pings = new Subject<GameChangedPing>();

  async function open(items: GameRollDto[] = [roll()], gm = false, hasMore = false) {
    await TestBed.configureTestingModule({
      imports: [DicePanel],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        {
          provide: SocketService,
          useValue: {
            on: () => pings,
            connected$: new Subject(),
            sessionLost$: new Subject(),
            connect: () => {},
            disconnect: () => {},
          },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(DicePanel);
    fixture.componentRef.setInput('gameId', 7);
    fixture.componentRef.setInput('gm', gm);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/games/7/rolls').flush({ items, hasMore });
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const expr = el.querySelector<HTMLInputElement>('input.expr')!;
    const type = (v: string) => {
      expr.value = v;
      expr.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    return { fixture, el, http, expr, type };
  }

  it('shows who rolled what, the breakdown and the chance of that or more', async () => {
    const { el } = await open();
    const li = el.querySelector('[data-roll="1"]')!;
    expect(li.querySelector('.total')!.textContent!.trim()).toBe('25');
    expect(li.textContent).toContain('Марта');
    expect(li.textContent).toContain('1d6 + 1d20 + 5');
    expect(li.querySelector('.parts')!.textContent).toContain('1d6 (3)');
    expect(li.querySelector('.parts')!.textContent).toContain('+ 1d20 (17)');
    expect(li.querySelector('.meta')!.textContent).toContain('dice.chance.atLeast');
  });

  it('the chance under a roll cycles: at least → at most → exactly → at least; remembered', async () => {
    localStorage.removeItem('nri.dice.chance');
    const { el, fixture } = await open();
    const btn = () => el.querySelector<HTMLButtonElement>('[data-roll="1"] button.chance-toggle')!;
    expect(btn().getAttribute('data-mode')).toBe('atLeast');
    for (const mode of ['atMost', 'exactly', 'atLeast']) {
      btn().click();
      fixture.detectChanges();
      expect(btn().getAttribute('data-mode')).toBe(mode);
      expect(btn().textContent).toContain(`dice.chance.${mode}`);
    }
    btn().click();
    expect(localStorage.getItem('nri.dice.chance')).toBe('atMost');
    localStorage.removeItem('nri.dice.chance');
  });

  it('odds for a complex roll: min, average, max and the chance of at least X', async () => {
    const { el, type, fixture } = await open([]);
    type('1d6+1d20+5');
    const dd = [...el.querySelectorAll('.numbers dd')].map((d) => d.textContent!.trim());
    expect(dd.slice(0, 3)).toEqual(['7', '19', '31']);
    const target = el.querySelector<HTMLInputElement>('.target-input')!;
    target.value = '31';
    target.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(el.querySelector('.chance')!.textContent).toBe('0,8%');
    expect(el.querySelectorAll('.bar').length).toBe(25);
    type('1d6*2');
    expect(el.querySelector('.numbers')).toBeNull();
    expect(el.querySelector('.odds')!.textContent).toContain('dice.errors.syntax');
  });

  it('quick dice add to the expression; Roll sends it and the result tops the feed', async () => {
    const { el, http, expr, fixture } = await open([]);
    const die = (n: number) =>
      [...el.querySelectorAll<HTMLButtonElement>('button.die')].find(
        (b) => b.textContent!.trim() === `d${n}`,
      )!;
    die(6).click();
    die(6).click();
    fixture.detectChanges();
    expect(expr.value).toBe('1d20 + 2d6');
    el.querySelector<HTMLButtonElement>('button.roll')!.click();
    const req = http.expectOne((r) => r.method === 'POST');
    expect(req.request.body).toEqual({ expression: '1d20 + 2d6' });
    req.flush(roll({ id: 9, mine: true, total: 20 }));
    await fixture.whenStable();
    fixture.detectChanges();
    const first = el.querySelector('.feed li')!;
    expect(first.getAttribute('data-roll')).toBe('9');
    expect(first.classList).toContain('mine');
  });

  it('a hidden roll: the label depends on who rolls; the request carries hidden', async () => {
    const { el, http, fixture } = await open([], true);
    const box = el.querySelector<HTMLInputElement>('input.hidden-roll')!;
    expect(el.querySelector('.hide-toggle')!.textContent).toContain('dice.hiddenGm');
    box.click();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('button.roll')!.click();
    const req = http.expectOne((r) => r.method === 'POST');
    expect(req.request.body).toEqual({ expression: '1d20', hidden: true });
    req.flush(roll({ id: 3, mine: true, hidden: true, outcome: 'crit' }));
    await fixture.whenStable();
    fixture.detectChanges();
    const li = el.querySelector('[data-roll="3"]')!;
    expect(li.classList).toContain('secret');
    expect(li.querySelector('.secret-badge')!.textContent).toContain('dice.hiddenBadge');
    expect(li.querySelector('.outcome')!.textContent).toContain('dice.outcome.crit');
  });

  it('players see the player label; a player hidden roll is marked for the GM', async () => {
    const p = await open([]);
    expect(p.el.querySelector('.hide-toggle')!.textContent).toContain('dice.hiddenPlayer');
    TestBed.resetTestingModule();
    const g = await open([roll({ hidden: true, outcome: 'fail' })], true);
    expect(g.el.querySelector('.secret-badge')!.textContent).toContain('dice.hiddenToYou');
    expect(g.el.querySelector('[data-roll="1"]')!.getAttribute('data-outcome')).toBe('fail');
  });

  it('a «rolls» ping for this game reloads the feed; other games are ignored', async () => {
    const { el, http, fixture } = await open();
    pings.next({ gameId: 8, scope: 'rolls' });
    http.expectNone('/api/games/7/rolls');
    pings.next({ gameId: 7, scope: 'rolls' });
    http.expectOne('/api/games/7/rolls').flush({ items: [roll({ id: 2, total: 4 }), roll()] });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelectorAll('.feed li')).toHaveLength(2);
    expect(el.querySelector('[data-roll="2"]')!.classList).toContain('fresh');
    // Озвучується лише новий кидок; сама стрічка — не живий регіон.
    expect(el.querySelector('.feed')!.hasAttribute('aria-live')).toBe(false);
    expect(el.querySelector('p.nri-visually-hidden[role="status"]')!.textContent).toContain(
      'dice.announce',
    );
  });

  describe('older rolls', () => {
    const ids = (el: HTMLElement) =>
      [...el.querySelectorAll('.feed li[data-roll]')].map((li) =>
        Number(li.getAttribute('data-roll')),
      );
    const older = (http: HttpTestingController, before: number) =>
      http.expectOne(
        (r) => r.url === '/api/games/7/rolls' && r.params.get('before') === String(before),
      );

    it('load after the last one; the end of the feed is quiet when nothing is left', async () => {
      const { el, http, fixture } = await open([roll({ id: 3 }), roll({ id: 2 })], false, true);
      expect(el.querySelector('.feed .more')).not.toBeNull();
      el.querySelector<HTMLButtonElement>('.feed .load-more')!.click();
      fixture.detectChanges();
      expect(el.querySelector('.feed .more [role="status"]')!.textContent).toContain(
        'dice.loadingMore',
      );
      older(http, 2).flush({ items: [roll({ id: 1 })], hasMore: false });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(ids(el)).toEqual([3, 2, 1]);
      expect(el.querySelector('.feed .more')).toBeNull();
      // Старіші кидки не підсвічуються як нові.
      expect(el.querySelector('[data-roll="1"]')!.classList).not.toContain('fresh');
    });

    it('a ping refreshes the newest page and keeps what was loaded below it', async () => {
      const { el, http, fixture } = await open([roll({ id: 3 }), roll({ id: 2 })], false, true);
      el.querySelector<HTMLButtonElement>('.feed .load-more')!.click();
      older(http, 2).flush({ items: [roll({ id: 1 })], hasMore: false });
      await fixture.whenStable();
      pings.next({ gameId: 7, scope: 'rolls' });
      http
        .expectOne('/api/games/7/rolls')
        .flush({ items: [roll({ id: 4 }), roll({ id: 3 }), roll({ id: 2 })], hasMore: true });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(ids(el)).toEqual([4, 3, 2, 1]);
      expect(el.querySelector('.feed .more')).toBeNull();
    });

    it('a failed page says so and can be tried again', async () => {
      const { el, http, fixture } = await open([roll({ id: 2 })], false, true);
      el.querySelector<HTMLButtonElement>('.feed .load-more')!.click();
      older(http, 2).flush(null, { status: 500, statusText: 'x' });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(el.querySelector('.feed .more [role="alert"]')!.textContent).toContain(
        'dice.moreFailed',
      );
      el.querySelector<HTMLButtonElement>('.feed .load-more')!.click();
      older(http, 2).flush({ items: [roll({ id: 1 })], hasMore: false });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(ids(el)).toEqual([2, 1]);
    });

    it('own new rolls do not cut off the older ones already loaded', async () => {
      const many = Array.from({ length: 60 }, (_, i) => roll({ id: 60 - i }));
      const { el, http, fixture } = await open(many.slice(0, 50), false, true);
      el.querySelector<HTMLButtonElement>('.feed .load-more')!.click();
      older(http, 11).flush({ items: many.slice(50), hasMore: false });
      await fixture.whenStable();
      el.querySelector<HTMLButtonElement>('button.roll')!.click();
      http.expectOne((r) => r.method === 'POST').flush(roll({ id: 61, mine: true }));
      await fixture.whenStable();
      fixture.detectChanges();
      expect(ids(el)).toHaveLength(61);
    });
  });
});
