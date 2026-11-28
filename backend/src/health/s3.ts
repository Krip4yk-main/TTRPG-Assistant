import { createHash, createHmac } from 'node:crypto';
import { httpProbe, type ProbeFailure } from './probe.js';
import type { CheckContext } from './model.js';

/**
 * Мінімальний S3-клієнт для перевірок (R2/B2 через S3-API): лише `ListObjectsV2` з підписом
 * AWS Signature V4, без SDK. Ключі ніколи не потрапляють у результат чи помилку.
 */
export type S3Target = {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string | undefined;
};

export type S3Object = { key: string; lastModified: number };

export type S3ListResult =
  | { ok: true; latencyMs: number; objects: S3Object[] }
  | {
      ok: false;
      latencyMs: number;
      reason: 'denied' | 'not_found' | 'http' | ProbeFailure['reason'];
      httpStatus?: number;
    };

const sha256 = (data: string): string => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string): Buffer =>
  createHmac('sha256', key).update(data).digest();

/** RFC 3986: усе, крім `A-Za-z0-9-._~`. */
export const uriEncode = (s: string): string =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** Регіон підпису: заданий, із адреси B2 (`s3.<регіон>.backblazeb2.com`), інакше `auto` (R2). */
export function signingRegion(endpoint: string, region?: string): string {
  if (region) return region;
  const m = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/i.exec(new URL(endpoint).hostname);
  return m ? m[1]!.toLowerCase() : 'auto';
}

export type SignInput = {
  method: string;
  host: string;
  /** Уже закодований шлях. */
  path: string;
  query: Record<string, string>;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `YYYYMMDDTHHMMSSZ`. */
  amzDate: string;
};

/** Заголовки запиту з підписом AWS SigV4 (порожнє тіло). */
export function signV4(input: SignInput): Record<string, string> {
  const payloadHash = sha256('');
  const date = input.amzDate.slice(0, 8);
  const query = Object.keys(input.query)
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(input.query[k]!)}`)
    .join('&');
  const headers: Record<string, string> = {
    host: input.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': input.amzDate,
  };
  const names = Object.keys(headers).sort();
  const canonical = [
    input.method,
    input.path,
    query,
    names.map((n) => `${n}:${headers[n]}\n`).join(''),
    names.join(';'),
    payloadHash,
  ].join('\n');
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', input.amzDate, scope, sha256(canonical)].join('\n');
  let key = hmac(`AWS4${input.secretAccessKey}`, date);
  for (const part of [input.region, 's3', 'aws4_request']) key = hmac(key, part);
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
  };
}

const amzDateOf = (ms: number): string =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

const XML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
};
const unxml = (s: string): string => s.replace(/&(amp|lt|gt|quot|apos);/g, (e) => XML_ENTITIES[e]!);

/** Розбір відповіді ListObjectsV2: ключі й `LastModified`. */
export function parseListObjects(xml: string): S3Object[] {
  const out: S3Object[] = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(m[1]!)?.[1];
    const lm = /<LastModified>([\s\S]*?)<\/LastModified>/.exec(m[1]!)?.[1];
    const at = lm ? Date.parse(lm) : NaN;
    if (key !== undefined && Number.isFinite(at)) out.push({ key: unxml(key), lastModified: at });
  }
  return out;
}

/** `ListObjectsV2` (path-style) з префіксом; до 1000 об'єктів (нам вистачає: ≤ 30 бекапів, файли доби). */
export async function s3List(
  ctx: Pick<CheckContext, 'fetch' | 'signal'>,
  target: S3Target,
  prefix: string,
): Promise<S3ListResult> {
  const base = new URL(target.endpoint);
  const path = `${base.pathname.replace(/\/+$/, '')}/${uriEncode(target.bucket)}`;
  const query = { 'list-type': '2', 'max-keys': '1000', prefix };
  const headers = signV4({
    method: 'GET',
    host: base.host,
    path,
    query,
    region: signingRegion(target.endpoint, target.region),
    accessKeyId: target.accessKeyId,
    secretAccessKey: target.secretAccessKey,
    amzDate: amzDateOf(Date.now()),
  });
  const qs = Object.entries(query)
    .map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`)
    .join('&');
  // `host` ставить сам fetch (заборонений заголовок); підписано той самий `base.host`.
  const sendHeaders = Object.fromEntries(Object.entries(headers).filter(([k]) => k !== 'host'));
  const res = await httpProbe(ctx, `${base.origin}${path}?${qs}`, {
    headers: sendHeaders,
    readBody: true,
    maxBytes: 1024 * 1024,
  });
  if (!res.ok) return { ok: false, latencyMs: res.latencyMs, reason: res.reason };
  if (res.status === 401 || res.status === 403) {
    return { ok: false, latencyMs: res.latencyMs, reason: 'denied', httpStatus: res.status };
  }
  if (res.status === 404)
    return { ok: false, latencyMs: res.latencyMs, reason: 'not_found', httpStatus: 404 };
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, latencyMs: res.latencyMs, reason: 'http', httpStatus: res.status };
  }
  return { ok: true, latencyMs: res.latencyMs, objects: parseListObjects(res.body) };
}
