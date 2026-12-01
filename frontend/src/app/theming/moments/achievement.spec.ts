import { AchievementMoment, ACHIEVEMENT_STORAGE_KEY } from './achievement';

describe('AchievementMoment', () => {
  const m = new AchievementMoment();
  beforeEach(() => localStorage.removeItem(ACHIEVEMENT_STORAGE_KEY));
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(ACHIEVEMENT_STORAGE_KEY);
  });

  it('the newest unseen one, once; the others are marked as seen too', () => {
    expect(m.take('a', ['x', 'y'])).toBe('x');
    expect(m.take('a', ['x', 'y'])).toBeNull();
    expect(m.take('a', ['z', 'x', 'y'])).toBe('z');
  });

  it('people are separate; nothing earned — nothing stored', () => {
    expect(m.take('a', [])).toBeNull();
    expect(localStorage.getItem(ACHIEVEMENT_STORAGE_KEY)).toBeNull();
    m.take('a', ['x']);
    expect(m.take('b', ['x'])).toBe('x');
  });

  it('broken or unavailable storage — no scene (or it would play every time)', () => {
    localStorage.setItem(ACHIEVEMENT_STORAGE_KEY, '{oops');
    expect(m.take('a', ['x'])).toBeNull();
    localStorage.removeItem(ACHIEVEMENT_STORAGE_KEY);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    expect(m.take('a', ['x'])).toBeNull();
  });
});
