import type { FastifyInstance } from 'fastify';

import {
  retryMessageInput,
  sendMessageInput,
  sendFileInput,
  transferIdInput,
} from '@lanfly/common';
import { z } from 'zod';

import type { Application } from '../app';

import { clientAddress, HttpError, streamUploads } from '../core/http';

const nameSchema = z.object({ name: z.string().trim().min(1).max(64) });
const joinSchema = nameSchema.extend({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

declare module 'fastify' {
  interface FastifyRequest {
    browserId: string;
  }
}

export function browserRoutes(api: FastifyInstance, app: Application) {
  api.addHook('onRequest', async (req) => {
    const origin = req.headers.origin;
    if (origin && URL.parse(origin)?.host !== req.headers.host)
      throw new HttpError(403, 'FORBIDDEN');
    if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'FORBIDDEN');
    if (req.method !== 'GET' && !origin) throw new HttpError(403, 'ORIGIN_REQUIRED');
  });
  api.get('/address', async (req) => ({ address: clientAddress(req.raw) }));
  api.post('/join', async (req, reply) => {
    const { token, name } = joinSchema.parse(req.body);
    const result = app.network.join(token, name, clientAddress(req.raw));
    reply.header('set-cookie', result.cookie);
    return { id: result.id };
  });

  api.register(async (browser) => {
    browser.decorateRequest('browserId', '');
    browser.addHook('onRequest', async (req) => {
      req.browserId = app.network.authenticate(req.raw);
    });
    browser.get('/state', async (req) => app.network.state(req.browserId));
    browser.patch('/profile', async (req, reply) => {
      app.network.rename(req.browserId, nameSchema.parse(req.body).name);
      return reply.code(204).send();
    });
    browser.post('/messages', async (req) => {
      const { peerId, text } = sendMessageInput.parse(req.body);
      return app.network.sendText(req.browserId, peerId, text);
    });
    browser.post('/messages/:messageId/retry', async (req) =>
      app.network.retry(req.browserId, retryMessageInput.parse(req.params).messageId),
    );
    browser.post('/transfers', async (req) => {
      const { peerId, file } = sendFileInput.parse(req.body);
      return app.network.sendFile(req.browserId, peerId, file);
    });
    browser.delete('/transfers/:transferId', async (req, reply) => {
      app.network.cancel(req.browserId, transferIdInput.parse(req.params).transferId);
      return reply.code(204).send();
    });
    browser.get<{ Querystring: { client?: string } }>('/events', (req, reply) => {
      reply.hijack();
      app.network.attach(req.browserId, reply.raw, req.query.client === '2');
    });
    browser.get<{ Params: { id: string } }>('/download/:id', async (req, reply) => {
      await app.network.download(req.browserId, req.params.id, reply.raw);
      reply.hijack();
    });
    browser.register(async (uploads) => {
      streamUploads(uploads);
      uploads.post<{ Params: { id: string } }>('/upload/:id', async (req, reply) => {
        await app.network.upload(req.browserId, req.params.id, req.raw, reply.raw);
        reply.hijack();
      });
    });
  });
}
