import { queryTestDatabase } from '../_helpers/postgres.js';
import { createTestPersistence, removeTestInstallation, testDatabaseUrl } from '../_helpers/orquestrator-fixture.js';
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { Orquestrator } from '../../application/orquestrator.js';
import { PiAgentClient } from '../../application/pi-client.js';
import type { AgentRunner } from '../../application/pi-client.js';
import { TASK_STATUS } from '../../domain/types.js';
import type { EventRecord } from '../../infrastructure/persistence/event-store.js';
import type { Agent } from '../../domain/agent.js';
import type { OrquestratorDeps } from '../../application/orquestrator.js';
import { completedDecision } from '../_helpers/mock-agent.js';

const MODELS = {
  fast: { provider: 'deepseek', modelId: 'deepseek-v4-flash', description: 'x' },
  balanced: { provider: 'deepseek', modelId: 'deepseek-v4-flash', description: 'y' },
  deep: { provider: 'deepseek', modelId: 'deepseek-v4-pro', description: 'z' },
};
const engineer: Agent = { name: 'Engineer', role: 'Executor.', runtimeConfig: { model: 'fast', effort: 'off' }, tools: ['write'] };

// Runner that produces an artifact then completes — so chat + artifacts + metrics all exist.
const runner: AgentRunner = {
  async run(config) {
    const tool = config.customTools?.find((t) => t.name === 'create_artifact');
    if (tool) await tool.execute({ fileName: 'r.md', content: '# done', description: 'd', file_type: 'markdown' });
    return { output: completedDecision('entrega final'), stats: { tokens: { input: 20, output: 10, cache: 0, total: 30 }, cost: 0.003 } };
  },
};

function deps(dir: string): OrquestratorDeps {
  return {
    ...createTestPersistence(dir),
    agents: [engineer],
    piClient: new PiAgentClient(runner, '', ['write'], MODELS, 60),
    models: MODELS,
  };
}

