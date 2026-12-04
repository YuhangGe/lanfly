import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MAX_BODY = 20 * 1024 * 1024;
const MAX_OUTPUT = 1024 * 1024;
const MAX_TIMEOUT = 10 * 60_000;
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');

interface Job {
  id: string;
  state: 'running' | 'done';
  startedAt: string;
  finishedAt?: string;
  exitCode: number | null;
  signal?: string;
  timedOut: boolean;
  cancelled: boolean;
  stdout: string;
  stderr: string;
  truncated: boolean;
  artifacts: string[];
}

interface JobInput {
  source: string;
  runtime?: 'bun' | 'node' | 'sh';
  args?: string[];
  env?: Record<string, string>;
  timeoutMs?: number;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'Expected an object');
  }
  return value as Record<string, unknown>;
}

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request exceeds 20 MiB');
    chunks.push(bytes);
  }
  try {
    return object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'Invalid JSON');
  }
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

function validPath(relative: string): boolean {
  const parts = relative.split('/');
  return (
    relative.length > 0 &&
    !relative.includes('\\') &&
    !path.isAbsolute(relative) &&
    !parts.some(
      (part) => !part || part.startsWith('.') || ['node_modules', 'target', 'dist'].includes(part),
    ) &&
    parts[0] !== 'data.json' &&
    !relative.endsWith('.node')
  );
}

async function checkedPath(root: string, relative: string): Promise<string> {
  if (!validPath(relative)) throw new HttpError(400, `Invalid source path: ${relative}`);
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    const stat = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (stat?.isSymbolicLink()) throw new HttpError(400, `Symlink path: ${relative}`);
  }
  return current;
}

function jobInput(value: Record<string, unknown>): JobInput {
  if (
    typeof value.source !== 'string' ||
    !value.source.trim() ||
    value.source.length > MAX_OUTPUT
  ) {
    throw new HttpError(400, 'Expected a script of at most 1 MiB');
  }
  const runtime = value.runtime ?? 'bun';
  if (typeof runtime !== 'string' || !['bun', 'node', 'sh'].includes(runtime)) {
    throw new HttpError(400, 'Invalid runtime');
  }
  const timeoutMs = value.timeoutMs ?? 120_000;
  if (!Number.isInteger(timeoutMs) || Number(timeoutMs) < 1 || Number(timeoutMs) > MAX_TIMEOUT) {
    throw new HttpError(400, 'Timeout must be between 1 and 600000 ms');
  }
  const args = value.args ?? [];
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
    throw new HttpError(400, 'Invalid script arguments');
  }
  const env = value.env === undefined ? {} : object(value.env);
  if (
    Object.entries(env).some(
      ([key, val]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof val !== 'string',
    )
  ) {
    throw new HttpError(400, 'Invalid environment');
  }
  return {
    source: value.source,
    runtime: runtime as JobInput['runtime'],
    timeoutMs: Number(timeoutMs),
    args,
    env: env as Record<string, string>,
  };
}

const deriveKey = promisify(scrypt);

async function receiverCredential(file: string, password?: string) {
  if (password !== undefined) {
    if (!password.trim()) throw new Error('Password must not be empty');
    const salt = randomBytes(16);
    const digest = (await deriveKey(password, salt, 32)) as Buffer;
    return { salt, digest };
  }
  const stored = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('首次启动请指定密码：pnpm remote-test serve <密码>');
  });
  const match = /^([0-9a-f]{32}):([0-9a-f]{64})$/.exec(stored);
  if (!match) throw new Error('Invalid stored remote-test password verifier');
  return { salt: Buffer.from(match[1], 'hex'), digest: Buffer.from(match[2], 'hex') };
}

