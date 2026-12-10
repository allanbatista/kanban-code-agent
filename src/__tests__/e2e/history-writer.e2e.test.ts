import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SwarmEvent } from '../../domain/events.js';
import type { TaskChatMessage } from '../../domain/task.js';
import { createTestDatabaseUrl, dropTestDatabase, queryTestDatabase } from '../_helpers/postgres.js';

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
  let databaseUrl: string;
  let databases: string[];
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'kca-history-'));
    sessions = [];
    databaseUrl = createTestDatabaseUrl(scratch);
    databases = [databaseUrl];
  });
  afterEach(async () => {
    for (const session of sessions) await stop(session, 'SIGKILL');
    for (const url of databases) dropTestDatabase(url);
    rmSync(scratch, { recursive: true, force: true });
  });

  async function launch(dir: string, args: string[], url: string, options: { stopAfter?: string; codexBin?: string } = {}): Promise<Session> {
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
    writeFileSync(config, JSON.stringify({ dataDir: dir, port: address.port, databaseUrl: url }));
    const imports = options.codexBin ? ['--import', loader] : ['--import', loader, '--import', preload];
    const agentEnv = options.codexBin
      ? { SWARM_CODEX_BIN: options.codexBin, SWARM_ISOLATION: 'inproc', FAKE_CODEX_VARIANT: 'read-attachment' }
      : { KCA_TEST_SOURCE: source, KCA_TEST_STOP_EVENT: options.stopAfter };
    const child = spawn(process.execPath, [...imports, join(source, 'src/cli/index.ts'), ...args, '--config', config], {
      cwd,
      env: { PATH: process.env.PATH, SWARM_HOST: '127.0.0.1', ...agentEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const session: Session = {
      child, url: 'http://127.0.0.1:' + address.port, ready: false, output: '',
      exit: once(child, 'close').then(([code, signal]) => ({ code, signal })),
    };
    sessions.push(session);
    child.stdout.on('data', (chunk) => { session.output += chunk; });
    child.stderr.on('data', (chunk) => { session.output += chunk; });
    return session;
  }

  async function start(dir: string, command: 'server' | 'run' = 'server', stopAfter?: string, url = databaseUrl): Promise<Session> {
    const args = command === 'server' ? ['server'] : ['run', 'Teste de concorrência'];
    const session = await launch(dir, args, url, { stopAfter });
    const { child } = session;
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

  function history(): SwarmEvent[] {
    return queryTestDatabase<{ record: SwarmEvent }>(databaseUrl, 'SELECT record FROM swarm_events ORDER BY seq')
      .map(({ record }) => record);
  }

  function snapshot() {
    return queryTestDatabase(databaseUrl, 'SELECT last_seq, state FROM swarm_snapshot');
  }

  it.each(['atrasado', 'ausente', 'adiantado'])('recupera o cancelamento confirmado após SIGKILL com checkpoint %s', async (checkpoint) => {
    const first = await start(join(scratch, 'antes'), 'server', 'TASK_CANCELLED');
    expect(first.ready, first.output).toBe(true);
    const original = await http(first, '/api/tasks', 'POST', { message: 'Primeiro pedido' });
    const path = '/api/tasks/' + original.taskId;
    await expect(http(first, path, 'DELETE')).rejects.toThrow();
    expect((await first.exit).signal).toBe('SIGKILL');
    expect(history().at(-1)?.type).toBe('TASK_CANCELLED');
    expect(snapshot()).toMatchObject([{ last_seq: '1' }]);
    if (checkpoint === 'ausente') queryTestDatabase(databaseUrl, 'DELETE FROM swarm_snapshot');
    if (checkpoint === 'adiantado') {
      queryTestDatabase(databaseUrl, "UPDATE swarm_snapshot SET last_seq=20, state=jsonb_set(state,'{nextSeq}','21')");
    }
    const second = await start(join(scratch, 'depois'));
    expect(second.ready, second.output).toBe(true);
    expect((await http(second, path)).status).toBe('CANCELLED');
    expect((await http(second, path + '/chat')).chat).toEqual([expect.objectContaining({ text: 'Primeiro pedido' })]);
    const next = await http(second, '/api/tasks', 'POST', { message: 'Segundo pedido' });
    expect(next.taskId).not.toBe(original.taskId);
    expect(history().map((event) => [event.seq, event.eventId])).toEqual([[1, 'evt_1'], [2, 'evt_2'], [3, 'evt_3']]);
    await stop(second);
    const third = await start(join(scratch, 'novo-checkpoint'));
    expect(third.ready, third.output).toBe(true);
    expect((await http(third, path)).status).toBe('CANCELLED');
  }, 30_000);

  it('recusa o cancelamento no PostgreSQL, comunica a causa e preserva a projeção confirmada', async () => {
    const first = await start(join(scratch, 'antes'));
    expect(first.ready, first.output).toBe(true);
    const task = await http(first, '/api/tasks', 'POST', { message: 'Manter pedido pendente' });
    const path = '/api/tasks/' + task.taskId;
    const before = snapshot();
    queryTestDatabase(databaseUrl, "ALTER TABLE swarm_events ADD CONSTRAINT test_recusa CHECK (record->>'type' <> 'TASK_CANCELLED')");
    const cancelled = await fetch(first.url + path, { method: 'DELETE' });
    expect(cancelled.status).toBe(500);
    expect(await cancelled.text()).toContain('23514');
    await expect(first.exit).resolves.toEqual({ code: 1, signal: null });
    expect(snapshot()).toEqual(before);
    expect(history().map((event) => event.type)).toEqual(['TASK_CREATED']);
    queryTestDatabase(databaseUrl, 'ALTER TABLE swarm_events DROP CONSTRAINT test_recusa');
    const recovered = await start(join(scratch, 'sucessor'));
    expect(recovered.ready, recovered.output).toBe(true);
    expect((await http(recovered, path)).status).toBe('PENDING');
    await http(recovered, '/api/tasks', 'POST', { message: 'Sucessor' });
    expect(history().map((event) => event.seq)).toEqual([1, 2]);
  }, 30_000);

  it('fecha a porta quando a sessão PostgreSQL do escritor ocioso termina', async () => {
    const writer = await start(join(scratch, 'ocioso'));
    expect(writer.ready, writer.output).toBe(true);
    const [owner] = queryTestDatabase<{ pid: number }>(databaseUrl, `
      SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted
        AND classid=1262698839 AND objid=current_schema()::regnamespace::oid
        AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`);
    expect(owner).toBeDefined();
    queryTestDatabase(databaseUrl, 'SELECT pg_terminate_backend($1)', [owner.pid]);
    await expect(writer.exit).resolves.toEqual({ code: 1, signal: null });
    await expect(fetch(writer.url + '/health')).rejects.toThrow();
    const successor = await start(join(scratch, 'substituto'));
    expect(successor.ready, successor.output).toBe(true);
    expect((await http(successor, '/api/tasks', 'POST', { message: 'Primeira tarefa' })).taskId).toBe('task_1');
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

  it('preserva o evento original diante de retransmissões e colisões de identidade', async () => {
    const first = await start(join(scratch, 'escritor'));
    expect(first.ready, first.output).toBe(true);
    const task = await http(first, '/api/tasks', 'POST', { message: 'Pedido inicial' });
    const path = '/api/tasks/' + task.taskId;
    await http(first, path + '/messages', 'POST', { message: 'Mensagem posterior' });
    await stop(first);
    const events = history();
    const original = events.find((event) => event.type === 'MESSAGE_APPENDED')!;
    expect(original).toBeDefined();
    const alternate = { ...original, messages: [{ text: 'Conteúdo divergente' }] };
    const insert = 'INSERT INTO swarm_events(seq,event_id,record) VALUES ($1,$2,$3)';
    const attempts = [original, original, alternate, { ...alternate, seq: original.seq + 20 }];
    for (const event of attempts) {
      expect(() => queryTestDatabase(databaseUrl, insert, [event.seq, event.eventId, event]))
        .toThrow(expect.objectContaining({ code: '23505' }));
    }
    expect(history()).toEqual(events);
    queryTestDatabase(databaseUrl, 'DELETE FROM swarm_snapshot');
    const recovered = await start(join(scratch, 'novo'));
    expect(recovered.ready, recovered.output).toBe(true);
    expect((await http(recovered, path + '/chat')).chat.map((message: { text: string }) => message.text))
      .toEqual(['Pedido inicial', 'Mensagem posterior']);
  }, 30_000);

  it('começa vazio e preserva os arquivos legados mesmo com task e slug reutilizados', async () => {
    const dir = join(scratch, 'legado');
    const oldWorkspace = join(dir, '.swarm/tasks/task_1/workspace');
    const oldMirror = join(dir, '.swarm/projects/oficina/repo.git');
    const oldEvents = join(dir, '.swarm/events');
    for (const folder of [oldWorkspace, oldMirror, oldEvents]) mkdirSync(folder, { recursive: true });
    const files = [
      [join(oldWorkspace, 'anterior.txt'), 'insumo legado'],
      [join(oldMirror, 'anterior.txt'), 'mirror legado'],
      [join(oldEvents, 'current.jsonl'), '{"seq":1,"eventId":"evt_1"}\n{"seq":'],
      [join(dir, '.swarm/settings.json'), '{"appearance":{"theme":"dark"}}'],
      [join(dir, '.swarm/state.snapshot.json'), '{"nextSeq":2,"tasks":[]}'],
    ];
    for (const [file, contents] of files) writeFileSync(file, contents);
    const writer = await start(dir);
    expect(writer.ready, writer.output).toBe(true);
    expect((await http(writer, '/api/tasks')).total).toBe(0);
    expect((await http(writer, '/api/settings')).appearance.theme).toBe('system');
    expect(history()).toEqual([]);
    expect((await http(writer, '/api/projects', 'POST', { name: 'Oficina', slug: 'oficina' })).slug).toBe('oficina');
    const task = await http(writer, '/api/tasks', 'POST', { message: 'Trabalho novo', execute: true, projectIds: ['oficina'] });
    expect(task.taskId).toBe('task_1');
    const path = '/api/tasks/' + task.taskId;
    await expect.poll(async () => (await http(writer, path)).status, { timeout: 5000 }).toBe('REVIEW');
    await http(writer, path + '/approve', 'POST');
    await http(writer, '/api/tasks/archive', 'POST', { status: 'COMPLETED' });
    await stop(writer);
    const successor = await start(dir);
    expect(successor.ready, successor.output).toBe(true);
    expect((await http(successor, '/api/tasks')).total).toBe(0);
    expect(history().at(-1)?.type).toBe('TASK_ARCHIVED');
    for (const [file, expected] of files) expect(readFileSync(file, 'utf8')).toBe(expected);
  }, 30_000);

  it('lê o anexo de run --attach no cwd do agente e aprova a mesma tarefa no servidor sucessor', async () => {
    const setup = await start(join(scratch, 'settings'));
    await http(setup, '/api/settings', 'PATCH', { agent: 'codex' });
    await stop(setup);
    const input = join(scratch, 'pedido.txt');
    writeFileSync(input, 'pedido417');
    const codexBin = join(scratch, 'codex');
    const fixture = new URL('./fixtures/fake-codex-app-server.mjs', import.meta.url);
    writeFileSync(codexBin, readFileSync(fixture), { mode: 0o700 });
    const cli = await launch(join(scratch, 'run'), ['run', 'Ler o anexo', '--attach', input], databaseUrl, { codexBin });
    await expect.poll(() => history().map((e) => e.type), { timeout: 10_000 }).toContain('TASK_REVIEW');
    const reviews = history().filter((e) => e.type === 'TASK_REVIEW');
    expect(reviews).toHaveLength(1);
    const [review] = reviews;
    const result = JSON.parse(review.messages![0].text!);
    expect(result.bytes).toBe('pedido417');
    await stop(cli);

    const successor = await start(join(scratch, 'sucessor'));
    const path = '/api/tasks/' + review.taskId;
    const task = await http(successor, path);
    expect(task).toMatchObject({ taskId: review.taskId, status: 'REVIEW', metadata: { runs: [{ runId: review.runId }] } });
    const chat: TaskChatMessage[] = task.metadata.taskChat;
    expect(chat).toContainEqual(expect.objectContaining({ role: 'assistant', text: review.messages![0].text }));
    const attachments = chat.flatMap((message) => message.attachments ?? []);
    expect(attachments).toHaveLength(1);
    const [attachment] = attachments;
    expect(attachment).toMatchObject({ id: expect.any(String), originalName: 'pedido.txt', path: result.ref, sizeBytes: 9 });
    expect(result.ref).toBe(`.kanban/${task.taskId}/attachments/${attachment.id}_pedido.txt`);
    expect(queryTestDatabase(databaseUrl, `SELECT metadata->>'id' AS id, path, encode(content, 'hex') AS bytes
      FROM swarm_files WHERE kind = 'attachment' AND task_id = $1`, [task.taskId]))
      .toEqual([{ id: attachment.id, path: attachment.path, bytes: Buffer.from('pedido417').toString('hex') }]);
    expect((await http(successor, path + '/approve', 'POST')).status).toBe('COMPLETED');
    expect(history().filter((e) => e.type === 'TASK_COMPLETED' && e.taskId === task.taskId)).toHaveLength(1);
  }, 30_000);

  it('mantém a tarefa sem vínculo após excluir seu projeto e reiniciar o servidor', async () => {
    const writer = await start(join(scratch, 'projetos'));
    const project = await http(writer, '/api/projects', 'POST', { name: 'Oficina', slug: 'oficina' });
    const projectPath = '/api/projects/' + project.slug;
    const task = await http(writer, '/api/tasks', 'POST', { message: 'Pedido da oficina', projectIds: [project.slug] });
    const taskPath = '/api/tasks/' + task.taskId;
    expect((await http(writer, taskPath)).projectIds).toEqual([project.slug]);
    const cursor = history().at(-1)!.seq;
    expect((await fetch(writer.url + projectPath, { method: 'DELETE' })).status).toBe(204);
    await stop(writer);

    const successor = await start(join(scratch, 'sucessor'));
    expect((await fetch(successor.url + projectPath)).status).toBe(404);
    expect(await http(successor, taskPath)).toMatchObject({ taskId: task.taskId, projectIds: [] });
    const transactions = queryTestDatabase(databaseUrl, `SELECT jsonb_agg(record ORDER BY seq) AS events
      FROM swarm_events WHERE seq > $1 GROUP BY xmin::text`, [cursor]);
    expect(transactions).toMatchObject([{ events: [
      { type: 'TASK_PROJECT_LINKED', taskId: task.taskId, payload: { projectIds: [] } },
      { type: 'PROJECT_DELETED', payload: { slug: project.slug } },
    ] }]);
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
    const events = history();
    const count = (taskId: string, type: string) => events.filter((event) => event.taskId === taskId && event.type === type).length;
    expect({ cancelled: count(root.taskId, 'TASK_CANCELLED'), completed: count(review.taskId, 'TASK_COMPLETED') })
      .toEqual({ cancelled: 2, completed: 2 });
  }, 30_000);

  it('recusa o segundo servidor e run em diretórios distintos no mesmo PostgreSQL e transfere o escritor após SIGKILL', async () => {
    const dir = join(scratch, 'shared');
    const first = await start(dir);
    expect(first.ready, first.output).toBe(true);
    const original = await http(first, '/api/tasks', 'POST', { message: 'Escritor inicial' });
    for (const command of ['server', 'run'] as const) {
      const duplicate = await start(join(scratch, `concorrente-${command}`), command);
      expect(duplicate.ready, 'Um segundo escritor aceitou o mesmo PostgreSQL a partir de outro diretório').toBe(false);
      expect((await duplicate.exit).code).toBe(1);
      expect(duplicate.output).toContain('escritor ativo');
    }
    expect(history().map((event) => event.seq)).toEqual([1]);
    const independentUrl = createTestDatabaseUrl();
    databases.push(independentUrl);
    const independent = await start(dir, 'server', undefined, independentUrl);
    expect(independent.ready, independent.output).toBe(true);
    expect((await http(independent, '/api/tasks')).total).toBe(0);
    expect((await http(first, '/api/tasks')).total).toBe(1);
    await stop(first, 'SIGKILL');
    const successor = await start(join(scratch, 'retomada'));
    expect(successor.ready, successor.output).toBe(true);
    const next = await http(successor, '/api/tasks', 'POST', { message: 'Novo escritor' });
    expect(next.taskId).not.toBe(original.taskId);
    expect(history().map((e) => e.seq)).toEqual([1, 2]);
  }, 30_000);
});
