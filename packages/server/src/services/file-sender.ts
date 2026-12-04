import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { Application } from '../app';

import { ErrorCodes } from '../core/errors';
import { HttpError } from '../core/http';
import { logger } from '../logger';
import { selectedFile } from './native-files';

export async function sendSelectedFile(app: Application, peerId: string, file: string) {
  const selected = await selectedFile(file);
  if (app.network.peers().some((peer) => peer.id === peerId && peer.kind === 'browser')) {
    const { transferId } = await app.network.sendFile(
      app.identity.id,
      peerId,
      selected.meta,
      selected,
    );
    return { transferId };
  }

  const stream = await selected.read();
  try {
    const { transferId } = await app.sendFile({ peerId, file: selected.meta });
    const completion = uploadToPeer(app, transferId, stream).finally(() => stream.destroy());
    return { transferId, completion };
  } catch (error) {
    stream.destroy();
    throw error;
  }
}

export async function uploadToPeer(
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
