import { THEME_IDS } from '@nri/shared';
import { THEMES, THEME_EFFECT_NAMES, type ThemeEffectName } from './theme.registry';

describe('THEMES: фірмові анімації', () => {
  it('моменти: надсилання заявки, відкриття гри, «вас прийнято», ачівка', () => {
    const names: ThemeEffectName[] = [
      'applicationSent',
      'gameOpened',
      'acceptedNotice',
      'achievement',
    ];
    expect(THEME_EFFECT_NAMES).toEqual(names);
  });

  it('ефекти дизайнів — лише для відомих моментів і всі під спільним sendAnimation', () => {
    for (const id of THEME_IDS) {
      for (const [name, def] of Object.entries(THEMES[id].effects ?? {})) {
        expect(THEME_EFFECT_NAMES).toContain(name);
        expect(def?.pref).toBe('sendAnimation');
      }
    }
  });

  it('усі десять дизайнів — під одним перемикачем sendAnimation (відривання «Дошки» теж)', () => {
    for (const id of THEME_IDS) {
      expect(THEMES[id].options).toEqual(['sendAnimation']);
    }
  });

  it('сцена ачівки — в усіх десяти, з лінивого чанка', async () => {
    for (const id of THEME_IDS) {
      await expect(THEMES[id].effects!.achievement!.load()).resolves.toBeTypeOf('function');
    }
  });

  it('«Магіпанк» — конверт на надсилання заявки (лінивий чанк)', async () => {
    const def = THEMES.magicpunk.effects?.applicationSent;
    expect(def?.pref).toBe('sendAnimation');
    await expect(def!.load()).resolves.toBeTypeOf('function');
  });

  it.each([
    ['neon-signs', 'lightNeonSign'],
    ['night-city', 'pulseAlongBus'],
    ['brass-steam', 'printTelegraphTape'],
    ['solar-garden', 'growSprout'],
    ['painted-city', 'paintBrushTag'],
  ] as const)('%s — «заявку подано»: %s (лінивий чанк)', async (id, effect) => {
    const effects = THEMES[id].effects ?? {};
    expect(Object.keys(effects)).toEqual(['applicationSent', 'achievement']);
    expect(effects.applicationSent?.pref).toBe('sendAnimation');
    expect(THEMES[id].options).toContain('sendAnimation');
    const loaded = await effects.applicationSent!.load();
    expect(loaded).toBeTypeOf('function');
    expect(loaded.name).toBe(effect);
  });

  it.each([
    ['holo-market', 'foldIntoProjector'],
    ['dungeon', 'raisePortcullis'],
  ] as const)('%s — «відкриття гри»: %s (лінивий чанк)', async (id, effect) => {
    const effects = THEMES[id].effects ?? {};
    expect(Object.keys(effects)).toEqual(['gameOpened', 'achievement']);
    expect(effects.gameOpened?.pref).toBe('sendAnimation');
    expect(THEMES[id].options).toContain('sendAnimation');
    const loaded = await effects.gameOpened!.load();
    expect(loaded).toBeTypeOf('function');
    expect(loaded.name).toBe(effect);
  });

  it('gothic-gloom — «вас прийнято»: pressWaxSeal (лінивий чанк)', async () => {
    const effects = THEMES['gothic-gloom'].effects ?? {};
    expect(Object.keys(effects)).toEqual(['acceptedNotice', 'achievement']);
    expect(effects.acceptedNotice?.pref).toBe('sendAnimation');
    expect(THEMES['gothic-gloom'].options).toContain('sendAnimation');
    const loaded = await effects.acceptedNotice!.load();
    expect(loaded).toBeTypeOf('function');
    expect(loaded.name).toBe('pressWaxSeal');
  });
});
