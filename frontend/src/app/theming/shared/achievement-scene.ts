import { runEffectStage, type EffectStage } from '../effect-stage';
import type { ThemeEffect } from '../theme.registry';

/** Характер появи знаку в дизайні. */
export type AchievementMotion =
  'stamp' | 'ignite' | 'project' | 'glitch' | 'carve' | 'rune' | 'press' | 'grow' | 'spray';

/** Поява самого знаку: кадри й тривалість, мс. */
const ENTER: Record<AchievementMotion, { frames: Keyframe[]; ms: number; easing?: string }> = {
  // Сургуч: падає згори й вдавлюється.
  stamp: {
    ms: 620,
    frames: [
      { transform: 'translateY(-46px) scale(1.7) rotate(-14deg)', opacity: 0 },
      { transform: 'translateY(0) scale(0.9) rotate(2deg)', opacity: 1, offset: 0.6 },
      { transform: 'none', opacity: 1 },
    ],
  },
  // Неон: мерехтить, доки не загориться.
  ignite: {
    ms: 900,
    easing: 'linear',
    frames: [0, 1, 0.1, 0.8, 0.15, 1, 0.4, 1].map((opacity, i, a) => ({
      opacity,
      filter: opacity > 0.5 ? 'brightness(1.5)' : 'brightness(0.6)',
      offset: i / (a.length - 1),
    })),
  },
  // Голограма: лінія розгортається в зображення.
  project: {
    ms: 700,
    frames: [
      { transform: 'scale(1, 0.02)', opacity: 0.3, filter: 'brightness(2)' },
      { transform: 'scale(1, 1.08)', opacity: 1, offset: 0.7 },
      { transform: 'none', opacity: 1, filter: 'none' },
    ],
  },
  // Чип: зсуви кадру.
  glitch: {
    ms: 620,
    easing: 'steps(6, end)',
    frames: [
      { transform: 'translateX(-9px) skewX(14deg)', opacity: 0, clipPath: 'inset(0 0 72% 0)' },
      { transform: 'translateX(7px) skewX(-9deg)', opacity: 1, clipPath: 'inset(34% 0 12% 0)' },
      { transform: 'translateX(-3px)', opacity: 1, clipPath: 'inset(0 0 24% 0)' },
      { transform: 'none', opacity: 1, clipPath: 'inset(0)' },
    ],
  },
  // Камінь: різьблення згори вниз.
  carve: {
    ms: 900,
    easing: 'steps(9, end)',
    frames: [
      { clipPath: 'inset(0 0 100% 0)', transform: 'translateX(-1px)' },
      { clipPath: 'inset(0 0 50% 0)', transform: 'translateX(1px)', offset: 0.5 },
      { clipPath: 'inset(0)', transform: 'none' },
    ],
  },
  // Руна: обертається й спалахує.
  rune: {
    ms: 900,
    frames: [
      { transform: 'rotate(-160deg) scale(0.3)', opacity: 0, filter: 'brightness(2.2)' },
      {
        transform: 'rotate(8deg) scale(1.08)',
        opacity: 1,
        filter: 'brightness(1.5)',
        offset: 0.75,
      },
      { transform: 'none', opacity: 1, filter: 'none' },
    ],
  },
  // Жетон: прес опускається, метал сплющується.
  press: {
    ms: 700,
    frames: [
      { transform: 'scale(1.35, 0.4)', opacity: 0 },
      { transform: 'scale(1.16, 0.82)', opacity: 1, offset: 0.45 },
      { transform: 'scale(0.95, 1.06)', opacity: 1, offset: 0.72 },
      { transform: 'none', opacity: 1 },
    ],
  },
  // Паросток: виростає й хитається.
  grow: {
    ms: 1000,
    frames: [
      { transform: 'translateY(60%) scale(0)', opacity: 0 },
      { transform: 'translateY(0) scale(1.06) rotate(-5deg)', opacity: 1, offset: 0.55 },
      { transform: 'rotate(4deg)', opacity: 1, offset: 0.8 },
      { transform: 'none', opacity: 1 },
    ],
  },
  // Трафарет: фарба лягає плямою.
  spray: {
    ms: 900,
    easing: 'ease-out',
    frames: [
      { clipPath: 'circle(0 at 22% 30%)', opacity: 0.6, filter: 'blur(3px)' },
      { clipPath: 'circle(48% at 60% 45%)', opacity: 0.9, filter: 'blur(1px)', offset: 0.5 },
      { clipPath: 'circle(90% at 50% 50%)', opacity: 1, filter: 'none' },
    ],
  },
};

/** Скільки іскор розлітається після появи. */
const SPARKS = 10;

/**
 * Сторінка ще домальовується (шрифт, плашка) і знак може зсунутись — спалах іде за ним. Міряємо
 * предка: сам знак рухається анімацією.
 */
function follow(source: HTMLElement, { root, box }: EffectStage): void {
  const anchor = source.parentElement;
  const view = source.ownerDocument.defaultView;
  if (!anchor || !view) return;
  const from = anchor.getBoundingClientRect();
  const tick = () => {
    if (!root.isConnected) return;
    const now = anchor.getBoundingClientRect();
    box.style.transform = `translate(${now.left - from.left}px, ${now.top - from.top}px)`;
    view.requestAnimationFrame(tick);
  };
  view.requestAnimationFrame(tick);
}

function burst({ add, play, rect }: EffectStage, from: number): void {
  const size = Math.min(rect.width, rect.height);
  const ring = add('nri-ach-ring');
  play(
    ring,
    [
      { transform: 'scale(0.7)', opacity: 0.9 },
      { transform: 'scale(1.7)', opacity: 0 },
    ],
    [from, from + 700],
    'ease-out',
    'none',
  );
  for (let i = 0; i < SPARKS; i++) {
    const a = (i / SPARKS) * Math.PI * 2;
    const d = size * (0.75 + (i % 3) * 0.15);
    const spark = add('nri-ach-spark');
    play(
      spark,
      [
        { transform: 'translate(-50%, -50%) scale(1)', opacity: 1 },
        {
          transform:
            `translate(calc(-50% + ${Math.round(Math.cos(a) * d)}px), ` +
            `calc(-50% + ${Math.round(Math.sin(a) * d)}px)) scale(0.2)`,
          opacity: 0,
        },
      ],
      [from, from + 800],
      'ease-out',
      'none',
    );
  }
}

/**
 * Сцена ачівки: знак (`source`) з'являється рухом дизайну, далі — кільце й іскри кольору
 * дизайну (`nri-ach-*` у `themes/<дизайн>/achievement.less`). Не довше 1,9 с.
 */
export function achievementScene(motion: AchievementMotion): ThemeEffect {
  return async (source, signal) => {
    await runEffectStage(source, signal, 'nri-ach-stage', (stage) => {
      const enter = ENTER[motion];
      stage.play(source, enter.frames, [0, enter.ms], enter.easing ?? 'ease-out', 'backwards');
      burst(stage, Math.round(enter.ms * 0.75));
      follow(source, stage);
    });
  };
}
