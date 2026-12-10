import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AgentRunConfig } from '../../application/pi-client.js';
import { completedDecision, testAgent } from '../_helpers/mock-agent.js';
import { createDeps, createPiClientWithRunner, createTestOrquestrator, removeTestInstallation, waitForStatus } from '../_helpers/orquestrator-fixture.js';

describe('Continuidade entre execuções', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'continuity-')); });
  afterEach(() => removeTestInstallation(dir));

  it('entrega escopo, progresso e ambiente persistidos ao agente sucessor', async () => {
    const prompts: string[] = [];
    const runner = {
      async run(config: AgentRunConfig) {
        prompts.push(config.prompt);
        return { output: completedDecision('nota verificada'), stats: {} };
      },
    };
    const start = () => createTestOrquestrator(createDeps(dir, createPiClientWithRunner(runner), [{ ...testAgent, name: 'Manager' }]));
    const first = start();
    const task = first.createRootTask('Revisar nota', 'Manager');
    await waitForStatus(first, task, 'REVIEW');
    expect(first.taskStore.loadScopeSpec(task.taskId)[0].description).toBe('Revisar nota');
    const initial = first.taskStore.loadProgressLog(task.taskId);
    expect(initial.length).toBeGreaterThan(0);
    first.taskStore.saveScopeSpec(task.taskId, [{ id: 'nota', description: 'revisar nota', satisfied: false }]);
    first.taskStore.appendProgressLog(task.taskId, { ts: new Date().toISOString(), action: 'recebido', detail: 'nota recebida' });
    first.taskStore.saveEnvResume(task.taskId, { testCommand: 'pnpm test', buildCommand: 'pnpm build' });
    first.shutdown();

    const second = start();
    const restored = second.tasks.get(task.taskId)!;
    expect(second.taskStore.loadProgressLog(task.taskId)).toEqual([...initial, expect.objectContaining({ detail: 'nota recebida' })]);
    expect(second.taskStore.loadEnvResume(task.taskId)).toEqual({ testCommand: 'pnpm test', buildCommand: 'pnpm build' });
    second.retryTask(task.taskId);
    await waitForStatus(second, restored, 'REVIEW');
    expect(prompts.at(-1)).toContain('revisar nota');
    expect(prompts.at(-1)).toContain('nota recebida');
    expect(prompts.at(-1)).toContain('pnpm test');
    expect(second.taskStore.loadProgressLog(task.taskId).length).toBeGreaterThan(initial.length + 1);
  });
});
