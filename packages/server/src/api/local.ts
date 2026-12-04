import type { FastifyInstance } from 'fastify';
import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  connectPeerInput,
  forgetPeerInput,
  hostNameInput,
  retryMessageInput,
  sendFileInput,
  sendMessageInput,
  transferIdInput,
  inputSettingsSchema,
  inputConnectSchema,
  desktopRequestInput,
  desktopDisplayInput,
  desktopAcceptInput,
  desktopRejectInput,
  desktopOfferInput,
  desktopIceInput,
  desktopBitrateInput,
  desktopKeyboardInput,
} from '@lanfly/common';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { Application } from '../app';

import { ErrorCodes, throwActionError } from '../core/errors';
import { HttpError, isTrustedLocalRequest, sendError, sendJson, streamUploads } from '../core/http';
import { logger } from '../logger';

export function localRoutes(server: FastifyInstance, app: Application) {
  server.addHook('onRequest', async (request) => {
    if (!isTrustedLocalRequest(request.raw)) throw new HttpError(403, 'FORBIDDEN');
  });
  server.get<{ Querystring: { client?: string } }>('/events', (request, reply) => {
    reply.hijack();
    app.events.add(reply.raw, request.query.client === '2');
  });
  server.register(
    async (api) => {
      api.get('/state', async () => app.getState());
      api.post('/messages', async (req) => app.sendMessage(sendMessageInput.parse(req.body)));
      api.post('/messages/:messageId/retry', async (req) =>
        app.retryMessage(retryMessageInput.parse(req.params)),
      );
      api.post('/peers', async (req) => app.connectPeer(connectPeerInput.parse(req.body)));
      api.put('/peers/:peerId/name', async (req, reply) => {
        const { peerId } = forgetPeerInput.parse(req.params);
        const { name } = hostNameInput.parse(req.body);
        await app.renameHost(peerId, name);
        return reply.code(204).send();
      });
      api.delete('/peers/:peerId', async (req, reply) => {
        app.forgetPeer(forgetPeerInput.parse(req.params));
        return reply.code(204).send();
      });
      api.post('/transfers', async (req) => app.sendFile(sendFileInput.parse(req.body)));
      api.delete(
        '/transfers/:transferId',
        async (req, reply) =>
          app.cancelTransfer(transferIdInput.parse(req.params)) ?? reply.code(204).send(),
      );
      api.post('/downloads/open', async () => app.openDownloads());
      api.get('/input/status', async () => app.input.status());
      api.post('/input/refresh', async () => app.input.refresh());
      api.post('/input/permissions', async () => app.input.permissions());
      api.put('/input/settings', async (req) =>
        app.input.configure(inputSettingsSchema.parse(req.body)),
      );
      api.post('/input/enable', async () => {
        if (app.desktop.hasActive()) throwActionError('INPUT_BUSY');
        return app.input.enable();
      });
      api.post('/input/disable', async () => app.input.disable());
      api.post('/input/connection', async (req) => {
        const { peerId, role, edge } = inputConnectSchema.parse(req.body);
        if (app.desktop.hasActive()) throwActionError('INPUT_BUSY');
        return app.input.connect(app.peerTarget(peerId), { role, edge });
      });
      api.delete('/input/connection', async () => app.input.forget());
      api.get('/desktop/status', async () => app.desktop.status());
      api.post('/desktop/permissions', async () => app.desktop.permissions());
      api.get('/desktop/state', async () => app.desktop.state(app.identity.id));
      api.get('/desktop/displays/:peerId', async (req) =>
        app.desktop.displayModes(desktopDisplayInput.parse(req.params).peerId),
      );
      api.post('/desktop/sessions', async (req) =>
        app.desktop.request(app.identity.id, desktopRequestInput.parse(req.body)),
      );
      api.post('/desktop/accept', async (req) => {
        const { sessionId, control } = desktopAcceptInput.parse(req.body);
        return app.desktop.accept(sessionId, control);
      });
      api.post('/desktop/reject', async (req, reply) => {
        const { sessionId, reason } = desktopRejectInput.parse(req.body);
        await app.desktop.reject(sessionId, reason);
        return reply.code(204).send();
      });
      api.post('/desktop/offer', async (req) => {
        const { sessionId, sdp } = desktopOfferInput.parse(req.body);
        return app.desktop.offer(app.identity.id, sessionId, sdp);
      });
      api.post('/desktop/ice', async (req, reply) => {
        const { sessionId, candidate } = desktopIceInput.parse(req.body);
        await app.desktop.ice(app.identity.id, sessionId, candidate);
        return reply.code(204).send();
      });
      api.post('/desktop/stop', async (req, reply) => {
        const { sessionId, reason } = desktopRejectInput.parse(req.body);
        await app.desktop.stopSession(app.identity.id, sessionId, reason);
        return reply.code(204).send();
      });
      api.put('/desktop/bitrate', async (req, reply) => {
        const { sessionId, bitrate } = desktopBitrateInput.parse(req.body);
        await app.desktop.setBitrate(app.identity.id, sessionId, bitrate);
        return reply.code(204).send();
      });
      api.post('/desktop/keyboard', async (req) =>
        app.desktop.keyboard(app.identity.id, desktopKeyboardInput.parse(req.body)),
      );
      api.register(async (uploads) => {
        streamUploads(uploads);
        uploads.post<{ Params: { transferId: string } }>(
          '/upload/:transferId',
          async (req, reply) => {
            await handleLocalUpload(app, req.raw, reply.raw, req.params.transferId);
            reply.hijack();
          },
        );
      });
    },
    { prefix: '/api/v1/local' },
  );
}

