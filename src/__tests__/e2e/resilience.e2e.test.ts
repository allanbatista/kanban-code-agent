import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { tmpdir } from 'node:os';

import { Orquestrator } from '../../application/orquestrator.js';
import { PiAgentClient } from '../../application/pi-client.js';
import type { AgentRunner } from '../../application/pi-client.js';
import { TASK_STATUS } from '../../domain/types.js';
import type { Agent } from '../../domain/agent.js';
import { completedDecision, waitingDecision } from '../_helpers/mock-agent.js';
import { buildAndListen } from '../_helpers/e2e-server.js';
import { queryTestDatabase } from '../_helpers/postgres.js';
import { waitForStatus, createTestPersistence, removeTestInstallation, testDatabaseUrl } from '../_helpers/orquestrator-fixture.js';

const MODELS = {
  fast: { provider: 'deepseek', modelId: 'deepseek-v4-flash', description: 'x' },
  balanced: { provider: 'deepseek', modelId: 'deepseek-v4-flash', description: 'y' },
  deep: { provider: 'deepseek', modelId: 'deepseek-v4-pro', description: 'z' },
};
const ag = (name: string): Agent => ({ name, role: `Voce e ${name}.`, runtimeConfig: { model: 'fast', effort: 'off' }, tools: ['read'] });
const STATS = { tokens: { input: 5, output: 5, total: 10 }, cost: 0.001 };

function makeOrc(dir: string, runner: AgentRunner, agents: Agent[]): Orquestrator {
  return new Orquestrator({
    ...createTestPersistence(dir),
    agents,
    piClient: new PiAgentClient(runner, '', ['read'], MODELS, 60),
    models: MODELS,
  });
}

