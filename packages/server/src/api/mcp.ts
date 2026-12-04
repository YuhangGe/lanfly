import type { FastifyInstance } from 'fastify';

import { sendMessageInput, transferIdInput } from '@lanfly/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

import type { Application } from '../app';
import type { TransferRecord } from '../services/transfers';

import { logger } from '../logger';
import { sendSelectedFile } from '../services/file-sender';
import { VERSION } from '../version';

function result(data: Record<string, unknown>) {
  return {
    structuredContent: data,
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  };
}

function transferStatus(transfer: TransferRecord) {
  if (transfer.status === 'completed' || transfer.status === 'canceled') return transfer.status;
  if (
    transfer.expired ||
    (transfer.status === 'ready' && transfer.expiresAt && transfer.expiresAt <= Date.now())
  )
    return 'expired';
  if (transfer.deferred && transfer.status === 'ready') return 'awaiting_download';
  return transfer.status;
}

function createMcpServer(app: Application) {
  const server = new McpServer({ name: 'lanfly', version: VERSION });
  server.registerTool(
    'list_devices',
    {
      description:
        'List the local room and its devices. Use a device peerId when sending a file or message.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () =>
      result({
        roomId: app.identity.roomId,
        self: { id: app.identity.id, name: app.identity.name },
        devices: app.network.peers().map((peer) => ({
          peerId: peer.id,
          name: peer.name,
          kind: peer.kind ?? 'native',
          online: peer.online,
        })),
      }),
  );

  server.registerTool(
    'send_message',
    {
      description: 'Send a text message from this host to a device in the room.',
      inputSchema: sendMessageInput,
    },
    async (input) => {
      const message = await app.sendMessage(input);
      return result({ messageId: message.id, status: message.status });
    },
  );

  server.registerTool(
    'send_file',
    {
      description:
        'Send a file from an absolute path on this host. Returns a transferId after the offer is accepted. A browser recipient must start the download.',
      inputSchema: {
        peerId: sendMessageInput.shape.peerId,
        path: z.string().min(1).describe('Absolute file path on the lanfly host'),
      },
    },
    async (input) => {
      if (!path.isAbsolute(input.path))
        throw new Error('Expected an absolute file path on the lanfly host.');
      const { transferId, completion } = await sendSelectedFile(app, input.peerId, input.path);
      // Completion is recorded in the transfer store even after the MCP request ends.
      void completion?.catch((error) => logger.debug(error));
      return result({ transferId, status: transferStatus(app.transfers.get(transferId)!) });
    },
  );

  server.registerTool(
    'get_transfer',
    {
      description:
        'Read transfer progress. Optionally wait up to 30000 ms for completion, failure, cancellation, or expiry.',
      inputSchema: {
        ...transferIdInput.shape,
        waitMs: z.number().int().min(0).max(30000).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ transferId, waitMs = 0 }, { signal }) => {
      const transfer = app.transfers.get(transferId);
      if (!transfer) throw new Error('TRANSFER_NOT_FOUND');
      const deadline = Date.now() + waitMs;
      let status = transferStatus(transfer);
      while (
        Date.now() < deadline &&
        !['completed', 'failed', 'canceled', 'expired'].includes(status)
      ) {
        await delay(Math.min(200, deadline - Date.now()), undefined, { signal });
        status = transferStatus(transfer);
      }
      return result({
        transferId,
        peerId: transfer.peerId,
        file: transfer.file,
        bytes: transfer.bytes,
        status,
        error: transfer.error,
        expiresAt: transfer.expiresAt,
        downloadedAt: transfer.downloadedAt,
      });
    },
  );
  return server;
}

/** Registered inside localRoutes so the loopback, Host and Origin checks also apply to MCP. */
export function mcpRoutes(local: FastifyInstance, app: Application) {
  local.addHook('onRequest', async (req, reply) => {
    if (req.headers.origin !== undefined && req.headers.origin !== `http://${req.headers.host}`) {
      return reply.code(403).send({ error: 'FORBIDDEN' });
    }
  });
  local.all('/mcp', async (req, reply) => {
    if (req.method !== 'POST') return reply.header('Allow', 'POST').code(405).send();
    const server = createMcpServer(app);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    reply.hijack();
    reply.raw.setHeader('cache-control', 'no-store');
    reply.raw.once('close', () => {
      void server.close();
    });
    await transport.handleRequest(req.raw, reply.raw, req.body);
  });
}