async function handleLocalUpload(
  app: Application,
  request: IncomingMessage,
  response: ServerResponse,
  transferId: string,
): Promise<void> {
  if (app.network.outgoing.has(transferId)) {
    await app.network.upload(app.identity.id, transferId, request, response);
    return;
  }

  const transfer = app.transfers.get(transferId);
  if (!transfer || transfer.direction !== 'out') {
    sendError(response, 404, ErrorCodes.TRANSFER_NOT_FOUND);
    return;
  }
  if (!transfer.remoteToken) {
    sendError(response, 409, ErrorCodes.TRANSFER_STATE);
    return;
  }
  if (transfer.status !== 'ready') {
    sendError(response, 409, ErrorCodes.TRANSFER_STATE);
    return;
  }

  const declared = Number(request.headers['content-length'] ?? Number.NaN);
  if (Number.isFinite(declared) && declared !== transfer.file.size) {
    app.transfers.fail(transferId, ErrorCodes.TRANSFER_STATE);
    app.messages.setFileStatusByTransfer(transferId, 'failed', ErrorCodes.TRANSFER_STATE);
    sendError(response, 400, ErrorCodes.TRANSFER_STATE);
    return;
  }

  const target = app.peerTarget(transfer.peerId);
  const { request: remoteRequest, done } = app.remote.openUpload(
    target,
    transfer.id,
    transfer.remoteToken,
    transfer.file.size,
  );

  let canceled = false;
  app.transfers.setCancel(transferId, () => {
    canceled = true;
    request.destroy();
    remoteRequest.destroy(new Error('canceled'));
  });
  app.transfers.update(transferId, { status: 'sending' });

  request.on('aborted', () => {
    canceled = true;
    remoteRequest.destroy(new Error('client aborted'));
  });

  let received = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      app.transfers.progress(transferId, received);
      callback(null, chunk);
    },
  });

  try {
    await pipeline(request, meter, remoteRequest);
    const result = await done;
    if (result.status !== 200) {
      throw new Error(`peer rejected upload: ${result.status} ${result.body.slice(0, 200)}`);
    }
    if (received !== transfer.file.size) {
      throw new Error(`upload size mismatch: ${received} != ${transfer.file.size}`);
    }
    app.transfers.complete(transferId);
    app.messages.setFileStatusByTransfer(transferId, 'sent');
    if (!response.writableEnded) sendJson(response, 200, { ok: true });
  } catch (error) {
    const state = app.transfers.get(transferId)?.status;
    if (!canceled && state !== 'canceled') {
      const code = ErrorCodes.TRANSFER_UPLOAD_FAILED;
      app.transfers.fail(transferId, code);
      app.messages.setFileStatusByTransfer(transferId, 'failed', code);
      logger.debug(`上传 ${transfer.file.name} 失败：${String(error)}`);
    }
    if (!response.writableEnded && !canceled) {
      sendError(response, 502, ErrorCodes.TRANSFER_UPLOAD_FAILED);
    }
  } finally {
    app.transfers.clearCancel(transferId);
  }
}