describe('E2E: resilience / chaos (F8.T5)', () => {
  let dir: string;
  const orcs: Orquestrator[] = [];
  afterEach(() => {
    for (const o of orcs) o.shutdown();
    orcs.length = 0;
    removeTestInstallation(dir);
  });

  it.each(['WAIT_ALL', 'ON_DEMAND'] as const)('recupera apenas as conclusões pendentes em %s', async (mode) => {
    dir = mkdtempSync(join(tmpdir(), 'res-wait-'));
    const roles = [ag('Manager'), ag('Engineer')];
    let parentRuns = 0;
    const interrupted: AgentRunner = {
      async run(config) {
        const id = basename(dirname(config.cwd));
        if (id === 'task_3') {
          await new Promise<void>((resolve) => config.signal?.addEventListener('abort', () => resolve(), { once: true }));
        }
        if (id !== 'task_1') {
          return { output: completedDecision(id === 'task_2' ? 'alfa' : 'beta'), stats: { tokens: { input: 8, output: 5, total: 13 } } };
        }
        const first = ++parentRuns === 1;
        return { output: waitingDecision([{ waitId: first ? 'ambas' : 'restante', mode,
          taskIds: first ? ['task_2', 'task_3'] : ['task_3'] }]), stats: STATS };
      },
    };
    const first = makeOrc(dir, interrupted, roles);
    orcs.push(first);
    const firstRuns = vi.spyOn(first.piClient, 'run');
    const root = first.createRootTask('Consolidar', 'Manager');
    const a = first.spawnSubtask(root, 'Engineer', 'A', 'Alfa');
    const b = first.spawnSubtask(root, 'Engineer', 'B', 'Beta');
    await vi.waitFor(() => {
      expect(root.status).toBe('WAITING');
      expect(a.status).toBe('COMPLETED');
      expect(b.status).toBe('RUNNING');
      expect(parentRuns).toBe(mode === 'WAIT_ALL' ? 1 : 2);
    });
    const initialTrips = firstRuns.mock.calls.filter(([, task]) => task.taskId === root.taskId)
      .map(([, , , events]) => events.map((event) => event.messages?.[0].text));
    expect(initialTrips).toEqual(mode === 'WAIT_ALL' ? [[]] : [[], ['alfa']]);
    first.shutdown();
    const sql = testDatabaseUrl(dir);
    expect(queryTestDatabase(sql, 'DELETE FROM swarm_snapshot RETURNING singleton')).toHaveLength(1);

    const successor = makeOrc(dir, { async run(config) {
      const id = basename(dirname(config.cwd));
      return { output: completedDecision(id === b.taskId ? 'beta' : 'consolidado'), stats: STATS };
    } }, roles);
    orcs.push(successor);
    const nextRuns = vi.spyOn(successor.piClient, 'run');
    const restored = successor.tasks.get(root.taskId)!;
    await waitForStatus(successor, restored, 'REVIEW');
    const trips = nextRuns.mock.calls.filter(([, task]) => task.taskId === restored.taskId)
      .map(([, , , events]) => events.map((event) => event.messages?.[0].text));
    expect(trips).toEqual(mode === 'WAIT_ALL' ? [['alfa', 'beta']] : [['beta']]);
    expect(successor.tasks.get(a.taskId)?.metrics.tokens.total).toBe(13);
    const terminalIds = queryTestDatabase<{ event_id: string }>(sql, `SELECT event_id FROM swarm_events
      WHERE record->>'type' = 'TASK_COMPLETED' AND record->>'taskId' IN ($1, $2) ORDER BY seq`, [a.taskId, b.taskId]);
    expect(terminalIds).toHaveLength(2);
    expect(restored.chat.filter((message) => message.eventId).map((message) => message.eventId))
      .toEqual(terminalIds.map(({ event_id }) => event_id));
  });

  it('reabre o grupo da subtarefa em validação também no replay sem snapshot', async () => {
    dir = mkdtempSync(join(tmpdir(), 'res-validation-'));
    const roles = [ag('Manager'), ag('Engineer')];
    let delegated = false;
    const runner: AgentRunner = {
      async run(config) {
        if (!delegated && basename(dirname(config.cwd)) === parent.taskId) {
          delegated = true;
          return { output: waitingDecision([{ waitId: 'oficina', mode: 'WAIT_ALL', taskIds: [child.taskId] }]), stats: STATS };
        }
        return { output: completedDecision(), stats: STATS };
      },
    };
    const first = makeOrc(dir, runner, roles);
    orcs.push(first);
    const parent = first.createRootTask('Consolidar revisão', 'Manager');
    const child = first.spawnSubtask(parent, 'Engineer', 'Inspecionar', 'Verifique o documento');
    await waitForStatus(first, parent, 'REVIEW');
    expect(child.status).toBe('COMPLETED');
    const sql = testDatabaseUrl(dir);
    const completed = queryTestDatabase<{ event_id: string }>(sql,
      "SELECT event_id FROM swarm_events WHERE record->>'type' = 'TASK_COMPLETED' AND record->>'taskId' = $1", [child.taskId]);
    expect(completed).toHaveLength(1);
    const group = { waitId: 'oficina', mode: 'WAIT_ALL', taskIds: [child.taskId], processedEventIds: [completed[0].event_id] };
    const groups = (orc: Orquestrator) => orc.tasks.get(parent.taskId)!.runs.flatMap((run) => run.waitGroups);
    expect(groups(first)).toEqual([{ ...group, status: 'PROCESSED' }]);
    const validation = first.buildAgentTools(parent, true).find((tool) => tool.name === 'request_subtask_validation')!;
    await validation.execute({ taskId: child.taskId, message: 'Confirme o documento entregue' });
    const checkWaiting = (orc: Orquestrator) => {
      expect(orc.tasks.get(parent.taskId)?.status).toBe('REVIEW');
      expect(orc.tasks.get(child.taskId)).toMatchObject({ status: 'WAITING', waitingReason: 'validation' });
      expect(groups(orc)).toEqual([{ ...group, status: 'WAITING' }]);
    };
    checkWaiting(first);
    first.shutdown();
    const checkpoint = makeOrc(dir, runner, roles);
    orcs.push(checkpoint);
    checkWaiting(checkpoint);
    checkpoint.shutdown();
    expect(queryTestDatabase(sql, 'DELETE FROM swarm_snapshot RETURNING singleton')).toHaveLength(1);
    const replay = makeOrc(dir, runner, roles);
    orcs.push(replay);
    checkWaiting(replay);
  });

  it('desfaz evento, chat e conteúdo quando o PostgreSQL recusa o anexo', async () => {
    dir = mkdtempSync(join(tmpdir(), 'res-rollback-'));
    const runner: AgentRunner = { async run() { return { output: completedDecision(), stats: STATS }; } };
    const first = makeOrc(dir, runner, [ag('Engineer')]);
    orcs.push(first);
    const task = first.createRootTask('Preservar a tarefa', 'inbox');
    const sql = testDatabaseUrl(dir);
    const events = () => queryTestDatabase(sql, 'SELECT seq, record FROM swarm_events ORDER BY seq');
    const snapshot = () => queryTestDatabase(sql, 'SELECT last_seq, state FROM swarm_snapshot');
    const before = events();
    const beforeSnapshot = snapshot();
    queryTestDatabase(sql, "ALTER TABLE swarm_files ADD CHECK (original_name <> 'rejeitado.bin')");
    const api = await buildAndListen(first);
    try {
      const response = await fetch(api.baseUrl + '/api/tasks/' + task.taskId + '/attachments', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fileName: 'rejeitado.bin', contentBase64: 'AP8=', message: 'Recusada pelo banco' }),
      });
      expect(response.ok).toBe(false);
      expect(await response.text()).toContain('23514');
      expect((await fetch(api.baseUrl + '/api/tasks/' + task.taskId)).status).toBe(503);
    } finally {
      await api.close();
      first.shutdown();
    }
    expect(events()).toEqual(before);
    expect(snapshot()).toEqual(beforeSnapshot);
    expect(queryTestDatabase(sql, 'SELECT name FROM swarm_files WHERE task_id = $1', [task.taskId])).toEqual([]);
    const successor = makeOrc(dir, runner, [ag('Engineer')]);
    orcs.push(successor);
    const restored = successor.tasks.get(task.taskId)!;
    expect(restored.status).toBe('PENDING');
    expect(restored.chat.map(({ text }) => text)).toEqual(['Preservar a tarefa']);
    successor.appendUserAttachment(task.taskId, 'aceito.bin', Buffer.from([0, 255]));
    expect(queryTestDatabase(sql, "SELECT encode(content, 'hex') AS bytes FROM swarm_files WHERE task_id = $1", [task.taskId]))
      .toEqual([{ bytes: '00ff' }]);
  });

  it('composite failure: a ceiling card and a human-timeout card each stop cleanly and independently', async () => {
    dir = mkdtempSync(join(tmpdir(), 'res-comp-'));
    process.env.SWARM_MAX_TOTAL_COST = '0.0001';
    let asked = false;
    const runner: AgentRunner = {
      async run(config) {
        const taskId = basename(dirname(String(config.cwd)));
        if (taskId === 'task_2') {
          const tool = config.customTools?.find((t) => t.name === 'ask_human');
          if (tool && !asked) { asked = true; await tool.execute({ question: 'detalhe?' }); }
          return { output: completedDecision('feito'), stats: { tokens: { input: 1, output: 1, total: 2 }, cost: 0 } };
        }
        // task_1: expensive → trips the per-card ceiling.
        return { output: completedDecision('caro'), stats: { tokens: { input: 10, output: 10, total: 20 }, cost: 0.01 } };
      },
    };
    const orc = makeOrc(dir, runner, [ag('agent-tester')]);
    orcs.push(orc);
    const ceilingCard = orc.createRootTask('Caro', 'agent-tester');
    const humanCard = orc.createRootTask('Pergunta', 'agent-tester');

    await waitForStatus(orc, ceilingCard, TASK_STATUS.FAILED);
    expect(ceilingCard.failureReason).toBe('ceiling');

    await waitForStatus(orc, humanCard, TASK_STATUS.WAITING);
    orc.shutdown();
    const next = makeOrc(dir, runner, [ag('agent-tester')]);
    orcs.push(next);
    const waiting = next.tasks.get(humanCard.taskId)!;
    expect(waiting.status).toBe(TASK_STATUS.WAITING);
    expect(waiting.waitingReason).toBe('human');
    next.checkHumanDeadlines(Date.now() + 7_200_000);
    expect(waiting.status).toBe(TASK_STATUS.SUSPENDED);
    expect(waiting.failureReason).toBe('human_timeout');
    delete process.env.SWARM_MAX_TOTAL_COST;
  });
});
