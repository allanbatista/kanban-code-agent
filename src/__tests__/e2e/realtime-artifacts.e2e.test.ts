import { createTestPersistence, removeTestInstallation, testDatabaseUrl, waitForStatus } from '../_helpers/orquestrator-fixture.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { on } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AttachmentRef, TaskChatMessage, TaskMetadata } from '../../domain/task.js';
import { queryTestDatabase } from '../_helpers/postgres.js';

import { Orquestrator } from '../../application/orquestrator.js';
import { PiAgentClient } from '../../application/pi-client.js';
import type { AgentRunner } from '../../application/pi-client.js';
import { TASK_STATUS } from '../../domain/types.js';
import type { Agent } from '../../domain/agent.js';
import { completedDecision } from '../_helpers/mock-agent.js';
import { buildAndListen } from '../_helpers/e2e-server.js';

const TEST_MODELS = {
  fast: { provider: 'deepseek', modelId: 'deepseek-v4-flash', description: 'x' },
  balanced: { provider: 'deepseek', modelId: 'deepseek-v4-flash', description: 'y' },
  deep: { provider: 'deepseek', modelId: 'deepseek-v4-pro', description: 'z' },
};
const engineer: Agent = { name: 'Engineer', role: 'Executor.', runtimeConfig: { model: 'fast', effort: 'off' }, tools: ['write'] };

// Runner that creates an artifact (calling the real create_artifact tool) then completes.
const artifactRunner: AgentRunner = {
  async run(config) {
    const tool = config.customTools?.find((t) => t.name === 'create_artifact');
    if (tool) await tool.execute({ fileName: 'out.md', content: '# Hello\nworld', description: 'doc', file_type: 'markdown' });
    return { output: completedDecision('feito'), stats: { tokens: { input: 5, output: 5, total: 10 }, cost: 0.001 } };
  },
};

async function wsReplay(url: string, sinceSeq: number, taskId?: string): Promise<number[]> {
  const ws = new WebSocket(url);
  const seqs: number[] = [];
  let subscribed = false;
  try {
    return await new Promise<number[]>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Sem estado final no replay WS')), 4000);
      ws.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('Conexão WS encerrada')); });
      ws.addEventListener('message', ({ data }) => {
        const frame = JSON.parse(String(data));
        if (frame.type === 'event') seqs.push(frame.event.seq);
        if (frame.type !== 'state') return;
        if (!subscribed) {
          subscribed = true;
          ws.send(JSON.stringify({ type: 'subscribe', sinceSeq, taskId }));
        } else {
          clearTimeout(timeout);
          resolve(seqs);
        }
      });
    });
  } finally {
    ws.close();
  }
}

async function sseReplay(baseUrl: string, cursor: number, taskId?: string): Promise<number[]> {
  const url = baseUrl + '/api/events' + (taskId ? '/' + taskId : '');
  const response = await fetch(url, { headers: { 'Last-Event-ID': String(cursor) }, signal: AbortSignal.timeout(4000) });
  expect(response.status).toBe(200);
  const stream = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let frames = '';
  try {
    while (!frames.includes('event: state\n')) {
      const next = await stream.read();
      if (next.done) throw new Error('Sem estado final no replay SSE');
      frames += next.value;
    }
    return Array.from(frames.matchAll(/^id: (\d+)$/gm), ([, id]) => Number(id));
  } finally {
    await stream.cancel();
  }
}

async function archiveFrame(url: string, action: (socket: WebSocket) => void | Promise<void>) {
  const socket = new WebSocket(url);
  const messages = on(socket, 'message', { signal: AbortSignal.timeout(4000) });
  try {
    const initial = await messages.next();
    expect(JSON.parse(String(initial.value[0].data)).type).toBe('state');
    await action(socket);
    for await (const [message] of messages) {
      const frame = JSON.parse(String(message.data));
      if (frame.event?.type === 'TASK_ARCHIVED') return frame;
    }
    throw new Error('O WebSocket encerrou antes do arquivamento');
  } finally {
    await messages.return?.();
    socket.close();
  }
}

