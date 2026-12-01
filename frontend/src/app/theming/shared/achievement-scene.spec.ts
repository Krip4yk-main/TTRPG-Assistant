import { fakeAnimate } from '../../../testing/fake-animate';
import { EFFECT_TIMEOUT_MS } from '../theme.service';
import { achievementScene, type AchievementMotion } from './achievement-scene';

const MOTIONS: AchievementMotion[] = [
  'stamp',
  'ignite',
  'project',
  'glitch',
  'carve',
  'rune',
  'press',
  'grow',
  'spray',
];

describe('achievementScene', () => {
  let source: HTMLElement;
  const original = Element.prototype.animate;
  beforeEach(() => {
    source = document.createElement('div');
    document.body.append(source);
    vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 72, 72));
  });
  afterEach(() => {
    Element.prototype.animate = original;
    source.remove();
    vi.restoreAllMocks();
  });

  it.each(MOTIONS)('%s: plays on the mark, cleans up, fits the effect time', async (motion) => {
    const { animate, anims } = fakeAnimate(true);
    Element.prototype.animate = animate as unknown as typeof original;
    await achievementScene(motion)(source, new AbortController().signal, (k) => k);
    expect(anims.some((a) => a.target === source)).toBe(true);
    // Кільце й іскри не застигають до й після спалаху (у стилях вони прозорі).
    for (const a of anims) if (a.target !== source) expect(a.options.fill).toBe('none');
    const end = Math.max(
      ...anims.map((a) => Number(a.options.delay ?? 0) + Number(a.options.duration ?? 0)),
    );
    expect(end).toBeLessThan(EFFECT_TIMEOUT_MS);
    expect(document.querySelector('.nri-ach-stage')).toBeNull();
  });

  it('an abort removes everything at once', async () => {
    const { animate } = fakeAnimate(false);
    Element.prototype.animate = animate as unknown as typeof original;
    const abort = new AbortController();
    const done = achievementScene('stamp')(source, abort.signal, (k) => k);
    expect(document.querySelector('.nri-ach-stage')).not.toBeNull();
    abort.abort();
    await done;
    expect(document.querySelector('.nri-ach-stage')).toBeNull();
  });
});