/** Development-only remote execution. Kept outside the application's HTTP server. */
export async function createRemoteTestServer(options: {
  root: string;
  password?: string;
  host?: string;
  port?: number;
  log?: (message: string) => void;
}) {
  const root = path.resolve(options.root);
  const directory = path.join(root, '.tmp/remote-test');
  await mkdir(directory, { recursive: true });
  const passwordFile = path.join(directory, 'password.scrypt');
  const credential = await receiverCredential(passwordFile, options.password);
  let ready = false;
  let pendingChecks = 0;
  const jobs = new Map<string, Job>();
  let active: { job: Job; child?: ChildProcess; stop: () => void } | undefined;
  let syncing = false;
  let closing: Promise<void> | undefined;
  let jobCompletion = Promise.resolve();

  async function run(job: Job, input: JobInput): Promise<void> {
    const folder = path.join(directory, 'jobs', job.id);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let force: ReturnType<typeof setTimeout> | undefined;
    try {
      await mkdir(path.join(folder, 'artifacts'), { recursive: true });
      const file = path.join(
        folder,
        input.runtime === 'sh' ? 'task.sh' : input.runtime === 'node' ? 'task.mjs' : 'task.ts',
      );
      await writeFile(file, input.source);
      const executable =
        input.runtime === 'sh' ? '/bin/sh' : input.runtime === 'node' ? 'node' : process.execPath;
      const child = spawn(executable, [file, ...(input.args ?? [])], {
        cwd: root,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          LANFLY_INPUT_DEBUG: '1',
          ...input.env,
          LANFLY_REMOTE_ROOT: root,
          LANFLY_REMOTE_JOB_ID: job.id,
          LANFLY_REMOTE_ARTIFACTS: path.join(folder, 'artifacts'),
        },
      });
      const kill = (signal: NodeJS.Signals) => {
        if (!child.pid) return;
        try {
          if (process.platform === 'win32') child.kill(signal);
          else process.kill(-child.pid, signal);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      };
      const stop = () => {
        kill('SIGTERM');
        force ??= setTimeout(() => kill('SIGKILL'), 1_000);
      };
      if (active?.job === job) {
        active.child = child;
        active.stop = stop;
      }
      // A cancellation can arrive while the job directory is being prepared.
      if (job.cancelled) stop();
      for (const key of ['stdout', 'stderr'] as const) {
        child[key]!.on('data', (chunk: Buffer) => {
          const combined = Buffer.concat([Buffer.from(job[key]), chunk]);
          if (combined.length > MAX_OUTPUT) job.truncated = true;
          job[key] = combined.subarray(-MAX_OUTPUT).toString('utf8');
        });
      }
      timeout = setTimeout(() => {
        job.timedOut = true;
        stop();
      }, input.timeoutMs);
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => {
          job.exitCode = code;
          if (signal) job.signal = signal;
          resolve();
        });
      });
    } catch (error) {
      job.stderr += `${String(error)}\n`;
      job.exitCode = 1;
    } finally {
      if (timeout) clearTimeout(timeout);
      if (force) clearTimeout(force);
      job.artifacts = (
        await readdir(path.join(folder, 'artifacts'), { withFileTypes: true }).catch(() => [])
      )
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name);
      job.finishedAt = new Date().toISOString();
      job.state = 'done';
      if (active?.job === job) active = undefined;
      options.log?.(
        `[remote-test] done ${job.id} exit=${job.exitCode} timeout=${job.timedOut} cancelled=${job.cancelled}`,
      );
      await writeFile(path.join(folder, 'result.json'), JSON.stringify(job, null, 2)).catch(
        () => undefined,
      );
    }
  }

  const server = http.createServer((request, response) => {
    void (async () => {
      // The CLI uses the numeric address advertised by serve. A browser-controlled DNS name
      // must never become a same-origin endpoint on the controller through DNS rebinding.
      const host = request.headers.host ?? '';
      if (!/^(?:\[[a-fA-F0-9:.]+\]|[0-9.]+)(?::[0-9]+)?$/.test(host))
        throw new HttpError(403, 'Use the receiver IP address');
      if (
        request.headers['x-lanfly-remote-test'] !== '1' ||
        request.headers.origin !== undefined ||
        request.headers['sec-fetch-site'] !== undefined
      )
        throw new HttpError(403, 'Expected a remote-test CLI request');
      if (!ready) throw new HttpError(503, 'Receiver is starting');
      const authorization = request.headers.authorization ?? '';
      const basic = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(authorization);
      const login = basic ? Buffer.from(basic[1], 'base64').toString('utf8') : '';
      if (!login.startsWith('lanfly:') || login.length === 7)
        throw new HttpError(401, 'Password required');
      if (pendingChecks >= 4) throw new HttpError(429, 'Too many concurrent password checks');
      pendingChecks++;
      try {
        const key = (await deriveKey(login.slice(7), credential.salt, 32)) as Buffer;
        if (!timingSafeEqual(key, credential.digest))
          throw new HttpError(401, 'Incorrect password');
      } finally {
        pendingChecks--;
      }
      if (closing) throw new HttpError(503, 'Receiver is stopping');
      const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (request.method === 'GET' && pathname === '/health') {
        return json(response, 200, {
          root,
          platform: process.platform,
          arch: process.arch,
          pid: process.pid,
          busy: !!active || syncing,
        });
      }
      if (request.method === 'POST' && pathname === '/stop') {
        response.setHeader('connection', 'close');
        json(response, 200, { stopping: true });
        void close();
        return;
      }
      if (request.method === 'POST' && pathname === '/jobs') {
        const input = jobInput(await body(request));
        if (closing) throw new HttpError(503, 'Receiver is stopping');
        if (active || syncing) throw new HttpError(409, 'Another job or source upload is running');
        const job: Job = {
          id: randomUUID(),
          state: 'running',
          startedAt: new Date().toISOString(),
          exitCode: null,
          timedOut: false,
          cancelled: false,
          stdout: '',
          stderr: '',
          truncated: false,
          artifacts: [],
        };
        jobs.set(job.id, job);
        // Bound in-memory history; on-disk results remain under .tmp/remote-test.
        if (jobs.size > 25) jobs.delete(jobs.keys().next().value!);
        active = { job, stop: () => undefined };
        options.log?.(
          `[remote-test] start ${job.id} runtime=${input.runtime} timeout=${input.timeoutMs}ms`,
        );
        jobCompletion = run(job, input);
        return json(response, 202, { id: job.id });
      }
      const match = /^\/jobs\/([a-f0-9-]+)(?:\/(cancel|artifacts)(?:\/([^/]+))?)?$/.exec(pathname);
      if (match) {
        const job =
          jobs.get(match[1]) ??
          (await readFile(path.join(directory, 'jobs', match[1], 'result.json'), 'utf8')
            .then((text) => JSON.parse(text) as Job)
            .catch(() => undefined));
        if (!job) throw new HttpError(404, 'Unknown job');
        if (request.method === 'GET' && !match[2]) return json(response, 200, job);
        if (request.method === 'POST' && match[2] === 'cancel') {
          if (active?.job === job) {
            job.cancelled = true;
            active.stop();
          }
          return json(response, 200, { id: job.id, cancelled: job.cancelled });
        }
        if (request.method === 'GET' && match[2] === 'artifacts' && match[3]) {
          const name = decodeURIComponent(match[3]);
          if (job.state !== 'done' || !job.artifacts.includes(name) || name !== path.basename(name))
            throw new HttpError(404, 'Unknown artifact');
          const file = path.join(directory, 'jobs', job.id, 'artifacts', name);
          const stat = await lstat(file);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BODY)
            throw new HttpError(400, 'Expected a regular artifact of at most 20 MiB');
          response.writeHead(200, {
            'content-type': 'application/octet-stream',
            'cache-control': 'no-store',
          });
          response.end(await readFile(file));
          return;
        }
      }
      if (request.method === 'POST' && pathname === '/files') {
        const value = await body(request);
        if (!Array.isArray(value.files) || !value.files.length || value.files.length > 100)
          throw new HttpError(400, 'Expected 1..100 source files');
        if (closing) throw new HttpError(503, 'Receiver is stopping');
        if (active || syncing) throw new HttpError(409, 'Another job or source upload is running');
        syncing = true;
        try {
          const files = await Promise.all(
            value.files.map(async (raw) => {
              const file = object(raw);
              if (
                typeof file.path !== 'string' ||
                typeof file.base64 !== 'string' ||
                typeof file.sha256 !== 'string'
              )
                throw new HttpError(400, 'Invalid source file');
              const destination = await checkedPath(root, file.path);
              const data = Buffer.from(file.base64, 'base64');
              if (hash(data) !== file.sha256) throw new HttpError(400, 'Source checksum mismatch');
              const existing = await lstat(destination).catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return undefined;
                throw error;
              });
              if (existing && !existing.isFile())
                throw new HttpError(400, 'Expected a regular source file');
              return { relative: file.path, destination, data, existing };
            }),
          );
          if (new Set(files.map((file) => file.destination)).size !== files.length)
            throw new HttpError(400, 'Duplicate source paths');
          const backup = randomUUID();
          const backupDirectory = path.join(directory, 'backups', backup);
          for (const file of files) {
            if (!file.existing) continue;
            const previous = path.join(backupDirectory, file.relative);
            await mkdir(path.dirname(previous), { recursive: true });
            await writeFile(previous, await readFile(file.destination));
          }
          await mkdir(backupDirectory, { recursive: true });
          await writeFile(
            path.join(backupDirectory, 'manifest.json'),
            JSON.stringify(
              files.map((file) => ({ path: file.relative, existed: !!file.existing })),
              null,
              2,
            ),
          );
          for (const file of files) {
            await mkdir(path.dirname(file.destination), { recursive: true });
            const temporary = path.join(directory, `upload-${randomUUID()}`);
            await writeFile(temporary, file.data, { mode: file.existing?.mode ?? 0o644 });
            await rename(temporary, file.destination);
          }
          options.log?.(
            `[remote-test] updated ${files.map((file) => file.relative).join(', ')} backup=${backup}`,
          );
          return json(response, 200, {
            backup,
            files: files.map((file) => ({ path: file.relative, sha256: hash(file.data) })),
          });
        } finally {
          syncing = false;
        }
      }
      throw new HttpError(404, 'Unknown endpoint');
    })().catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      json(response, error instanceof HttpError ? error.status : 500, { error: String(error) });
    });
  });
  server.requestTimeout = 30_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 8098, options.host ?? '0.0.0.0', resolve);
  });
  if (options.password !== undefined) {
    const temporary = path.join(directory, `password-${randomUUID()}.tmp`);
    try {
      await writeFile(
        temporary,
        credential.salt.toString('hex') + ':' + credential.digest.toString('hex'),
        { flag: 'wx', mode: 0o600 },
      );
      await rename(temporary, passwordFile);
    } catch (error) {
      await close();
      throw error;
    } finally {
      await rm(temporary, { force: true });
    }
  }
  ready = true;
  function close(): Promise<void> {
    if (closing) return closing;
    if (active) {
      active.job.cancelled = true;
      active.stop();
    }
    const listenerClosed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeIdleConnections?.();
    closing = Promise.all([listenerClosed, jobCompletion]).then(() => undefined);
    return closing;
  }
  return { server, close };
}

