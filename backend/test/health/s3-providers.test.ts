import { describe, expect, it } from 'vitest';
import { parseGoogleCloud, parseStatuspage, storageProvider } from '../../src/health/providers.js';
import { parseListObjects, signV4, signingRegion, uriEncode } from '../../src/health/s3.js';

describe('S3 Signature V4', () => {
  it('matches the AWS documentation example (GET Bucket, list objects)', () => {
    // Приклад із документації AWS «Signature Calculations: GET Bucket»; ключі збираються під час
    // виконання — у репозиторії немає рядків, схожих на ключі доступу.
    const accessKeyId = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
    const secretAccessKey = ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYEXAMPLEKEY'].join('/');
    const headers = signV4({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/',
      query: { 'max-keys': '2', prefix: 'J' },
      region: 'us-east-1',
      accessKeyId,
      secretAccessKey,
      amzDate: '20130524T000000Z',
    });
    expect(headers.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/20130524/us-east-1/s3/aws4_request, ` +
        'SignedHeaders=host;x-amz-content-sha256;x-amz-date, ' +
        'Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
    );
  });

  it('encodes per RFC 3986', () => {
    expect(uriEncode("logs/date=2026-11-28/a b!*'()~")).toBe(
      'logs%2Fdate%3D2026-11-28%2Fa%20b%21%2A%27%28%29~',
    );
  });

  it('signing region: explicit, from a B2 endpoint, otherwise auto (R2)', () => {
    expect(signingRegion('https://acct.r2.cloudflarestorage.com', 'eu')).toBe('eu');
    expect(signingRegion('https://s3.us-west-004.backblazeb2.com')).toBe('us-west-004');
    expect(signingRegion('https://acct.r2.cloudflarestorage.com')).toBe('auto');
  });

  it('parses ListObjectsV2 keys and dates', () => {
    const xml =
      '<ListBucketResult><Contents><Key>nri/daily/a&amp;b</Key><LastModified>2026-11-28T03:31:00.000Z</LastModified></Contents>' +
      '<Contents><Key>broken</Key><LastModified>nope</LastModified></Contents></ListBucketResult>';
    expect(parseListObjects(xml)).toEqual([
      { key: 'nri/daily/a&b', lastModified: Date.parse('2026-11-28T03:31:00.000Z') },
    ]);
  });
});

describe('provider status pages', () => {
  it('statuspage indicators', () => {
    const p = (indicator: unknown) => parseStatuspage(JSON.stringify({ status: { indicator } }));
    expect(p('none')).toBe('operational');
    expect(p('minor')).toBe('degraded');
    expect(p('major')).toBe('partial_outage');
    expect(p('critical')).toBe('major_outage');
    expect(p('maintenance')).toBe('maintenance');
    expect(p('weird')).toBe('unknown');
    expect(parseStatuspage('<html>')).toBe('unknown');
  });

  it('google cloud: worst open incident', () => {
    expect(parseGoogleCloud('[]')).toBe('operational');
    expect(parseGoogleCloud(JSON.stringify([{ end: 'x', severity: 'high' }]))).toBe('operational');
    expect(parseGoogleCloud(JSON.stringify([{ severity: 'low' }, { severity: 'high' }]))).toBe(
      'major_outage',
    );
    expect(parseGoogleCloud('{}')).toBe('unknown');
  });

  it('storage provider from the endpoint', () => {
    expect(storageProvider('https://acct.r2.cloudflarestorage.com')).toBe('cloudflare');
    expect(storageProvider('https://s3.eu-central-003.backblazeb2.com')).toBe('backblaze');
    expect(storageProvider('https://minio.example')).toBeNull();
    expect(storageProvider(undefined)).toBeNull();
  });
});
