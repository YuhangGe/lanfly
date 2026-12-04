import type { FastifyInstance } from 'fastify';
import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  connectPeerInput,
  forgetPeerInput,
  previewImageType,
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
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { Application } from '../app';

import { ErrorCodes, throwActionError } from '../core/errors';
import { HttpError, isTrustedLocalRequest, sendJson, streamUploads } from '../core/http';
import { logger } from '../logger';
import { openSavedFile } from '../services/downloads';
import { chooseNativeFiles, selectedFile } from '../services/native-files';

async function savedFile(app: Application, id: string) {
  const transfer = app.transfers.get(id);
  if (transfer?.direction !== 'in' || transfer.status !== 'completed' || !transfer.savedName)
    throw new HttpError(404, 'TRANSFER_NOT_FOUND');
  const name = transfer.savedName;
  if (path.basename(name) !== name) throw new HttpError(404, 'SAVED_FILE_NOT_FOUND');
  const file = path.join(app.identity.downloadsDir, name);
  if (!(await lstat(file).catch(() => undefined))?.isFile())
    throw new HttpError(404, 'SAVED_FILE_NOT_FOUND');
  return { file, transfer };
}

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
      let pickerOpen = false;
      api.post('/transfers/pick', async (req) => {
        const { peerId } = forgetPeerInput.parse(req.body);
        if (pickerOpen) throw new HttpError(409, 'FILE_PICKER_BUSY');
        pickerOpen = true;
        let files: string[];
        try {
          files = await chooseNativeFiles();
        } finally {
          pickerOpen = false;
        }
        const failed: string[] = [];
        for (const file of files) {
          try {
            const selected = await selectedFile(file);
            if (app.network.peers().some((p) => p.id === peerId && p.kind === 'browser')) {
              await app.network.sendFile(app.identity.id, peerId, selected.meta, selected);
            } else {
              const stream = await selected.read();
              try {
                const { transferId } = await app.sendFile({ peerId, file: selected.meta });
                await uploadToPeer(app, transferId, stream);
              } finally {
                stream.destroy();
              }
            }
          } catch (error) {
            logger.debug(`发送所选文件失败：${String(error)}`);
            failed.push(path.basename(file));
          }
        }
        return { failed };
      });
      api.post('/transfers', async (req) => app.sendFile(sendFileInput.parse(req.body)));
      api.delete(
        '/transfers/:transferId',
        async (req, reply) =>
          app.cancelTransfer(transferIdInput.parse(req.params)) ?? reply.code(204).send(),
      );
      api.get<{ Params: { id: string } }>('/transfers/:id/image', async (req, reply) => {
        const { file, transfer } = await savedFile(app, req.params.id);
        const type = previewImageType(transfer.file);
        if (!type) throw new HttpError(415, 'UNSUPPORTED_IMAGE');
        const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
          () => {
            throw new HttpError(404, 'SAVED_FILE_NOT_FOUND');
          },
        );
        return reply
          .type(type)
          .header(
            'content-security-policy',
            "sandbox; default-src 'none'; style-src 'unsafe-inline'",
          )
          .header('cross-origin-resource-policy', 'same-origin')
          .send(handle.createReadStream());
      });
      for (const action of ['open', 'reveal'] as const) {
        api.post<{ Params: { id: string } }>(`/transfers/:id/${action}`, async (req, reply) => {
          const { file } = await savedFile(app, req.params.id);
          await openSavedFile(file, action === 'reveal').catch(() => {
            throw new HttpError(500, 'FILE_OPEN_FAILED');
          });
          return reply.code(204).send();
        });
      }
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

  await uploadToPeer(app, transferId, request, request.headers['content-length']);
  sendJson(response, 200, { ok: true });
}

async function uploadToPeer(
  app: Application,
  transferId: string,
  request: Readable,
  contentLength?: string,
) {
  const transfer = app.transfers.get(transferId);
  if (!transfer || transfer.direction !== 'out') {
    throw new HttpError(404, ErrorCodes.TRANSFER_NOT_FOUND);
  }
  if (!transfer.remoteToken) {
    throw new HttpError(409, ErrorCodes.TRANSFER_STATE);
  }
  if (transfer.status !== 'ready') {
    throw new HttpError(409, ErrorCodes.TRANSFER_STATE);
  }

  const declared = Number(contentLength ?? Number.NaN);
  if (Number.isFinite(declared) && declared !== transfer.file.size) {
    app.transfers.fail(transferId, ErrorCodes.TRANSFER_STATE);
    app.messages.setFileStatusByTransfer(transferId, 'failed', ErrorCodes.TRANSFER_STATE);
    throw new HttpError(400, ErrorCodes.TRANSFER_STATE);
  }

  const target = app.peerTarget(transfer.peerId);
  const { request: remoteRequest, done } = app.remote.openUpload(
    target,
    transfer.id,
    transfer.remoteToken,
    transfer.file.size,
  );

  void done.catch(() => {});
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
      if (received > transfer.file.size) return callback(new Error('FILE_SIZE_MISMATCH'));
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
  } catch (error) {
    const state = app.transfers.get(transferId)?.status;
    if (!canceled && state !== 'canceled') {
      const code = ErrorCodes.TRANSFER_UPLOAD_FAILED;
      app.transfers.fail(transferId, code);
      app.messages.setFileStatusByTransfer(transferId, 'failed', code);
      logger.debug(`上传 ${transfer.file.name} 失败：${String(error)}`);
    }
    throw new HttpError(
      canceled ? 409 : 502,
      canceled ? 'TRANSFER_CANCELED' : ErrorCodes.TRANSFER_UPLOAD_FAILED,
    );
  } finally {
    app.transfers.clearCancel(transferId);
  }
}
