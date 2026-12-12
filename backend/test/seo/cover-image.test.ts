import { describe, expect, it } from 'vitest';
import { createCoverLoader } from '../../src/seo/cover-image.js';
import { SafeFetchError } from '../../src/http/safe-fetch.js';

describe('cover loader', () => {
  const png = Buffer.from('fake-png');
  it('returns the picture as base64 with its type', async () => {
    const load = createCoverLoader(async () => ({
      headers: { 'content-type': 'image/png; charset=binary' },
      body: png,
    }));
    expect(await load('https://img.example/a.png')).toEqual({
      mime: 'image/png',
      base64: png.toString('base64'),
    });
  });

  it('anything wrong — no cover: not https, a private address, not a picture, AVIF, a failed fetch', async () => {
    const ok = createCoverLoader(async () => ({
      headers: { 'content-type': 'image/png' },
      body: png,
    }));
    expect(await ok('http://img.example/a.png')).toBeNull();
    expect(await ok('https://127.0.0.1/a.png')).toBeNull();
    expect(await ok('not a url')).toBeNull();
    const html = createCoverLoader(async () => ({
      headers: { 'content-type': 'text/html' },
      body: png,
    }));
    expect(await html('https://img.example/a')).toBeNull();
    const avif = createCoverLoader(async () => ({
      headers: { 'content-type': 'image/avif' },
      body: png,
    }));
    expect(await avif('https://img.example/a.avif')).toBeNull();
    const empty = createCoverLoader(async () => ({
      headers: { 'content-type': 'image/png' },
      body: null,
    }));
    expect(await empty('https://img.example/a.png')).toBeNull();
    const fail = createCoverLoader(async () => {
      throw new SafeFetchError('timeout');
    });
    expect(await fail('https://img.example/a.png')).toBeNull();
  });
});
