import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Orquestrator } from '../../application/orquestrator.js';
import { PiAgentClient } from '../../application/pi-client.js';
import { EventStore } from '../../infrastructure/persistence/event-store.js';
import { SnapshotStore } from '../../infrastructure/persistence/snapshot-store.js';
import { SettingsStore } from '../../infrastructure/persistence/settings-store.js';
import { TaskStore } from '../../infrastructure/persistence/task-store.js';
import { PostgresDatabase } from '../../infrastructure/persistence/postgres-database.js';
import { TaskWorkspace } from '../../infrastructure/filesystem/task-workspace.js';
import { createTestDatabaseUrl, dropTestDatabase } from './postgres.js';
import { PathSandbox } from '../../infrastructure/filesystem/sandbox.js';
import type { AgentRunner } from '../../application/pi-client.js';
import type { AgentClient } from '../../application/agent-client.js';
import type { OrquestratorDeps, OrquestratorOptions } from '../../application/orquestrator.js';
import type { SwarmEvent } from '../../domain/events.js';
import type { Task } from '../../domain/task.js';
import { makeRunner, testAgent } from './mock-agent.js';

// ---------------------------------------------------------------------------
// Default models for tests (DeepSeek, matching production config)
// ---------------------------------------------------------------------------

const TEST_MODELS = {
  fast: { provider: 'deepseek', modelId: 'deepseek-v4-flash', description: 'tarefas simples e baixo custo' },
  balanced: { provider: 'deepseek', modelId: 'deepseek-v4-flash', description: 'uso geral equilibrado' },
  deep: { provider: 'deepseek', modelId: 'deepseek-v4-pro', description: 'tarefas complexas ou criticas' },
};

// ---------------------------------------------------------------------------
// PiAgentClient builders
// ---------------------------------------------------------------------------

export function createPiClient(responses: string[]): PiAgentClient {
  return new PiAgentClient(makeRunner(responses), '', ['read'], TEST_MODELS, 60);
}

export function createPiClientWithRunner(runner: AgentRunner): PiAgentClient {
  return new PiAgentClient(runner, '', ['read'], TEST_MODELS, 60);
}

// ---------------------------------------------------------------------------
// OrquestratorDeps builder
// ---------------------------------------------------------------------------

// Cada diretório temporário identifica uma instalação. Reiniciar com a mesma chave reabre o schema.
const databases = new Map<string, string>();
const instances = new Map<string, Orquestrator[]>();

export function testDatabaseUrl(dir: string): string {
  const existing = databases.get(dir);
  if (existing) return existing;
  const url = createTestDatabaseUrl(dir);
  databases.set(dir, url);
  return url;
}

export function createTestPersistence(dir: string) {
  const database = new PostgresDatabase(testDatabaseUrl(dir));
  const sandbox = new PathSandbox(dir);
  return {
    database,
    sandbox,
    eventStore: new EventStore(database),
    snapshotStore: new SnapshotStore(database),
    taskStore: new TaskStore(database),
    settingsStore: new SettingsStore(database),
    workspace: new TaskWorkspace(sandbox, database.installationId),
  };
}

export function createTestOrquestrator(deps: OrquestratorDeps, options?: OrquestratorOptions): Orquestrator {
  const dir = deps.sandbox.getBaseDir();
  const orc = new Orquestrator(deps, options);
  instances.set(dir, [...(instances.get(dir) ?? []), orc]);
  return orc;
}

export function removeTestInstallation(dir: string): void {
  for (const orc of instances.get(dir) ?? []) orc.shutdown();
  instances.delete(dir);
  const url = databases.get(dir);
  if (url) {
    dropTestDatabase(url);
    databases.delete(dir);
  }
  rmSync(dir, { recursive: true, force: true });
}

export function createDeps(
  dir: string,
  piClient: AgentClient,
  agents = [testAgent],
): OrquestratorDeps {
  return { ...createTestPersistence(dir), agents, piClient, models: TEST_MODELS };
}

export function buildOrquestrator(
  deps?: Partial<Pick<OrquestratorDeps, 'piClient' | 'agents' | 'models'>>,
  options?: OrquestratorOptions,
): { orquestrator: Orquestrator; dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'orc-'));
  const orquestrator = new Orquestrator({
    ...createDeps(dir, deps?.piClient ?? createPiClient([])),
    ...deps,
  }, options);
  const cleanup = () => {
    orquestrator.shutdown();
    removeTestInstallation(dir);
  };
  return { orquestrator, dir, cleanup };
}

// ---------------------------------------------------------------------------
// Test utilities
// ---------------------------------------------------------------------------

export function waitForStatus(orc: Orquestrator, task: Task, status: string): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (task.status === status) return resolve();
      orc.once('state:changed', check);
    };
    check();
  });
}

export function getEvents(o: Orquestrator): SwarmEvent[] {
  return (o as any).events;
}

export function findEvent(events: SwarmEvent[], type: string, taskId?: string): SwarmEvent | undefined {
  return events.find((e) => {
    if (e.type !== type) return false;
    if (taskId !== undefined && e.taskId !== taskId) return false;
    return true;
  });
}
