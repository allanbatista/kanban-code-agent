import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Orquestrator } from '../../application/orquestrator.js';
import type { Agent } from '../../domain/agent.js';
import { buildAndListen } from '../_helpers/e2e-server.js';
import { completedDecision } from '../_helpers/mock-agent.js';
import { createDeps, createPiClient, removeTestInstallation, testDatabaseUrl, waitForStatus } from '../_helpers/orquestrator-fixture.js';
import { queryTestDatabase } from '../_helpers/postgres.js';

const manager: Agent = { name: 'Manager', role: 'Orquestrador.', runtimeConfig: { model: 'fast', effort: 'off' }, tools: ['read'] };

describe('Ciclo da tarefa via HTTP', () => {
  let dir: string;
  let orquestrator: Orquestrator;
  let api: Awaited<ReturnType<typeof buildAndListen>>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-lifecycle-'));
    const client = createPiClient([completedDecision('Tarefa concluída')]);
    orquestrator = new Orquestrator(createDeps(dir, client, [manager]));
    api = await buildAndListen(orquestrator);
  });

  afterEach(async () => {
    await api.close();
    orquestrator.shutdown();
    removeTestInstallation(dir);
  });

  it('mantém o quadro, o histórico, a projeção e a continuidade da tarefa entregue em revisão', async () => {
    const create = await fetch(api.baseUrl + '/api/tasks', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Saúde', message: 'Criar endpoint de saúde', execute: true }),
    });
    expect(create.status).toBe(201);
    const { taskId, assignedTo } = await create.json();
    expect(assignedTo).toBe('Manager');
    await expect.poll(async () => (await (await fetch(api.baseUrl + '/api/tasks/' + taskId)).json()).status).toBe('REVIEW');
    const board = await (await fetch(api.baseUrl + '/api/tasks')).json();
    expect(board.tasks).toEqual([expect.objectContaining({ taskId, status: 'REVIEW' })]);
    const events = orquestrator.getEventsSince(0, taskId).map((event) => event.type);
    expect(events).toContain('TASK_CREATED');
    expect(events).toContain('TASK_REVIEW');

    const sql = testDatabaseUrl(dir);
    const stored = queryTestDatabase<{ type: string }>(sql,
      "SELECT record->>'type' AS type FROM swarm_events WHERE record->>'taskId' = $1 ORDER BY seq", [taskId]);
    expect(stored.map(({ type }) => type)).toEqual(events);
    expect(queryTestDatabase(sql, `SELECT task->>'status' AS status FROM swarm_snapshot,
      jsonb_array_elements(state->'tasks') task WHERE task->'options'->>'taskId' = $1`, [taskId]))
      .toEqual([{ status: 'REVIEW' }]);
    expect(queryTestDatabase(sql, 'SELECT progress->-1->>\'action\' AS action FROM swarm_continuity WHERE task_id = $1', [taskId]))
      .toEqual([{ action: 'closing' }]);
  });

  it('entrega no detalhe os dados da tarefa consultada', async () => {
    const first = orquestrator.createRootTask('Consultar', 'Manager');
    orquestrator.createRootTask('Outra', 'inbox');
    await waitForStatus(orquestrator, first, 'REVIEW');
    const detail = await fetch(api.baseUrl + '/api/tasks/' + first.taskId);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ taskId: first.taskId, title: 'Consultar', status: 'REVIEW' });
  });

  it('informa a saúde pela API', async () => {
    const response = await fetch(api.baseUrl + '/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok' });
  });
});
