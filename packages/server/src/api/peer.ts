import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  DESKTOP_TOKEN_HEADER,
  helloRequestSchema,
  hostNameInput,
  PEER_DESKTOP_PREFIX,
  PEER_HELLO_PATH,
  PEER_INFO_PATH,
  PEER_MESSAGES_PATH,
  PEER_TRANSFERS_PATH,
  peerMessageSchema,
  transferOfferSchema,
} from '@lanfly/common';
import { lookup } from 'node:dns/promises';
import { createWriteStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { Application } from '../app';

import { ErrorCodes } from '../core/errors';
import { clientAddress, HttpError, streamUploads, sendError, sendJson } from '../core/http';
import { safeTokenEquals, matchesRoom } from '../core/security';
import { logger } from '../logger';
import { finalizeFile, temporaryPath } from '../services/downloads';

export function peerRoutes(server: FastifyInstance, app: Application) {
  server.addHook('onRequest', async (req) => {
    if (!matchesRoom(app.identity.room, req.headers)) throw new HttpError(401, 'ROOM_MISMATCH');
  });
  server.put<{ Params: { id: string } }>(
    '/api/v1/peer/hosts/:id/name',
    { onRequest: (req) => requireDirectPeer(app, req) },
    async (req) => {
      if (req.params.id !== app.identity.id) throw new HttpError(404, 'PEER_NOT_FOUND');
      return app.renameSelf(hostNameInput.parse(req.body).name);
    },
  );
  server.get(PEER_INFO_PATH, async () => app.identity.info);
  server.post(PEER_HELLO_PATH, async (req) => {
    const { from, manual } = helloRequestSchema.parse(req.body);
    return { info: app.handlePeerHello(from, clientAddress(req.raw), manual) };
  });
  server.post(PEER_MESSAGES_PATH, async (req) => {
    app.handlePeerMessage(peerMessageSchema.parse(req.body), clientAddress(req.raw));
    return { ok: true };
  });
  server.post(PEER_TRANSFERS_PATH, async (req) =>
    app.handlePeerOffer(transferOfferSchema.parse(req.body), clientAddress(req.raw)),
  );
  for (const operation of [
    'display',
    'request',
    'accept',
    'reject',
    'offer',
    'ice',
    'stop',
    'state',
    'error',
  ]) {
    server.post(PEER_DESKTOP_PREFIX + operation, async (req) => {
      const sourceId = String(req.headers['x-lanfly-id'] ?? '');
      if (!sourceId) throw new HttpError(401, 'DESKTOP_UNAUTHORIZED');
      const token = req.headers[DESKTOP_TOKEN_HEADER];
      return (
        (await app.desktop.handlePeer(
          operation,
          req.body,
          clientAddress(req.raw),
          sourceId,
          Array.isArray(token) ? token[0] : token,
        )) ?? { ok: true }
      );
    });
  }
  server.register(
    async (browser) => {
      browser.addHook('onRequest', (req) => requireDirectPeer(app, req));
      browser.post('/roster', async (req) => {
        app.network.acceptRoster(req.body, sourceId(req));
        return { from: app.identity.info, browsers: app.network.localRoster() };
      });
      browser.post('/request-file', async (req) => {
        await app.network.requestFile(req.body, sourceId(req));
        return { ok: true };
      });
      browser.post('/cancel-file', async (req) => {
        app.network.cancelFile(req.body, sourceId(req));
        return { ok: true };
      });
      browser.post('/cancel-offer', async (req) => {
        app.network.cancelOffer(req.body, sourceId(req));
        return { ok: true };
      });
      browser.post('/receipt', async (req) => {
        app.network.receiveReceipt(req.body, sourceId(req));
        return { ok: true };
      });
      browser.post('/deliver', async (req) => app.network.receive(req.body, sourceId(req)));
    },
    { prefix: '/api/v1/peer/browser' },
  );
  server.register(async (uploads) => {
    streamUploads(uploads);
    uploads.put<{ Params: { id: string } }>(
      '/api/v1/peer/browser-upload/:id',
      async (req, reply) => {
        await app.network.receiveUpload(
          req.params.id,
          String(req.headers['x-lanfly-transfer-token'] ?? ''),
          req.raw,
          reply.raw,
        );
        reply.hijack();
      },
    );
    uploads.put<{ Params: { id: string } }>(PEER_TRANSFERS_PATH + '/:id', async (req, reply) => {
      await handleIncomingUpload(app, req.raw, reply.raw, req.params.id);
      reply.hijack();
    });
  });
}
async function requireDirectPeer(app: Application, req: FastifyRequest) {
  const peer = app.peers.get(sourceId(req));
  const host = clientAddress(req.raw);
  if (
    !peer ||
    !(
      peer.host === host ||
      (await lookup(peer.host, { all: true }).catch(() => [])).some((a) => a.address === host)
    )
  )
    throw new HttpError(403, 'DIRECT_PEER_REQUIRED');
}

function sourceId(req: FastifyRequest) {
  return String(req.headers['x-lanfly-id'] ?? '');
}

async function handleIncomingUpload(
  app: Application,
  request: IncomingMessage,
  response: ServerResponse,
  transferId: string,
): Promise<void> {
  const transfer = app.transfers.get(transferId);
  if (!transfer || transfer.direction !== 'in') {
    sendError(response, 404, ErrorCodes.TRANSFER_NOT_FOUND);
    return;
  }
  const tokenHeader = request.headers['x-lanfly-transfer-token'];
  const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
  if (!token || !transfer.token || !safeTokenEquals(token, transfer.token)) {
    sendError(response, 403, ErrorCodes.TRANSFER_TOKEN_INVALID);
    return;
  }
  if (transfer.status !== 'receiving' || transfer.uploading) {
    sendError(response, 409, ErrorCodes.TRANSFER_STATE);
    return;
  }
  const declared = Number(request.headers['content-length'] ?? Number.NaN);
  if (Number.isFinite(declared) && declared !== transfer.file.size) {
    sendError(response, 400, ErrorCodes.TRANSFER_STATE);
    return;
  }

  transfer.uploading = true;
  const directory = app.identity.downloadsDir;
  const tempPath = temporaryPath(directory, transfer.id);
  await unlink(tempPath).catch(() => undefined);
  const writeStream = createWriteStream(tempPath, { flags: 'wx' });

  let canceled = false;
  let received = 0;
  app.transfers.setCancel(transferId, () => {
    canceled = true;
    request.destroy();
    writeStream.destroy();
    void unlink(tempPath).catch(() => undefined);
  });

  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      app.transfers.progress(transferId, received);
      callback(null, chunk);
    },
  });

  request.on('aborted', () => {
    canceled = true;
    writeStream.destroy();
  });

  try {
    await pipeline(request, meter, writeStream);
    if (received !== transfer.file.size) {
      throw new Error(`size mismatch: ${received} != ${transfer.file.size}`);
    }
    const finalPath = await finalizeFile(tempPath, directory, transfer.file.name);
    const savedName = path.basename(finalPath);
    app.transfers.complete(transferId, savedName);
    delete transfer.token;
    delete transfer.uploading;
    sendJson(response, 200, { ok: true, name: savedName });
  } catch (error) {
    delete transfer.uploading;
    if (canceled || app.transfers.get(transferId)?.status === 'canceled') {
      app.transfers.cancel(transferId);
    } else {
      app.transfers.fail(transferId, ErrorCodes.DISK_ERROR);
      logger.warn(`接收文件 ${transfer.file.name} 失败：${String(error)}`);
    }
    await unlink(tempPath).catch(() => undefined);
    if (!response.writableEnded && !canceled) {
      sendError(response, 500, ErrorCodes.DISK_ERROR);
    }
  } finally {
    app.transfers.clearCancel(transferId);
  }
}
