import { JSON_BODY_LIMIT } from '@lanfly/common';
import Fastify from 'fastify';
import { ZodError } from 'zod';

import type { Application } from '../app';

import { browserRoutes } from '../api/browser';
import { localRoutes } from '../api/local';
import { peerRoutes } from '../api/peer';
import { logger } from '../logger';
import { isActionFailure } from './errors';
import { HttpError } from './http';
import { sendStatic } from './static';

function serviceStatus(code: string) {
  if (code.endsWith('_NOT_FOUND')) return 404;
  if (
    code.endsWith('_UNAUTHORIZED') ||
    code.endsWith('_TOKEN_INVALID') ||
    code === 'DESKTOP_PEER_MISMATCH' ||
    code === 'ROOM_MISMATCH'
  )
    return 403;
  if (
    code.endsWith('_BUSY') ||
    code.endsWith('_STATE') ||
    code === 'TRANSFER_DUPLICATE' ||
    code === 'MESSAGE_NOT_RETRYABLE'
  )
    return 409;
  if (code === 'PEER_UNREACHABLE' || code === 'PEER_HTTP_ERROR' || code === 'PEER_PROTOCOL')
    return 502;
  if (code === 'INTERNAL_ERROR' || code === 'DISK_ERROR' || code === 'DOWNLOAD_DIR_ERROR')
    return 500;
  return 400;
}

export function createHttpServer(app: Application) {
  const server = Fastify({
    bodyLimit: JSON_BODY_LIMIT,
    exposeHeadRoutes: false,
    forceCloseConnections: true,
  });
  server.addHook('onRequest', async (req, reply) => {
    reply.raw.setHeader('x-content-type-options', 'nosniff');
    reply.raw.setHeader('x-frame-options', 'DENY');
    reply.raw.setHeader('referrer-policy', 'no-referrer');
    if (req.url.startsWith('/api/')) reply.raw.setHeader('cache-control', 'no-store');
  });
  server.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
    if (reply.raw.headersSent || reply.raw.destroyed) {
      if (!reply.raw.writableEnded) reply.raw.destroy();
      return;
    }
    if (error instanceof HttpError) return reply.code(error.status).send({ error: error.message });
    if (isActionFailure(error))
      return reply.code(serviceStatus(error.code)).send({ error: error.code });
    if (error instanceof ZodError) return reply.code(400).send({ error: 'INVALID_INPUT' });
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500)
      return reply
        .code(error.statusCode)
        .send({ error: error.statusCode === 400 ? 'BAD_REQUEST' : error.message });
    logger.error(error);
    return reply.code(500).send({ error: 'INTERNAL_ERROR' });
  });

  server.register(async (local) => localRoutes(local, app));
  server.register(async (browser) => browserRoutes(browser, app), { prefix: '/api/v1/browser' });
  server.register(async (peer) => peerRoutes(peer, app));
  server.setNotFoundHandler(async (req, reply) => {
    const path = new URL(req.raw.url ?? '/', 'http://localhost').pathname;
    if (path.startsWith('/api/') || path.startsWith('/__'))
      return reply.code(404).send({ error: 'NOT_FOUND' });
    await sendStatic(req.raw, reply.raw, path);
    reply.hijack();
  });
  return server;
}
