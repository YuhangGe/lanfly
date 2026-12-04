import type { FastifyInstance } from 'fastify';
import type { IncomingMessage, ServerResponse } from 'node:http';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message?: string,
  ) {
    super(message ?? `HTTP ${status}`);
  }
}

/** File routes own the stream, including when a browser supplies the file's original MIME type. */
export function streamUploads(server: FastifyInstance) {
  server.removeAllContentTypeParsers();
  server.addContentTypeParser('*', (_request, payload, done) => done(null, payload));
}

export function sendJson(res: ServerResponse, status: number, data: unknown): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function sendError(res: ServerResponse, status: number, code: string): void {
  sendJson(res, status, { error: code });
}

export function clientAddress(req: IncomingMessage): string {
  const address = req.socket.remoteAddress ?? '';
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

export function isLoopback(req: IncomingMessage): boolean {
  const address = clientAddress(req);
  return address === '127.0.0.1' || address === '::1' || address === 'localhost';
}

export function isLocalHostHeader(req: IncomingMessage): boolean {
  const header = req.headers.host;
  if (!header) return false;
  try {
    const hostname = new URL(`http://${header}`).hostname;
    return (
      hostname === '127.0.0.1' ||
      hostname === 'localhost' ||
      hostname === '::1' ||
      hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

export function isLocalOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const hostname = new URL(origin).hostname;
    return (
      hostname === '127.0.0.1' ||
      hostname === 'localhost' ||
      hostname === '::1' ||
      hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

/** 本地 UI 接口只允许 loopback 访问，避免局域网内其它机器操作本机下载目录。 */
export function isTrustedLocalRequest(req: IncomingMessage): boolean {
  return isLoopback(req) && isLocalHostHeader(req) && isLocalOrigin(req);
}
