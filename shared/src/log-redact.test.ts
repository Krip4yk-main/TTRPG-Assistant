import { describe, expect, it } from 'vitest';
import {
  REDACTED,
  compileSecretMatcher,
  isSensitiveLogKey,
  redactLogKeys,
  scrubLogText,
  safeErrorText,
  serializeErrorForLog,
} from './log-redact.js';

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
    'codeVerifier',
    'code_verifier',
    'nonce',
    'state',
    'tokenHash',
    'token_hash',
    'passwordHash',
    'hash',
    'signature',
    'sig',
  ])('%s is sensitive', (key) => {
    expect(isSensitiveLogKey(key)).toBe(true);
  });

  it.each([
    'code',
    'status',
    'userId',
    'route',
    'msg',
    'reqId',
    'key',
    'label',
    'commitHash',
    'hashtag',
    'signatureVersion',
  ])('%s is not', (key) => {
    expect(isSensitiveLogKey(key)).toBe(false);
  });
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
    // Синтетичний токен збирається під час виконання: у коді немає рядка, схожого на справжній
    // токен Telegram (інакше спрацьовує secret scanning GitHub).
    const t = ['123456789', 'X'.repeat(35)].join(':');
    expect(scrubLogText(`https://api.telegram.org/bot${t}/getMe`)).toBe(
      'https://api.telegram.org/bot[REDACTED]/getMe',
    );
  });

  it('masks registered secret values, also in their JSON-escaped form', () => {
    expect(
      scrubLogText(
        'key=s3cr3t-value-0123456789',
        compileSecretMatcher(['s3cr3t-value-0123456789']),
      ),
    ).toBe(`key=${REDACTED}`);
    const quoted = 'abc"def\\ghi-0123456789';
    const json = JSON.stringify({ m: `v ${quoted}` });
    expect(JSON.parse(scrubLogText(json, compileSecretMatcher([quoted])))).toEqual({
      m: `v ${REDACTED}`,
    });
  });

  it('ignores too short secret values (would mask ordinary text)', () => {
    expect(compileSecretMatcher(['a', ''])).toBeNull();
    expect(scrubLogText('a b c', compileSecretMatcher(['a', '']))).toBe('a b c');
  });
});

describe('compileSecretMatcher', () => {
  it('masks several secrets with one precompiled pattern', () => {
    const m = compileSecretMatcher(['first-secret-123', 'second.secret*456']);
    expect(scrubLogText('a first-secret-123 b second.secret*456 c', m)).toBe(
      `a ${REDACTED} b ${REDACTED} c`,
    );
  });

  it('prefers the longer secret when one contains another', () => {
    const m = compileSecretMatcher(['abcdefgh', 'abcdefgh-ijkl']);
    expect(scrubLogText('x abcdefgh-ijkl y', m)).toBe(`x ${REDACTED} y`);
  });
});

/** Як DrizzleQueryError: повідомлення з SQL і параметрами, `query`/`params`, причина mysql2. */
function drizzleError(): Error {
  const cause = Object.assign(
    new Error("Duplicate entry 'SecretNick' for key 'users.nickname_unique'"),
    {
      code: 'ER_DUP_ENTRY',
      errno: 1062,
      sqlState: '23000',
      sqlMessage: "Duplicate entry 'SecretNick' for key 'users.nickname_unique'",
      sql: "insert into users values ('SecretNick', 'jane@example.com')",
    },
  );
  const params = ['SecretNick', 'jane@example.com', 'tok-SECRET-abc'];
  const err = new Error(
    `Failed query: insert into \`users\` (\`nickname\`, \`email\`, \`token\`) values (?, ?, ?)
params: ${params}`,
    { cause },
  );
  err.name = 'DrizzleQueryError';
  return Object.assign(err, { query: 'insert into `users` values (?, ?, ?)', params });
}

describe('serializeErrorForLog', () => {
  it('drops bound values of DB errors: params, the params part of the message, cause messages', () => {
    const out = serializeErrorForLog(drizzleError()) as Record<string, unknown>;
    const text = JSON.stringify(out);
    for (const s of ['SecretNick', 'jane@example.com', 'tok-SECRET-abc', 'params:']) {
      expect(text).not.toContain(s);
    }
    expect(out).toMatchObject({
      type: 'DrizzleQueryError',
      message: expect.stringContaining('Failed query: insert into `users`'),
      cause: { type: 'Error', code: 'ER_DUP_ENTRY', errno: 1062, sqlState: '23000' },
    });
    expect(out.stack).toEqual(expect.stringContaining('    at '));
  });

  it('a bare mysql2 error keeps only code/errno/sqlState, not its quoted values', () => {
    const e = Object.assign(new Error("Duplicate entry 'SecretNick' for key 'x'"), {
      code: 'ER_DUP_ENTRY',
      errno: 1062,
      sqlState: '23000',
      sqlMessage: "Duplicate entry 'SecretNick' for key 'x'",
      sql: "insert ... 'SecretNick'",
    });
    const out = serializeErrorForLog(e) as Record<string, unknown>;
    expect(JSON.stringify(out)).not.toContain('SecretNick');
    expect(out).toMatchObject({ code: 'ER_DUP_ENTRY', errno: 1062, sqlState: '23000' });
  });

  it('keeps ordinary errors readable (message, stack, extra fields)', () => {
    const out = serializeErrorForLog(Object.assign(new Error('boom'), { status: 502 })) as Record<
      string,
      unknown
    >;
    expect(out).toMatchObject({ type: 'Error', message: 'boom', status: 502 });
    expect(String(out.stack)).toMatch(/^Error: boom\n {4}at /);
  });

  it('non-errors pass through', () => {
    expect(serializeErrorForLog('x')).toBe('x');
  });
});

describe('safeErrorText', () => {
  it('DB errors: no params, cause texts or e-mails; optional safe stack frames', () => {
    const text = safeErrorText(drizzleError());
    for (const s of ['SecretNick', 'jane@example.com', 'tok-SECRET-abc', 'params:']) {
      expect(text).not.toContain(s);
    }
    expect(text).toMatch(/^DrizzleQueryError: Failed query: insert into `users`/);
    expect(text).not.toContain('    at ');
    const withStack = safeErrorText(drizzleError(), { stack: true });
    expect(withStack).toContain('    at ');
    expect(withStack).not.toContain('SecretNick');
  });

  it('ordinary errors keep their message; e-mails are masked; non-errors are stringified', () => {
    expect(safeErrorText(new Error('boom'))).toBe('Error: boom');
    expect(safeErrorText(new Error('boom'), { prefixType: false })).toBe('boom');
    expect(safeErrorText(new Error('mail a@example.com'))).toBe('Error: mail [email]');
    expect(safeErrorText('plain')).toBe('plain');
  });
});
