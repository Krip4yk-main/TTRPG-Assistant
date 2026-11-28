import { describe, expect, it } from 'vitest';
import { REDACTED, isSensitiveLogKey, redactLogKeys, scrubLogText } from './log-redact.js';

describe('isSensitiveLogKey', () => {
  it.each([
    'cookie',
    'set-cookie',
    'authorization',
    'x-csrf-token',
    'x-internal-key',
    'password',
    'newPassword',
    'token',
    'sessionToken',
    'INTERNAL_API_KEY',
    'apiKey',
    'devLoginCode',
    'DEV_LOGIN_CODES',
    'DEV_OWNER_KEY',
    'email',
    'secret',
    'GOOGLE_CLIENT_SECRET',
  ])('%s is sensitive', (key) => {
    expect(isSensitiveLogKey(key)).toBe(true);
  });

  it.each(['code', 'status', 'userId', 'route', 'msg', 'reqId', 'key', 'label'])(
    '%s is not',
    (key) => {
      expect(isSensitiveLogKey(key)).toBe(false);
    },
  );
});

describe('redactLogKeys', () => {
  it('replaces sensitive keys at any depth and keeps the rest', () => {
    const out = redactLogKeys({
      a: { b: { password: 'p', ok: 1 } },
      list: [{ token: 't' }],
      headers: { cookie: 'sid=1', 'user-agent': 'x' },
    });
    expect(out).toEqual({
      a: { b: { password: REDACTED, ok: 1 } },
      list: [{ token: REDACTED }],
      headers: { cookie: REDACTED, 'user-agent': 'x' },
    });
  });

  it('does not mutate the input and survives cycles', () => {
    const input: Record<string, unknown> = { password: 'p' };
    input.self = input;
    const out = redactLogKeys(input) as Record<string, unknown>;
    expect(input.password).toBe('p');
    expect(out.password).toBe(REDACTED);
  });

  it('passes Error instances through untouched (the err serializer handles them)', () => {
    const err = new Error('x');
    expect((redactLogKeys({ err }) as { err: unknown }).err).toBe(err);
  });
});

describe('scrubLogText', () => {
  it('masks e-mail addresses', () => {
    expect(scrubLogText('mail to Jane.Doe+x@example.co.uk failed')).toBe('mail to [email] failed');
  });

  it('keeps Telegram-style @usernames', () => {
    expect(scrubLogText('Бот @nri_bot запущено')).toBe('Бот @nri_bot запущено');
  });

  it('masks the ICS feed token path segment', () => {
    expect(scrubLogText('GET https://x.example/api/cal/AbC-123_xyz.ics?x=1')).toBe(
      'GET https://x.example/api/cal/[REDACTED]?x=1',
    );
  });

  it('masks credentials in URLs', () => {
    expect(scrubLogText('connect mysql://nri:hunter2@mysql:3306/nri')).toBe(
      'connect mysql://[REDACTED]@mysql:3306/nri',
    );
  });

  it('masks Telegram bot tokens', () => {
    const t = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
    expect(scrubLogText(`https://api.telegram.org/bot${t}/getMe`)).toBe(
      'https://api.telegram.org/bot[REDACTED]/getMe',
    );
  });

  it('masks registered secret values, also in their JSON-escaped form', () => {
    expect(scrubLogText('key=s3cr3t-value-0123456789', ['s3cr3t-value-0123456789'])).toBe(
      `key=${REDACTED}`,
    );
    const quoted = 'abc"def\\ghi-0123456789';
    const json = JSON.stringify({ m: `v ${quoted}` });
    expect(JSON.parse(scrubLogText(json, [quoted]))).toEqual({ m: `v ${REDACTED}` });
  });

  it('ignores too short secret values (would mask ordinary text)', () => {
    expect(scrubLogText('a b c', ['a', ''])).toBe('a b c');
  });
});
