import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import type { GameRollDto } from '@nri/shared';

/**
 * Лоток кидка (План 57) поки схований: власник чекає на вигляд кубиків у стилі дизайнів (беклог,
 * «Кубики з виглядом і скіни на продаж»). Увімкнути — `true`.
 */
export const DICE_TRAY_ENABLED: boolean = false;

/** Скільки кубиків показуємо в лотку; решта — плашкою «ще N». */
export const TRAY_DICE_MAX = 12;
/** Скільки триває кидок, мс. */
export const TRAY_ROLL_MS = 900;
const TICK_MS = 70;

/** Елемент лотка: кубик (грані, знак, що випало) або стале число. */
export type TrayItem =
  | { kind: 'die'; sides: number; sign: 1 | -1; value: number }
  | { kind: 'number'; sign: 1 | -1; value: number }
  | { kind: 'more'; count: number };

/** Кубики й числа кидка в порядку виразу; понад `TRAY_DICE_MAX` кубиків — одна плашка «ще N». */
export function trayItems(roll: Pick<GameRollDto, 'parts'>, max = TRAY_DICE_MAX): TrayItem[] {
  const items: TrayItem[] = [];
  let dice = 0;
  let hidden = 0;
  for (const p of roll.parts) {
    if (p.kind === 'number') {
      items.push({ kind: 'number', sign: p.sign, value: p.value });
      continue;
    }
    for (const value of p.values) {
      if (dice < max) items.push({ kind: 'die', sides: p.sides, sign: p.sign, value });
      else hidden++;
      dice++;
    }
  }
  if (hidden) {
    const numbers = items.findIndex((i) => i.kind === 'number');
    const more: TrayItem = { kind: 'more', count: hidden };
    if (numbers < 0) items.push(more);
    else items.splice(numbers, 0, more);
  }
  return items;
}

/**
 * Лоток останнього кидка (План 57): кожен кинутий кубик своєю формою (d4 — трикутник, d6 —
 * квадрат, d20 — шестикутник…) і сталі числа плашками; `1d6+6` — один кубик і плашка «+6».
 * Коли `animate`, кубики коротко котяться з миготінням граней і лягають на те, що випало; інакше —
 * одразу результат.
 */
@Component({
  selector: 'nri-dice-tray',
  imports: [TranslatePipe],
  templateUrl: './dice-tray.html',
  styleUrl: './dice-tray.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiceTray {
  readonly roll = input.required<GameRollDto>();
  readonly animate = input(true);

  protected readonly items = computed(() => trayItems(this.roll()));
  /** Під час кидка — випадкові грані замість справжніх. */
  protected readonly faces = signal<number[] | null>(null);
  protected readonly rolling = computed(() => this.faces() !== null);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    effect(() => {
      const roll = this.roll();
      const animate = this.animate();
      untracked(() => this.start(roll, animate));
    });
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  protected face(i: number, item: TrayItem): number {
    const f = this.faces();
    return f && item.kind === 'die' ? f[i]! : item.kind === 'more' ? item.count : item.value;
  }

  private start(roll: GameRollDto, animate: boolean): void {
    this.stop();
    if (!animate) return;
    const items = trayItems(roll);
    const shuffle = () =>
      items.map((it) => (it.kind === 'die' ? 1 + Math.floor(Math.random() * it.sides) : 0));
    this.faces.set(shuffle());
    const started = Date.now();
    this.timer = setInterval(() => {
      if (Date.now() - started >= TRAY_ROLL_MS) this.stop();
      else this.faces.set(shuffle());
    }, TICK_MS);
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.faces.set(null);
  }
}