describe('Rehydration + replay-fold (F2.T1/T5)', () => {
  let dir: string;
  afterEach(() => { if (dir) removeTestInstallation(dir); });

  it('reconstructs the same task state from snapshot and from events-only fold', async () => {
    dir = mkdtempSync(join(tmpdir(), 'rehy-'));

    // 1. Run a task to completion in the first instance.
    const orc1 = new Orquestrator(deps(dir), { stopWhenWaiting: true });
    const task = orc1.createRootTask('Build', 'Engineer');
    const taskId = task.taskId;
    await orc1.waitUntilSettled(task);
    expect(task.status).toBe(TASK_STATUS.COMPLETED);
    expect(task.artifacts.length).toBe(1);
    const chatLen = task.chat.length;
    const cost = task.metrics.cost;

    orc1.shutdown();
    // 2. Rehydrate from the snapshot — a fresh instance over the same data dir.
    const orc2 = new Orquestrator(deps(dir), { resetState: true });
    const t2 = orc2.tasks.get(taskId)!;
    expect(t2).toBeDefined();
    expect(t2.status).toBe(TASK_STATUS.COMPLETED);
    expect(t2.artifacts.length).toBe(1);
    expect(t2.chat.length).toBe(chatLen);

    orc2.shutdown();
    const sql = testDatabaseUrl(dir);
    expect(queryTestDatabase(sql, 'DELETE FROM swarm_snapshot RETURNING singleton')).toHaveLength(1);

    const orc3 = new Orquestrator(deps(dir), { resetState: true });
    const t3 = orc3.tasks.get(taskId)!;
    expect(t3).toBeDefined();
    expect(t3.status).toBe(TASK_STATUS.COMPLETED);            // status from events
    expect(t3.artifacts.length).toBe(1);                      // artifacts from ARTIFACT_CREATED
    expect(t3.chat).toEqual(task.chat);
    expect(t3.metrics.tokens).toEqual(task.metrics.tokens); // chat from events
    expect(t3.metrics.cost).toBeCloseTo(cost, 6);             // metrics from HEARTBEAT
    orc3.shutdown();
    expect(t3.runs.length).toBeGreaterThan(0);                // runs reconstructed
  });

  it('recupera campos e conversas uma vez e preserva o mirror da geração atual de um projeto', () => {
    dir = mkdtempSync(join(tmpdir(), 'kca-tail-'));
    const first = new Orquestrator(deps(dir), { stopWhenWaiting: true });
    const root = first.createRootTask('Pedido original', 'inbox');
    first.createProject({ name: 'Antigo', slug: 'app' });
    const sql = testDatabaseUrl(dir);
    const [older] = queryTestDatabase<{ last_seq: string; state: unknown }>(sql,
      'SELECT last_seq, state FROM swarm_snapshot');
    first.deleteProject('app');
    first.createProject({ name: 'Novo', slug: 'app' });
    const mirror = first.workspace.mirrorDir('app');
    mkdirSync(mirror, { recursive: true });
    writeFileSync(join(mirror, 'HEAD'), 'ref: refs/heads/atual');
    first.updateTaskProjects(root.taskId, ['app']);
    first.updateTaskRuntimeConfig(root.taskId, { model: 'deep', effort: 'high' });
    first.appendUserMessage(root.taskId, 'mesma mensagem');
    first.appendUserMessage(root.taskId, 'mesma mensagem');
    const child = first.spawnSubtask(root, 'Engineer', 'Filha', 'instrução da filha');
    first.shutdown();
    queryTestDatabase(sql, 'UPDATE swarm_snapshot SET last_seq = $1, state = $2', [older.last_seq, older.state]);

    for (let restart = 0; restart < 2; restart++) {
      const restored = new Orquestrator(deps(dir), { stopWhenWaiting: true });
      try {
        const task = restored.tasks.get(root.taskId)!;
        expect(task.runtimeConfig).toMatchObject({ model: 'deep', effort: 'high' });
        expect(task.projectIds).toEqual(['app']);
        expect(task.subtaskIds).toEqual([child.taskId]);
        expect(task.chat.map((message) => message.text)).toEqual(['Pedido original', 'mesma mensagem', 'mesma mensagem']);
        expect(restored.tasks.get(child.taskId)?.chat[0].text).toBe('instrução da filha');
        expect(restored.getProject('app')?.name).toBe('Novo');
        expect(readFileSync(join(mirror, 'HEAD'), 'utf8')).toBe('ref: refs/heads/atual');
      } finally {
        restored.shutdown();
      }
    }
  });

  it('preserva o efeito original de uma mensagem quando a identidade é repetida ou tem conteúdo conflitante', () => {
    dir = mkdtempSync(join(tmpdir(), 'kca-identidade-'));
    const first = new Orquestrator(deps(dir));
    const task = first.createRootTask('Pedido', 'inbox');
    first.appendUserMessage(task.taskId, 'primeira');
    first.shutdown();
    const sql = testDatabaseUrl(dir);
    const [{ record }] = queryTestDatabase<{ record: EventRecord }>(sql,
      "SELECT record FROM swarm_events WHERE record->>'type' = 'MESSAGE_APPENDED'");
    function insert(event: EventRecord) {
      return queryTestDatabase(sql, 'INSERT INTO swarm_events (seq, event_id, record) VALUES ($1, $2, $3)',
        [event.seq, event.eventId, event]);
    }
    expect(() => insert(record)).toThrow(expect.objectContaining({ code: '23505' }));
    const conflicting = { ...record, seq: record.seq + 1, messages: [{ ...record.messages![0], text: 'conflito' }] };
    expect(() => insert(conflicting)).toThrow(expect.objectContaining({ code: '23505' }));
    expect(queryTestDatabase(sql, 'SELECT record FROM swarm_events WHERE event_id = $1', [record.eventId])).toEqual([{ record }]);
    queryTestDatabase(sql, 'DELETE FROM swarm_snapshot');
    const recovered = new Orquestrator(deps(dir));
    try {
      expect(recovered.tasks.get(task.taskId)?.chat.map(({ text }) => text)).toEqual(['Pedido', 'primeira']);
    } finally {
      recovered.shutdown();
    }
  });

  it('libera o bloqueio mesmo se a recuperação falhar sem encerrar o processo', () => {
    dir = mkdtempSync(join(tmpdir(), 'kca-boot-'));
    const first = new Orquestrator(deps(dir));
    const task = first.createRootTask('Pedido confirmado', 'inbox');
    first.shutdown();
    const sql = testDatabaseUrl(dir);
    queryTestDatabase(sql, "UPDATE swarm_snapshot SET state = jsonb_set(state, '{tasks}', '[null]')");
    expect(() => new Orquestrator(deps(dir))).toThrow(TypeError);
    queryTestDatabase(sql, 'DELETE FROM swarm_snapshot');
    const restarted = new Orquestrator(deps(dir));
    expect(restarted.tasks.get(task.taskId)?.title).toBe('Pedido confirmado');
    restarted.shutdown();
    expect(() => restarted.createRootTask('Encerrado', 'inbox')).toThrow('encerrado');
  });
});