describe('E2E: realtime catch-up + artifacts + attachments', () => {
  let dir: string;
  let orquestrator: Orquestrator;
  let baseUrl: string;
  let wsUrl: string;
  let close: () => Promise<void>;

  async function start(runner: AgentRunner = artifactRunner) {
    orquestrator = new Orquestrator({
      ...createTestPersistence(dir),
      agents: [engineer, { ...engineer, name: 'Manager' }],
      piClient: new PiAgentClient(runner, '', ['write'], TEST_MODELS, 60),
      models: TEST_MODELS,
    });
    ({ baseUrl, wsUrl, close } = await buildAndListen(orquestrator));
  }

  async function restart(runner?: AgentRunner) {
    await close();
    orquestrator.shutdown();
    rmSync(orquestrator.workspace.directory, { recursive: true, force: true });
    await start(runner);
  }

  async function json(path: string, method = 'GET', body?: object, status = 200) {
    const response = await fetch(baseUrl + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    expect(response.status).toBe(status);
    return response.json();
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-rt-'));
    await start();
  });

  afterEach(async () => {
    await close();
    orquestrator.shutdown();
    removeTestInstallation(dir);
  });

  it('serves an agent artifact over HTTP with the right content-type, and blocks traversal', async () => {
    const task = orquestrator.createRootTask('Build artifact', 'Engineer');
    await orquestrator.waitUntilSettled(task);
    expect(task.status).toBe(TASK_STATUS.COMPLETED);

    const listRes = await fetch(`${baseUrl}/api/tasks/${task.taskId}/artifacts`);
    expect(listRes.status).toBe(200);
    const list = await listRes.json() as { artifacts: Array<{ path: string }> };
    expect(list.artifacts.length).toBe(1);

    const getRes = await fetch(`${baseUrl}/api/tasks/${task.taskId}/artifacts/out.md`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('content-type')).toContain('text/markdown');
    expect(await getRes.text()).toContain('# Hello');

    const missing = await fetch(`${baseUrl}/api/tasks/${task.taskId}/artifacts/nope.md`);
    expect(missing.status).toBe(404);

    // Path traversal is rejected at the boundary (400 from the param regex).
    const traversal = await fetch(`${baseUrl}/api/tasks/${task.taskId}/artifacts/..%2f..%2fsecret`);
    expect([400, 403, 404]).toContain(traversal.status);
  });

  it('entrega os bytes dos anexos e artefatos de cada tarefa ao agente em um novo workspace', async () => {
    const reader: AgentRunner = {
      async run(config) {
        const reference = config.prompt.match(/ attachments=(\S+)/)?.[1];
        if (!reference) throw new Error('O prompt omitiu a referência ao anexo');
        const attachment = readFileSync(join(config.cwd, reference)).toString('hex');
        const artifact = config.prompt.match(/ artifacts=(\S+)/)?.[1];
        let text = attachment;
        if (artifact) {
          text += '/' + readFileSync(join(config.cwd, artifact)).toString('hex');
        } else {
          const create = config.customTools!.find((tool) => tool.name === 'create_artifact')!;
          await create.execute({ fileName: 'saida.md', content: attachment, description: 'Amostra lida', file_type: 'markdown' });
        }
        return { output: completedDecision(text), stats: {} };
      },
    };
    const ids: string[] = [];
    const markers = ['00ff420a', '00417f0a'];
    for (const hex of markers) {
      const task = await json('/api/tasks', 'POST', { title: hex, message: 'Ler a amostra' }, 201);
      ids.push(task.taskId);
      const path = '/api/tasks/' + task.taskId;
      const { attachment } = await json(path + '/attachments', 'POST', {
        fileName: 'amostra.bin', contentBase64: Buffer.from(hex, 'hex').toString('base64'), message: 'Analisar os bytes',
      }, 201) as { attachment: AttachmentRef };
      expect(attachment).toMatchObject({ originalName: 'amostra.bin', sizeBytes: 4 });
      const { metadata } = await json(path) as { metadata: TaskMetadata };
      expect(metadata).toMatchObject({
        chatFile: path + '/chat', artifactsFile: path + '/artifacts',
        attachmentsDir: '.kanban/' + task.taskId + '/attachments', artifactsDir: '.kanban/' + task.taskId + '/artifacts',
      });
      expect(attachment.path).toContain(metadata.attachmentsDir + '/');
      const { chat } = await json(metadata.chatFile) as { chat: TaskChatMessage[] };
      expect(chat.at(-1)?.attachments).toEqual([attachment]);
    }
    await restart(reader);
    for (const [index, id] of ids.entries()) {
      const path = '/api/tasks/' + id;
      await json(path, 'PATCH', { assignedTo: 'manager' });
      await waitForStatus(orquestrator, orquestrator.tasks.get(id)!, 'REVIEW');
      const artifact = await fetch(baseUrl + path + '/artifacts/saida.md');
      expect(artifact.status).toBe(200);
      expect(await artifact.text()).toBe(markers[index]);
    }
    const path = '/api/tasks/' + ids[0];
    await json(path + '/artifacts/saida.md', 'PUT', { content: 'rev2\n' });
    const control = await json('/api/tasks', 'POST', { title: 'Controle', message: 'Sem artefato' }, 201);
    await restart(reader);
    const artifact = await fetch(baseUrl + path + '/artifacts/saida.md');
    expect(artifact.headers.get('content-type')).toContain('text/markdown');
    expect(await artifact.text()).toBe('rev2\n');
    expect((await json(path + '/artifacts')).artifacts).toEqual([expect.objectContaining({ sizeBytes: 5 })]);
    expect((await fetch(baseUrl + '/api/tasks/' + control.taskId + '/artifacts/saida.md')).status).toBe(404);
    const sql = testDatabaseUrl(dir);
    expect(queryTestDatabase(sql, `SELECT task_id, kind, encode(content, 'hex') AS bytes
      FROM swarm_files ORDER BY task_id, kind`)).toEqual([
      { task_id: ids[0], kind: 'artifact', bytes: '726576320a' },
      { task_id: ids[0], kind: 'attachment', bytes: markers[0] },
      { task_id: ids[1], kind: 'artifact', bytes: Buffer.from(markers[1]).toString('hex') },
      { task_id: ids[1], kind: 'attachment', bytes: markers[1] },
    ]);
    await json(path + '/retry', 'POST');
    await waitForStatus(orquestrator, orquestrator.tasks.get(ids[0])!, 'REVIEW');
    expect((await json(path + '/chat')).chat).toContainEqual(expect.objectContaining({ text: '00ff420a/726576320a' }));
  });

  it('retoma as sequências globais e por família nos dois protocolos e conserva a família arquivada no banco', async () => {
    const root = orquestrator.createRootTask('Raiz', 'inbox');
    const child = orquestrator.spawnSubtask(root, 'Engineer', 'Filha', 'Trabalho');
    orquestrator.cancelTask(child.taskId);
    const other = orquestrator.createRootTask('Independente', 'inbox');
    orquestrator.createArtifact(child, 'filha.txt', 'f7\n', 'Entrega da filha', 'text');
    expect((await json('/api/tasks/' + root.taskId)).subtaskIds).toEqual([child.taskId]);
    expect((await json('/api/report/graph')).edges).toContainEqual(expect.objectContaining({ source: root.taskId, target: child.taskId }));

    const cursor = orquestrator.latestSeq;
    expect(await wsReplay(wsUrl, cursor)).toEqual([]);
    expect(await sseReplay(baseUrl, cursor)).toEqual([]);
    for (const [id, name, hex] of [[root.taskId, 'raiz.bin', '00a6'], [other.taskId, 'outra.bin', '42'], [child.taskId, 'filha.bin', '46']]) {
      await json('/api/tasks/' + id + '/attachments', 'POST', {
        fileName: name, contentBase64: Buffer.from(hex, 'hex').toString('base64'),
      }, 201);
    }
    await restart();
    for (const [id, offsets] of [[undefined, [1, 2, 3]], [root.taskId, [1, 3]], [other.taskId, [2]]] as const) {
      const expected = offsets.map((offset) => cursor + offset);
      expect(await wsReplay(wsUrl, cursor, id)).toEqual(expected);
      expect(await sseReplay(baseUrl, cursor, id)).toEqual(expected);
    }
    await json('/api/tasks/' + root.taskId, 'DELETE');
    const beforeArchive = orquestrator.latestSeq;
    const live = await archiveFrame(wsUrl, async () => {
      expect((await json('/api/tasks/archive', 'POST', { status: 'CANCELLED' })).archived).toEqual([root.taskId]);
    });
    expect(live.event).toMatchObject({
      seq: beforeArchive + 1, taskId: root.taskId, payload: { archivedTaskIds: [root.taskId, child.taskId] },
    });
    expect(live).not.toHaveProperty('task');
    await restart();
    const replay = await archiveFrame(wsUrl, (socket) => {
      socket.send(JSON.stringify({ type: 'subscribe', sinceSeq: beforeArchive, taskId: root.taskId }));
    });
    expect(replay).toEqual(live);
    expect((await json('/api/tasks')).tasks.map(({ taskId }: { taskId: string }) => taskId)).toEqual([other.taskId]);
    for (const id of [root.taskId, child.taskId]) await json('/api/tasks/' + id, 'GET', undefined, 404);
    expect((await json('/api/report/summary')).totalTasks).toBe(1);
    const sql = testDatabaseUrl(dir);
    expect(queryTestDatabase(sql, `SELECT record->'payload'->'archivedTaskIds' AS ids FROM swarm_events
      WHERE record->>'type' = 'TASK_ARCHIVED'`)).toEqual([{ ids: [root.taskId, child.taskId] }]);
    expect(queryTestDatabase(sql, `SELECT task_id, original_name, encode(content,'hex') AS bytes FROM swarm_files`))
      .toEqual(expect.arrayContaining([
        { task_id: root.taskId, original_name: 'raiz.bin', bytes: '00a6' },
        { task_id: child.taskId, original_name: 'filha.txt', bytes: '66370a' },
      ]));
  });
});
