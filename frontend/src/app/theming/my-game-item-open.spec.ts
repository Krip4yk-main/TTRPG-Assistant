import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { GAME_STATUSES, type MyGameCardDto } from '@nri/shared';
import { toMyGameItemVm } from '../core/games/my-game-item.vm';
import { FallbackMyGameItem } from './fallback/my-game-item/fallback-my-game-item';
import { QuestBoardMyGameItem } from './themes/quest-board/my-game-item/quest-board-my-game-item';
import { SceneMyGameItem } from './themes/scene/my-game-item/scene-my-game-item';

const game = (over: Partial<MyGameCardDto> = {}) =>
  ({
    id: 7,
    title: 'Прокляття',
    status: 'recruiting',
    staleness: 'ok',
    suspicious: false,
    kind: 'oneshot',
    format: 'online',
    city: null,
    coverUrl: null,
    system: null,
    systemOther: 'Своя',
    startsAt: null,
    nextSessionAt: null,
    nextSessionWindowMinutes: null,
    freeSlots: 1,
    maxPlayers: 4,
    pendingApplications: 2,
    ...over,
  }) as unknown as MyGameCardDto;

describe('«Мої ігри» майстра: картка відкриває сторінку гри', () => {
  async function render(type: Type<unknown>, over: Partial<MyGameCardDto> = {}) {
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: '**', children: [] }]), provideTranslateService()],
    });
    const fixture = TestBed.createComponent(type);
    fixture.componentRef.setInput('item', toMyGameItemVm(game(over), { me: null, seen: null }));
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    const router = TestBed.inject(Router);
    const go = vi.spyOn(router, 'navigateByUrl');
    const click = async (target: Element, init: MouseEventInit = {}) => {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
      await fixture.whenStable();
      const urls = go.mock.calls.map(([u]) => (typeof u === 'string' ? u : router.serializeUrl(u)));
      go.mockClear();
      return urls;
    };
    return { el, click };
  }
  afterEach(() => document.body.replaceChildren());

  const ALL = [
    ['запасна', FallbackMyGameItem],
    ['«Дошка»', QuestBoardMyGameItem],
    ['сцена', SceneMyGameItem],
  ] as const;

  it.each(ALL)('%s: назва — посилання, у кожному стані гри; перехід один', async (_n, type) => {
    for (const status of GAME_STATUSES) {
      const { el, click } = await render(type, { status });
      const a = el.querySelector<HTMLAnchorElement>('h2 a')!;
      expect(a.getAttribute('href'), status).toBe('/games/7');
      expect(a.textContent).toBe('Прокляття');
      expect(await click(a), status).toEqual(['/games/7']);
      TestBed.resetTestingModule();
    }
  });

  it.each(ALL.slice(1))('%s: клік по картці — теж; по діях і заявках — ні', async (_n, type) => {
    const { el, click } = await render(type);
    expect(await click(el.querySelector('.facts')!)).toEqual(['/games/7']);
    expect(await click(el.querySelector('.actions')!)).toEqual([]);
    expect(await click(el.querySelector('.applications')!)).toEqual([]);
    expect(await click(el.querySelector('[data-action="cancel"]')!)).toEqual([]);
    expect(await click(el.querySelector('.applications-link')!)).toEqual(['/games/7/applications']);
    expect(await click(el.querySelector('[data-action="edit"]')!)).toEqual(['/games/7/edit']);
  });

  it.each(ALL.slice(1))('%s: нова вкладка й виділення тексту — не перехід', async (_n, type) => {
    const { el, click } = await render(type);
    for (const init of [{ ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
      expect(await click(el.querySelector('.facts')!, init)).toEqual([]);
    }
    document.getSelection()!.selectAllChildren(el.querySelector('.facts')!);
    expect(await click(el.querySelector('.facts')!)).toEqual([]);
    document.getSelection()!.removeAllRanges();
  });
});
