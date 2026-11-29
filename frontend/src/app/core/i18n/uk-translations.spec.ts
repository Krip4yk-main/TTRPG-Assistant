import {
  APPLICATION_CANCEL_REASONS,
  APPLICATION_MEMBERSHIPS,
  APPLICATION_STATUSES,
  CONSTRAINT_RESPONSES,
  ERROR_CODES,
  IMAGE_URL_INVALID_REASONS,
  SESSION_STATUSES,
} from '@nri/shared';
import uk from '../../../assets/i18n/uk.json';

describe('uk.json', () => {
  it('має переклад для кожного коду помилки API', () => {
    const errors = uk.errors as unknown as Record<string, unknown>;
    const missing = ERROR_CODES.filter((code) => !errors[code]);
    expect(missing).toEqual([]);
  });

  it('має текст для кожної причини IMAGE_URL_INVALID', () => {
    const texts = (uk.errors as unknown as Record<string, Record<string, string>>)['imageUrl']!;
    expect(IMAGE_URL_INVALID_REASONS.filter((r) => !texts[r])).toEqual([]);
  });

  it('має ключ «Видалений користувач»', () => {
    expect(uk.user.deleted).toBe('Видалений користувач');
  });

  it('має другий бейдж завершеного членства: гравцеві — на «ви», майстру — нейтральний', () => {
    const ended = APPLICATION_MEMBERSHIPS.filter((m) => m !== 'active');
    const my: Record<string, string> = uk.games.applications.my.membership;
    const gm: Record<string, string> = uk.games.applications.gm.membership;
    for (const texts of [my, gm]) expect(Object.keys(texts).sort()).toEqual([...ended].sort());
    expect(ended.filter((m) => !/(^|\s)(ви|вас)\s/i.test(my[m]!))).toEqual([]);
    expect(ended.filter((m) => /(^|\s)(ви|вас)\s/i.test(gm[m]!))).toEqual([]);
  });

  it('підказки замість кнопки «Подати заявку» — завершені речення', () => {
    const d: Record<string, unknown> = uk.games.details;
    const keys = ['closedHint', 'heldHint', 'startedHint', 'pausedHint', 'bannedHint'];
    expect(keys.filter((k) => !String(d[k] ?? '').endsWith('.'))).toEqual([]);
  });

  it('має підписи статусів заявок, причин скасування й відповідей на обмеження', () => {
    const a = uk.games.applications as unknown as Record<string, Record<string, string>>;
    expect(APPLICATION_STATUSES.filter((s) => !a['status']![s] || !a['statusGroup']![s])).toEqual(
      [],
    );
    expect(APPLICATION_CANCEL_REASONS.filter((r) => !a['cancelReason']![r])).toEqual([]);
    expect([...CONSTRAINT_RESPONSES, 'none'].filter((r) => !a['constraintResponse']![r])).toEqual(
      [],
    );
  });

  it('має підписи, підтвердження й результати для кожної дії майстра з учасником', () => {
    const m = uk.members as unknown as Record<string, Record<string, unknown>>;
    for (const action of ['kick', 'ban', 'blacklist']) {
      expect(m['actions']![action]).toBeTruthy();
      expect(m['done']![action]).toBeTruthy();
      expect(m['confirm']![action]).toMatchObject({
        title: expect.any(String),
        text: expect.any(String),
        confirm: expect.any(String),
      });
    }
    expect(uk.games.confirm.startBelowMin.text).toContain('Почати все одно?');
  });

  it('має підписи статусів сесій і підписи, результати для кожної дії над сесією', () => {
    const sessions = uk.sessions as unknown as Record<string, Record<string, string>>;
    expect([...SESSION_STATUSES, 'awaiting'].filter((st) => !sessions['status']![st])).toEqual([]);
    for (const action of ['reschedule', 'cancel', 'finish']) {
      expect(sessions['actions']![action]).toBeTruthy();
      expect(sessions['actionsAria']![action]).toContain('{{when}}');
      expect(sessions['done']![action]).toBeTruthy();
    }
  });
});