async function remote(password: string, endpoint: string, value?: unknown): Promise<Response> {
  const url = process.env.LANFLY_REMOTE_URL;
  if (!url) throw new Error('Set LANFLY_REMOTE_URL from the receiver output');
  const response = await fetch(new URL(endpoint, url), {
    redirect: 'error',
    method: value === undefined ? 'GET' : 'POST',
    headers: {
      'x-lanfly-remote-test': '1',
      authorization: 'Basic ' + Buffer.from('lanfly:' + password).toString('base64'),
      ...(value === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: value === undefined ? undefined : JSON.stringify(value),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Remote ${response.status}: ${await response.text()}`);
  return response;
}

async function download(password: string, job: Job): Promise<void> {
  const folder = path.join(ROOT, '.tmp/remote-test/downloads', job.id);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'result.json'), JSON.stringify(job, null, 2));
  await mkdir(path.join(folder, 'artifacts'), { recursive: true });
  for (const name of job.artifacts) {
    if (!name || name !== path.basename(name)) continue;
    const response = await remote(
      password,
      `/jobs/${job.id}/artifacts/${encodeURIComponent(name)}`,
    );
    await writeFile(
      path.join(folder, 'artifacts', name),
      Buffer.from(await response.arrayBuffer()),
    );
  }
  console.log(`\n结果：${folder}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'serve') {
    if (args.length > 1) throw new Error('Usage: pnpm remote-test serve [PASSWORD]');
    const port = Number(process.env.LANFLY_REMOTE_PORT ?? '8098');
    const receiver = await createRemoteTestServer({
      root: ROOT,
      password: args[0],
      port,
      host: process.env.LANFLY_REMOTE_HOST,
      log: console.log,
    });
    const addresses = Object.values(networkInterfaces())
      .flat()
      .filter((address) => address?.family === 'IPv4' && !address.internal)
      .map((address) => address!.address);
    const bound = receiver.server.address();
    const host = bound && typeof bound !== 'string' ? bound.address : undefined;
    const advertised = host && !['0.0.0.0', '::'].includes(host) ? [host] : addresses;
    const actualPort = bound && typeof bound !== 'string' ? bound.port : port;
    console.log(`调试接收端已启动：${ROOT}\n结束时运行 pnpm remote-test stop <密码> 或按 Ctrl+C。`);
    for (const address of advertised.length ? advertised : ['127.0.0.1']) {
      console.log(
        `LANFLY_REMOTE_URL=http://${address.includes(':') ? `[${address}]` : address}:${actualPort}`,
      );
    }
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      void receiver.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }
  const usage =
    'Usage: pnpm remote-test serve [PASSWORD] | status PASSWORD [JOB] | push PASSWORD FILE... | run PASSWORD SCRIPT [ARGS...] | cancel PASSWORD JOB | get PASSWORD JOB | stop PASSWORD';
  if (!command || command === '--help' || command === '-h') {
    console.log(usage);
    return;
  }
  const password = args.shift();
  if (!password?.trim()) throw new Error('Missing password. ' + usage);
  if (command === 'stop' && !args.length) {
    await remote(password, '/stop', {});
    console.log('接收端正在退出');
    return;
  }
  if (command === 'status') {
    console.log(
      JSON.stringify(
        await (await remote(password, args[0] ? `/jobs/${args[0]}` : '/health')).json(),
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'cancel' && args[0]) {
    console.log(await (await remote(password, `/jobs/${args[0]}/cancel`, {})).text());
    return;
  }
  if (command === 'get' && args[0]) {
    await download(password, (await (await remote(password, `/jobs/${args[0]}`)).json()) as Job);
    return;
  }
  if (command === 'push' && args.length) {
    const files = await Promise.all(
      args.map(async (relative) => {
        const file = await checkedPath(ROOT, relative);
        const data = await readFile(file);
        return { path: relative, base64: data.toString('base64'), sha256: hash(data) };
      }),
    );
    console.log(
      JSON.stringify(await (await remote(password, '/files', { files })).json(), null, 2),
    );
    return;
  }
  if (command === 'run' && args[0]) {
    const [file, ...scriptArgs] = args;
    const extension = path.extname(file);
    const submitted = (await (
      await remote(password, '/jobs', {
        source: await readFile(path.resolve(ROOT, file), 'utf8'),
        runtime: extension === '.sh' ? 'sh' : extension === '.mjs' ? 'node' : 'bun',
        args: scriptArgs,
        timeoutMs: Number(process.env.LANFLY_REMOTE_TIMEOUT_MS ?? '120000'),
      })
    ).json()) as { id: string };
    console.log(`远端任务：${submitted.id}`);
    let previous = { stdout: '', stderr: '' };
    for (;;) {
      const job = (await (await remote(password, `/jobs/${submitted.id}`)).json()) as Job;
      for (const key of ['stdout', 'stderr'] as const) {
        const added = job[key].startsWith(previous[key])
          ? job[key].slice(previous[key].length)
          : job[key];
        process[key].write(added);
      }
      previous = { stdout: job.stdout, stderr: job.stderr };
      if (job.state === 'done') {
        await download(password, job);
        if (job.exitCode !== 0 || job.timedOut || job.cancelled) {
          throw new Error(
            `Job failed: exit=${job.exitCode} signal=${job.signal} timeout=${job.timedOut} cancelled=${job.cancelled}`,
          );
        }
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  throw new Error(usage);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(String(error));
    process.exitCode = 1;
  });
}
