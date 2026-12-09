import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SwarmEvent } from '../../domain/events.js';

const source = fileURLToPath(new URL('../../../', import.meta.url));
const preload = fileURLToPath(new URL('./fixtures/history-preload.mjs', import.meta.url));
const loader = createRequire(import.meta.url).resolve('tsx');
interface Session {
  child: ChildProcess;
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  url: string;
  ready: boolean;
  output: string;
}

describe('Histórico da CLI e exclusão entre escritores', () => {
  let scratch: string;
  let sessions: Session[];
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'kca-history-'));
    sessions = [];
  });
  afterEach(async () => {
    for (const session of sessions) await stop(session, 'SIGKILL');
    rmSync(scratch, { recursive: true, force: true });
  });

  async function start(dir: string, command: 'server' | 'run' = 'server', stopAfter?: string): Promise<Session> {
    mkdirSync(dir, { recursive: true });
    const cwd = mkdtempSync(join(scratch, 'cli-'));
    // Isola também o diretório padrão caso a CLI ignore --config.
    writeFileSync(join(cwd, 'swarm.json'), JSON.stringify({ dataDir: join(cwd, 'default') }));
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const address = socket.address();
    if (!address || typeof address === 'string') throw new Error('Porta de teste indisponível');
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    const config = join(cwd, 'target.json');
    writeFileSync(config, JSON.stringify({ dataDir: dir, port: address.port }));
    const args = command === 'server' ? ['server'] : ['run', 'Teste de concorrência'];
    const child = spawn(process.execPath, ['--import', loader, '--import', preload, join(source, 'src/cli/index.ts'), ...args, '--config', config], {
      cwd,
      env: { PATH: process.env.PATH, SWARM_HOST: '127.0.0.1', KCA_TEST_SOURCE: source, KCA_TEST_STOP_EVENT: stopAfter },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const session: Session = {
      child, url: 'http://127.0.0.1:' + address.port, ready: false, output: '',
      exit: once(child, 'close').then(([code, signal]) => ({ code, signal })),
    };
    sessions.push(session);
    child.stdout.on('data', (chunk) => { session.output += chunk; });
    child.stderr.on('data', (chunk) => { session.output += chunk; });
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) { await session.exit; return session; }
      const health = await fetch(session.url + '/health', { signal: AbortSignal.timeout(250) }).catch(() => undefined);
      if (health?.ok) { session.ready = true; return session; }
      await delay(40);
    }
    throw new Error('CLI não iniciou nem encerrou. ' + session.output);
  }

  async function stop(session: Session, signal: NodeJS.Signals = 'SIGTERM') {
    if (session.child.exitCode === null && session.child.signalCode === null) session.child.kill(signal);
    return session.exit;
  }

  async function http(session: Session, path: string, method = 'GET', data?: Record<string, unknown>) {
    const response = await fetch(session.url + path, {
      method, headers: data ? { 'Content-Type': 'application/json' } : undefined,
      body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(3000),
    });
    expect(response.ok).toBe(true);
    return response.json();
  }

  function logPath(dir: string) { return join(dir, '.swarm', 'events', 'current.jsonl'); }
  function log(dir: string): SwarmEvent[] {
    return readFileSync(logPath(dir), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  }

  it('recupera a cauda durável do snapshot após SIGKILL e anexa depois de uma linha truncada', async () => {
    const dir = join(scratch, 'state');
    const first = await start(dir, 'server', 'TASK_CANCELLED');
    expect(first.ready, first.output).toBe(true);
    const original = await http(first, '/api/tasks', 'POST', { message: 'Primeiro pedido' });
    const path = '/api/tasks/' + original.taskId;
    await expect(http(first, path, 'DELETE')).rejects.toThrow();
    expect((await first.exit).signal).toBe('SIGKILL');
    expect(log(dir).at(-1)?.type).toBe('TASK_CANCELLED');
    appendFileSync(logPath(dir), '{"seq":99999,"type":"parcial');

    const second = await start(dir);
    expect(second.ready, second.output).toBe(true);
    expect((await http(second, path)).status).toBe('CANCELLED');
    const next = await http(second, '/api/tasks', 'POST', { message: 'Segundo pedido' });
    expect(next.taskId).not.toBe(original.taskId);
    expect(log(dir).map((e) => e.seq)).toEqual([1, 2, 3]);
    await stop(second);
    const third = await start(dir);
    expect(third.ready, third.output).toBe(true);
    expect((await http(third, path)).status).toBe('CANCELLED');
    expect((await http(third, path + '/chat')).chat).toEqual([expect.objectContaining({ text: 'Primeiro pedido' })]);
  }, 30_000);

  it('interrompe o escritor após falha parcial de append sem projetar a mutação rejeitada', async () => {
    const dir = join(scratch, 'partial-write');
    const failed = await start(dir, 'server', 'partial-write');
    expect(failed.ready, failed.output).toBe(true);
    const task = await http(failed, '/api/tasks', 'POST', { message: 'Manter pedido pendente' });
    const path = '/api/tasks/' + task.taskId;
    const snapshot = join(dir, '.swarm', 'state.snapshot.json');
    const before = readFileSync(snapshot);
    const cancelled = await fetch(failed.url + path, { method: 'DELETE' });
    expect(cancelled.status).toBe(500);
    const exit = await Promise.race([failed.exit, delay(2000).then(() => null)]);
    expect(exit, 'O processo continuou servindo o diretório depois de uma escrita parcial').toEqual({ code: 1, signal: null });
    expect(readFileSync(snapshot)).toEqual(before);
    const recovered = await start(dir);
    expect(recovered.ready, recovered.output).toBe(true);
    expect((await http(recovered, path)).status).toBe('PENDING');
    await http(recovered, '/api/tasks', 'POST', { message: 'Sucessor' });
    expect(log(dir).map((event) => event.seq)).toEqual([1, 2]);
  }, 30_000);

  it('encerra o servidor e transfere o escritor mesmo com clientes SSE conectados', async () => {
    const dir = join(scratch, 'sse');
    const session = await start(dir);
    expect(session.ready, session.output).toBe(true);
    const streams = [];
    try {
      for (const path of ['/api/events', '/api/events/task_1']) {
        const response = await fetch(session.url + path);
        expect(response.status).toBe(200);
        const reader = response.body!.getReader();
        streams.push(reader);
        await reader.read();
      }
      session.child.kill('SIGTERM');
      const exit = await Promise.race([session.exit, delay(2000).then(() => null)]);
      expect(exit, 'O servidor não encerrou enquanto havia streams SSE').toEqual({ code: 0, signal: null });
      const next = await start(dir);
      expect(next.ready, next.output).toBe(true);
    } finally {
      await Promise.all(streams.map((reader) => reader.cancel().catch(() => {})));
    }
  }, 30_000);

  async function legacyRoot(dir: string) {
    const server = await start(dir);
    expect(server.ready, server.output).toBe(true);
    const task = await http(server, '/api/tasks', 'POST', { message: 'Pedido antigo' });
    await stop(server);
    const snapshotPath = join(dir, '.swarm', 'state.snapshot.json');
    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
    delete snapshot.eventCount;
    const { taskChange: _projection, ...created } = JSON.parse(readFileSync(logPath(dir), 'utf8').trim());
    writeFileSync(logPath(dir), JSON.stringify(created) + '\n');
    writeFileSync(snapshotPath, JSON.stringify(snapshot));
    return { task, created, snapshot, snapshotPath };
  }

  it('reconcilia o snapshot antigo já avançado sobre sequências repetidas com identidades distintas', async () => {
    const dir = join(scratch, 'reused');
    const { task, created, snapshot, snapshotPath } = await legacyRoot(dir);
    const path = '/api/tasks/' + task.taskId;
    const common = { seq: 2, ts: created.ts, taskId: task.taskId, processedByTaskIds: [] };
    const cancel = { ...common, eventId: 'evt_2', type: 'TASK_CANCELLED' };
    const message = { ...common, eventId: 'evt_3', type: 'MESSAGE_APPENDED', messages: [
      { role: 'user', type: 'text', text: 'Mensagem posterior', ts: created.ts },
    ] };
    appendFileSync(logPath(dir), [cancel, message].map((event) => JSON.stringify(event) + '\n').join(''));
    snapshot.nextSeq = 3;
    writeFileSync(snapshotPath, JSON.stringify(snapshot));
    const originalLog = readFileSync(logPath(dir), 'utf8');

    for (let i = 0; i < 2; i++) {
      const recovered = await start(dir);
      expect(recovered.ready, recovered.output).toBe(true);
      expect((await http(recovered, path)).status).toBe('CANCELLED');
      expect((await http(recovered, path + '/chat')).chat.map((m: { text: string }) => m.text))
        .toEqual(['Pedido antigo', 'Mensagem posterior']);
      if (i === 0) await http(recovered, '/api/tasks', 'POST', { message: 'Nova tarefa' });
      await stop(recovered);
    }
    expect(readFileSync(logPath(dir), 'utf8').startsWith(originalLog)).toBe(true);
    expect(log(dir).map(({ seq, eventId }) => [seq, eventId])).toEqual([[1, 'evt_1'], [2, 'evt_2'], [2, 'evt_3'], [3, 'evt_4']]);
  }, 30_000);

  it('recusa identidades incompatíveis antes de tocar nos dados ou reparar a linha parcial', async () => {
    const dir = join(scratch, 'conflict');
    const { created, snapshotPath } = await legacyRoot(dir);
    created.payload.task.options.title = 'Trabalho de outro escritor';
    appendFileSync(logPath(dir), JSON.stringify(created) + '\n' + '{"seq":');
    const files = [logPath(dir), snapshotPath];
    const before = files.map((file) => readFileSync(file));
    const blocked = await start(dir);
    expect(blocked.ready, 'O escritor aceitou duas criações incompatíveis com a mesma identidade').toBe(false);
    expect((await blocked.exit).code).toBe(1);
    expect(blocked.output).toMatch(/Histórico ambíguo.*evt_1.*1 e 2/);
    expect(files.map((file) => readFileSync(file))).toEqual(before);
  }, 30_000);

  it('registra cada cancelamento e aprovação após reabrir, uma vez por transição', async () => {
    const dir = join(scratch, 'reopened');
    const server = await start(dir);
    expect(server.ready, server.output).toBe(true);
    const root = await http(server, '/api/tasks', 'POST', { message: 'Cancelar novamente' });
    const path = '/api/tasks/' + root.taskId;
    await http(server, path, 'DELETE');
    await http(server, path, 'DELETE');
    await http(server, path + '/retry', 'POST');
    await http(server, path, 'DELETE');
    await http(server, path, 'DELETE');

    const review = await http(server, '/api/tasks', 'POST', { message: 'Aprovar novamente', execute: true });
    const reviewPath = '/api/tasks/' + review.taskId;
    for (let cycle = 0; cycle < 2; cycle++) {
      if (cycle === 1) await http(server, reviewPath + '/retry', 'POST');
      await expect.poll(async () => (await http(server, reviewPath)).status, { timeout: 5000 }).toBe('REVIEW');
      expect((await http(server, reviewPath + '/approve', 'POST')).status).toBe('COMPLETED');
      expect((await fetch(server.url + reviewPath + '/approve', { method: 'POST' })).status).toBe(409);
    }
    const events = log(dir);
    const count = (taskId: string, type: string) => events.filter((event) => event.taskId === taskId && event.type === type).length;
    expect({ cancelled: count(root.taskId, 'TASK_CANCELLED'), completed: count(review.taskId, 'TASK_COMPLETED') })
      .toEqual({ cancelled: 2, completed: 2 });
  }, 30_000);

  it('recusa o segundo servidor e run, permite diretórios independentes e libera o escritor após SIGKILL', async () => {
    const dir = join(scratch, 'shared');
    const first = await start(dir);
    expect(first.ready, first.output).toBe(true);
    const original = await http(first, '/api/tasks', 'POST', { message: 'Escritor inicial' });
    for (const command of ['server', 'run'] as const) {
      const duplicate = await start(dir, command);
      expect(duplicate.ready, 'Um segundo escritor aceitou o diretório em uso').toBe(false);
      expect((await duplicate.exit).code).toBe(1);
      expect(duplicate.output).toContain('escritor ativo');
    }
    const independent = await start(join(scratch, 'independent'));
    expect(independent.ready, independent.output).toBe(true);
    expect((await http(independent, '/api/tasks')).total).toBe(0);
    expect((await http(first, '/api/tasks')).total).toBe(1);
    await stop(first, 'SIGKILL');
    const successor = await start(dir);
    expect(successor.ready, successor.output).toBe(true);
    const next = await http(successor, '/api/tasks', 'POST', { message: 'Novo escritor' });
    expect(next.taskId).not.toBe(original.taskId);
    expect(log(dir).map((e) => e.seq)).toEqual([1, 2]);
  }, 30_000);
});
