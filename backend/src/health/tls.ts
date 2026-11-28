import { connect } from 'node:tls';

/**
 * Дані сертифіката хоста: чи пройшов перевірку ланцюжка та імені (`authorized`), код помилки
 * перевірки (напр. `CERT_HAS_EXPIRED`) і дата завершення (`validTo`, epoch ms).
 */
export type TlsInfo = { authorized: boolean; errorCode: string | null; validTo: number | null };
export type TlsProbe = (host: string, port: number, signal: AbortSignal) => Promise<TlsInfo>;

/** Реальна перевірка: TLS-рукостискання з SNI, без HTTP; з'єднання закривається одразу. */
export const defaultTlsProbe: TlsProbe = (host, port, signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    const socket = connect({ host, port, servername: host, rejectUnauthorized: false });
    const onAbort = () => socket.destroy(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    socket.once('close', () => signal.removeEventListener('abort', onAbort));
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      const validTo = cert?.valid_to ? Date.parse(cert.valid_to) : NaN;
      const err = socket.authorizationError as unknown;
      const errorCode =
        typeof err === 'string' ? err : err ? ((err as { code?: string }).code ?? 'UNKNOWN') : null;
      resolve({
        authorized: socket.authorized,
        errorCode,
        validTo: Number.isFinite(validTo) ? validTo : null,
      });
      socket.end();
    });
    socket.once('error', (e) => {
      socket.destroy();
      reject(e);
    });
  });
