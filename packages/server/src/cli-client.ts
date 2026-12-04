import { DEFAULT_PORT } from '@lanfly/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';

import { DataStore } from './data';
import { VERSION } from './version';

export const CLIENT_HELP = `  lanfly devices [--json] [--port <端口>]
  lanfly send <文件> --to <peerId> [--json] [--port <端口>]`;

async function connect(port?: number) {
  const ports = new Set<number>();
  if (port !== undefined) ports.add(port);
  else {
    const state = new DataStore();
    await state.load();
    const saved = state.get('lastPort');
    if (typeof saved === 'number' && Number.isInteger(saved) && saved > 0 && saved <= 65535)
      ports.add(saved);
    ports.add(DEFAULT_PORT);
  }
  for (const candidate of ports) {
    const client = new Client({ name: 'lanfly-cli', version: VERSION });
    const url = new URL(`http://127.0.0.1:${candidate}/mcp`);
    try {
      await client.connect(
        new StreamableHTTPClientTransport(url, { requestInit: { redirect: 'error' } }),
        { timeout: 2000 },
      );
      if (client.getServerVersion()?.name === 'lanfly') return client;
    } catch {
      // The recorded port can be stale after the server exits or restarts.
    }
    await client.close();
  }
  throw new Error(
    `无法连接本机 lanfly（端口 ${[...ports].join('、')}）。请先运行 npx lanfly --no-open 启动服务。已有实例可用 --port 指定启动日志中的端口。`,
  );
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
  if (result.isError) {
    const message = result.content.find((item) => item.type === 'text');
    throw new Error(message?.text ?? `${name} 失败`);
  }
  if (!result.structuredContent) throw new Error(`${name} 返回的数据格式无效`);
  return result.structuredContent;
}

export async function runClientCommand(command: 'send' | 'devices', args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      port: { type: 'string', short: 'p' },
      to: { type: 'string' },
    },
  });
  if (values.help) {
    console.log(CLIENT_HELP);
    return;
  }
  if (
    (command === 'send' && (positionals.length !== 1 || !positionals[0] || !values.to?.trim())) ||
    (command === 'devices' && (positionals.length !== 0 || values.to !== undefined))
  )
    throw new Error(CLIENT_HELP);
  const port = values.port === undefined ? undefined : Number(values.port);
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
    throw new Error(`端口无效：${values.port}`);

  const client = await connect(port);
  try {
    if (command === 'devices') {
      const result = await call(client, 'list_devices');
      if (values.json) console.log(JSON.stringify(result));
      else {
        const room = z
          .object({
            roomId: z.string(),
            devices: z.array(
              z.object({
                peerId: z.string(),
                name: z.string(),
                online: z.boolean(),
              }),
            ),
          })
          .parse(result);
        console.log(`房间 ${room.roomId} · ${room.devices.length} 台设备`);
        for (const peer of room.devices)
          console.log(`${peer.online ? '在线' : '离线'}\t${peer.peerId}\t${peer.name}`);
      }
      return;
    }
    let transfer = await call(client, 'send_file', {
      peerId: values.to,
      path: path.resolve(positionals[0]),
    });
    const transferId = z.string().parse(transfer.transferId);
    while (['offering', 'ready', 'sending', 'receiving'].includes(String(transfer.status)))
      transfer = await call(client, 'get_transfer', { transferId, waitMs: 10000 });
    let message;
    if (transfer.status === 'awaiting_download') message = '已发送邀请，等待下载';
    else if (transfer.status === 'completed') message = '传输完成';
    else {
      message = String(transfer.error ?? transfer.status);
      process.exitCode = 1;
    }
    console.log(values.json ? JSON.stringify(transfer) : `${transferId}\t${message}`);
  } finally {
    await client.close();
  }
}
