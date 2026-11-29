import { Clipboard } from '@angular/cdk/clipboard';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import type { PublicGameDto } from '@nri/shared';
import uk from '../../../../assets/i18n/uk.json';
import { GameShare, type GameShareResult } from './game-share';

const campaign = {
  id: 7,
  title: 'Туман над Дніпром',
  system: { id: 1, name: 'D&D 5e' },
  systemOther: null,
  kind: 'campaign',
  nextSessionAt: '2026-11-19T17:00:00.000Z',
  nextSessionWindowMinutes: null,
  timezone: 'Europe/Kyiv',
  freeSlots: 2,
} as unknown as PublicGameDto;
const oneshot = { ...campaign, kind: 'oneshot' } as PublicGameDto;

describe('GameShare', () => {
  let fixture: ComponentFixture<GameShare>;
  let results: GameShareResult[];

  const el = () => fixture.nativeElement as HTMLElement;
  const overlay = () => document.querySelector('.cdk-overlay-container') as HTMLElement | null;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  /** Підміняє частину `navigator` на час тесту. */
  const stubNavigator = (key: 'share' | 'clipboard', value: unknown) =>
    Object.defineProperty(navigator, key, { value, configurable: true, writable: true });

  async function create(game = campaign, accepting = true) {
    await TestBed.configureTestingModule({
      imports: [GameShare],
      providers: [provideTranslateService({ fallbackLang: 'uk' })],
    }).compileComponents();
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    fixture = TestBed.createComponent(GameShare);
    results = [];
    fixture.componentInstance.result.subscribe((r) => results.push(r));
    fixture.componentRef.setInput('game', game);
    fixture.componentRef.setInput('accepting', accepting);
    await settle();
  }
  const click = async (selector: string, root: ParentNode = el()) => {
    root.querySelector<HTMLElement>(selector)!.click();
    await settle();
  };

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'share');
    Reflect.deleteProperty(navigator, 'clipboard');
    overlay()?.replaceChildren();
    history.replaceState(null, '', '/');
  });

  it('system share: text and the canonical link without page parameters', async () => {
    history.replaceState(null, '', '/games/7?poll=3&action=resume#x');
    const share = vi.fn().mockResolvedValue(undefined);
    stubNavigator('share', share);
    await create();
    await click('button.share');
    expect(share).toHaveBeenCalledExactlyOnceWith({
      title: 'Туман над Дніпром',
      text: 'Туман над Дніпром — D&D 5e · кампанія · вільних місць: 2',
      url: `${location.origin}/games/7`,
    });
    expect(overlay()?.querySelector('.share-copy') ?? null).toBeNull();
    expect(results).toEqual([]);
  });

  it('oneshot text: the date with the zone; a closed game has no slots, a full one says so', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    stubNavigator('share', share);
    await create(oneshot, false);
    await click('button.share');
    const text = share.mock.calls[0]![0].text as string;
    expect(text).toMatch(/^Туман над Дніпром — D&D 5e · 19 лист\. 2026 р\., 19:00/);
    expect(text).not.toContain('місць');
    fixture.componentRef.setInput('game', {
      ...oneshot,
      nextSessionAt: null,
      freeSlots: 0,
      system: null,
      systemOther: 'Своя',
    });
    fixture.componentRef.setInput('accepting', true);
    await settle();
    await click('button.share');
    expect(share.mock.calls[1]![0].text).toBe('Туман над Дніпром — Своя · вільних місць немає');
  });

  it.each(['AbortError', 'InvalidStateError'])('%s of the system menu is silent', async (name) => {
    stubNavigator('share', vi.fn().mockRejectedValue(new DOMException('x', name)));
    await create();
    await click('button.share');
    await settle();
    expect(overlay()?.querySelector('.share-copy') ?? null).toBeNull();
    expect(results).toEqual([]);
  });

  it('a refused system share opens the own menu instead', async () => {
    stubNavigator('share', vi.fn().mockRejectedValue(new DOMException('x', 'NotAllowedError')));
    await create();
    await click('button.share');
    await settle();
    expect(overlay()!.querySelector('.share-copy')).not.toBeNull();
  });

  it('no system share: menu with the Telegram link and copying', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubNavigator('clipboard', { writeText });
    await create();
    await click('button.share');
    const tg = overlay()!.querySelector<HTMLAnchorElement>('a.share-telegram')!;
    const href = new URL(tg.href);
    expect(href.origin + href.pathname).toBe('https://t.me/share/url');
    expect(href.searchParams.get('url')).toBe(`${location.origin}/games/7`);
    expect(href.searchParams.get('text')).toBe(
      'Туман над Дніпром — D&D 5e · кампанія · вільних місць: 2',
    );
    expect(tg.rel).toContain('noopener');
    await click('.share-copy', overlay()!);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(`${location.origin}/games/7`);
    expect(results).toEqual([{ copied: true, url: `${location.origin}/games/7` }]);
  });

  it.each([true, false])('no Clipboard API: falls back to CDK (copied: %s)', async (copied) => {
    stubNavigator('clipboard', undefined);
    await create();
    const copy = vi.spyOn(TestBed.inject(Clipboard), 'copy').mockReturnValue(copied);
    await click('button.share');
    await click('.share-copy', overlay()!);
    expect(copy).toHaveBeenCalledExactlyOnceWith(`${location.origin}/games/7`);
    expect(results).toEqual([{ copied, url: `${location.origin}/games/7` }]);
  });
});
