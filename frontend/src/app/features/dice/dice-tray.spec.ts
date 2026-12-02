import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import type { GameRollDto } from '@nri/shared';
import { DiceTray, TRAY_ROLL_MS, trayItems } from './dice-tray';

const roll = (parts: GameRollDto['parts'], total: number): GameRollDto => ({
  id: 1,
  roller: null,
  mine: true,
  expression: 'x',
  parts,
  total,
  hidden: false,
  outcome: null,
  createdAt: '2026-12-02T10:00:00.000Z',
});

describe('trayItems', () => {
  it('1d6+6: one die and one plate', () => {
    expect(
      trayItems(
        roll(
          [
            { kind: 'dice', sign: 1, sides: 6, values: [4] },
            { kind: 'number', sign: 1, value: 6 },
          ],
          10,
        ),
      ),
    ).toEqual([
      { kind: 'die', sides: 6, sign: 1, value: 4 },
      { kind: 'number', sign: 1, value: 6 },
    ]);
  });

  it('every die of a pool, signs kept; more than the cap — one «more» plate before numbers', () => {
    const items = trayItems(
      roll(
        [
          { kind: 'dice', sign: 1, sides: 6, values: [1, 2, 3] },
          { kind: 'dice', sign: -1, sides: 4, values: [2] },
          { kind: 'number', sign: -1, value: 1 },
        ],
        3,
      ),
      3,
    );
    expect(items).toEqual([
      { kind: 'die', sides: 6, sign: 1, value: 1 },
      { kind: 'die', sides: 6, sign: 1, value: 2 },
      { kind: 'die', sides: 6, sign: 1, value: 3 },
      { kind: 'more', count: 1 },
      { kind: 'number', sign: -1, value: 1 },
    ]);
  });
});

describe('DiceTray', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function open(animate: boolean) {
    await TestBed.configureTestingModule({
      imports: [DiceTray],
      providers: [provideTranslateService()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DiceTray);
    fixture.componentRef.setInput(
      'roll',
      roll(
        [
          { kind: 'dice', sign: 1, sides: 20, values: [17] },
          { kind: 'number', sign: 1, value: 6 },
        ],
        23,
      ),
    );
    fixture.componentRef.setInput('animate', animate);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('rolls briefly, then the die lands on what came up; the plate never changes', async () => {
    const { fixture, el } = await open(true);
    expect(el.querySelector('.tray')!.classList).toContain('rolling');
    expect(el.querySelector('.die')!.getAttribute('data-sides')).toBe('20');
    expect(el.querySelector('.plate')!.textContent!.trim()).toBe('6');
    expect(el.querySelector('.total')!.textContent!.trim()).toBe('…');
    vi.advanceTimersByTime(TRAY_ROLL_MS + 100);
    fixture.detectChanges();
    expect(el.querySelector('.tray')!.classList).not.toContain('rolling');
    expect(el.querySelector('.die .face')!.textContent!.trim()).toBe('17');
    expect(el.querySelector('.total')!.textContent!.trim()).toBe('23');
  });

  it('animation off: the result at once', async () => {
    const { el } = await open(false);
    expect(el.querySelector('.tray')!.classList).not.toContain('rolling');
    expect(el.querySelector('.die .face')!.textContent!.trim()).toBe('17');
    expect(el.querySelector('.total')!.textContent!.trim()).toBe('23');
  });
});
