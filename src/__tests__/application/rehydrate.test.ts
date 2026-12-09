import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, unlinkSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { Orquestrator } from '../../application/orquestrator.js';
import { PiAgentClient } from '../../application/pi-client.js';
import type { AgentRunner } from '../../application/pi-client.js';
import { EventStore } from '../../infrastructure/persistence/event-store.js';
import { SnapshotStore } from '../../infrastructure/persistence/snapshot-store.js';
import { TaskFileStore } from '../../infrastructure/persistence/task-file-store.js';
import { PathSandbox } from '../../infrastructure/filesystem/sandbox.js';
import { TASK_STATUS } from '../../domain/types.js';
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
  const sandbox = new PathSandbox(dir);
  return {
    eventStore: new EventStore(sandbox),
    snapshotStore: new SnapshotStore(sandbox),
    taskFileStore: new TaskFileStore(sandbox),
    sandbox,
    agents: [engineer],
    piClient: new PiAgentClient(runner, '', ['write'], MODELS, 60),
    models: MODELS,
  };
}

describe('Rehydration + replay-fold (F2.T1/T5)', () => {
  let dir: string;
  afterEach(() => { if (dir) try { rmSync(dir, { recursive: true, force: true }); } catch { /* noop */ } });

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
    // 3. Delete the snapshot → force the events-only fold, and compare key fields.
    const snapshotFile = join(dir, '.swarm', 'state.snapshot.json');
    if (existsSync(snapshotFile)) unlinkSync(snapshotFile);
    // Also remove the per-task chat file so chat MUST be rebuilt from events.
    const chatFile = join(dir, '.swarm', 'tasks', taskId, 'chat.jsonl');
    if (existsSync(chatFile)) unlinkSync(chatFile);

    const orc3 = new Orquestrator(deps(dir), { resetState: true });
    const t3 = orc3.tasks.get(taskId)!;
    expect(t3).toBeDefined();
    expect(t3.status).toBe(TASK_STATUS.COMPLETED);            // status from events
    expect(t3.artifacts.length).toBe(1);                      // artifacts from ARTIFACT_CREATED
    expect(t3.chat.some((m) => m.text === 'entrega final')).toBe(true); // chat from events
    expect(t3.metrics.cost).toBeCloseTo(cost, 6);             // metrics from HEARTBEAT
    orc3.shutdown();
    expect(t3.runs.length).toBeGreaterThan(0);                // runs reconstructed
  });

  it('recupera campos e conversas uma vez e preserva o mirror da geração atual de um projeto', () => {
    dir = mkdtempSync(join(tmpdir(), 'kca-tail-'));
    const first = new Orquestrator(deps(dir), { stopWhenWaiting: true });
    const root = first.createRootTask('Pedido original', 'inbox');
    first.createProject({ name: 'Antigo', slug: 'app' });
    const snapshotFile = join(dir, '.swarm', 'state.snapshot.json');
    const older = readFileSync(snapshotFile);
    first.deleteProject('app');
    first.createProject({ name: 'Novo', slug: 'app' });
    const mirror = join(dir, '.swarm', 'projects', 'app', 'repo.git');
    mkdirSync(mirror);
    writeFileSync(join(mirror, 'HEAD'), 'ref: refs/heads/atual');
    first.updateTaskProjects(root.taskId, ['app']);
    first.updateTaskRuntimeConfig(root.taskId, { model: 'deep', effort: 'high' });
    first.appendUserMessage(root.taskId, 'mesma mensagem');
    first.appendUserMessage(root.taskId, 'mesma mensagem');
    const child = first.spawnSubtask(root, 'Engineer', 'Filha', 'instrução da filha');
    first.shutdown();
    writeFileSync(snapshotFile, older);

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

  it('libera o bloqueio mesmo se a recuperação falhar sem encerrar o processo', () => {
    dir = mkdtempSync(join(tmpdir(), 'kca-boot-'));
    const log = join(dir, '.swarm', 'events', 'current.jsonl');
    mkdirSync(join(dir, '.swarm', 'events'), { recursive: true });
    writeFileSync(log, 'linha inválida no meio\n{}\n');
    expect(() => new Orquestrator(deps(dir))).toThrow(SyntaxError);
    writeFileSync(log, '');
    const restarted = new Orquestrator(deps(dir));
    restarted.shutdown();
    expect(() => restarted.createRootTask('Encerrado', 'inbox')).toThrow('encerrado');
  });
});
