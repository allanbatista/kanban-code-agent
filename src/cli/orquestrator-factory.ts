import type { Agent } from '../domain/agent.js';
import type { Task } from '../domain/task.js';
import type { SwarmEvent } from '../domain/events.js';
import type { AgentName } from '../domain/types.js';
import { Orquestrator, type OrquestratorDeps, type OrquestratorOptions } from '../application/orquestrator.js';
import { PiAgentClient } from '../application/pi-client.js';
import { CodexAgentClient } from '../application/codex-client.js';
import type { AgentClient, RunContinuity } from '../application/agent-client.js';
import type { AgentRunConfig, AgentRunResult } from '../application/pi-client.js';
import { PathSandbox } from '../infrastructure/filesystem/sandbox.js';
import { EventStore } from '../infrastructure/persistence/event-store.js';
import { SnapshotStore } from '../infrastructure/persistence/snapshot-store.js';
import { TaskStore } from '../infrastructure/persistence/task-store.js';
import { PostgresDatabase } from '../infrastructure/persistence/postgres-database.js';
import { TaskWorkspace } from '../infrastructure/filesystem/task-workspace.js';
import type { SwarmConfig } from '../infrastructure/config.js';
import { loadConfig } from '../infrastructure/config.js';
import { PiSdkAgentRunner } from './pi-runner.js';
import { AGENTS } from '../infrastructure/agents/index.js';
import { SettingsStore } from '../infrastructure/persistence/settings-store.js';
import { codexHomePath } from '../infrastructure/security/codex-home.js';
import { WorkerSupervisor } from '../infrastructure/process/worker-supervisor.js';

// ---------------------------------------------------------------------------
// Agents from unified source
// ---------------------------------------------------------------------------

function createAgents(): Agent[] {
  return AGENTS.map((def) => ({
    name: def.name,
    role: def.role,
    systemPrompt: def.systemPrompt,
    runtimeConfig: def.runtimeConfig,
    tools: def.tools,
    mustNot: def.guardrails.mustNot,
  }));
}

// ---------------------------------------------------------------------------
// Pi Client factory
// ---------------------------------------------------------------------------

function createPiClient(config: SwarmConfig, settingsStore: SettingsStore): PiAgentClient {
  // Resolver de key: settings primeiro, fallback envvar fica no runner.
  const runner = new PiSdkAgentRunner((provider) => settingsStore.getApiKey(provider));

  const allowedModels: Record<string, { provider: string; modelId: string }> = {
    fast: config.models.fast,
    balanced: config.models.balanced,
    deep: config.models.deep,
  };

  return new PiAgentClient(
    runner,
    '',
    ['read', 'write', 'bash', 'edit', 'grep', 'find', 'ls'],
    allowedModels,
    60,
  );
}

// ---------------------------------------------------------------------------
// Codex Client factory
// ---------------------------------------------------------------------------

const AGENT_TOOLS = ['read', 'write', 'bash', 'edit', 'grep', 'find', 'ls'];

function createCodexClient(config: SwarmConfig, dataDir: string, installationId: string): CodexAgentClient {
  const allowedModels: Record<string, { provider: string; modelId: string }> = {
    fast: config.models.fast,
    balanced: config.models.balanced,
    deep: config.models.deep,
  };
  // CODEX_HOME compartilhado; ensureCodexHome (chamado no primeiro spawn do
  // client) cria o dir + config.toml; aqui so derivamos o mesmo path.
  const codexHome = codexHomePath(dataDir);
  // SWARM_CODEX_SANDBOX=danger-full-access quando o processo ja roda isolado
  // (ex.: dentro do container do server) — o bwrap do codex nao funciona la.
  const sandboxPolicy = process.env.SWARM_CODEX_SANDBOX === 'danger-full-access' ? ('externalSandbox' as const) : undefined;
  return new CodexAgentClient('', AGENT_TOOLS, allowedModels, 60, { codexHome, dataDir, installationId, sandboxPolicy });
}

// ---------------------------------------------------------------------------
// Routing client: seleciona pi/codex por task (agent resolvido). Constroi cada
// client sob demanda — o codex so nasce quando um run codex de fato acontece.
// ---------------------------------------------------------------------------

export class RoutingAgentClient implements AgentClient {
  private pi?: AgentClient;
  private codex?: AgentClient;

  constructor(
    private readonly makePi: () => AgentClient,
    private readonly makeCodex: () => AgentClient,
    // Mantido por compat com call sites; titulos nao usam mais o agent default
    // (vao sempre pro pi), mas run/select continuam roteando por task.
    private readonly resolveDefaultAgent: () => AgentName,
  ) {}

  private forName(name: AgentName): AgentClient {
    if (name === 'codex') return (this.codex ??= this.makeCodex());
    return (this.pi ??= this.makePi());
  }

  private select(agent: Agent, task: Task, orquestrator: Orquestrator): AgentClient {
    return this.forName(orquestrator.resolveRuntimeConfig(task, agent).agent);
  }

  run(
    agent: Agent,
    task: Task,
    orquestrator: Orquestrator,
    triggerEvents: SwarmEvent[],
    signal?: AbortSignal,
    continuity?: RunContinuity,
  ): Promise<AgentRunResult> {
    return this.select(agent, task, orquestrator).run(agent, task, orquestrator, triggerEvents, signal, continuity);
  }

  buildRunConfig(
    agent: Agent,
    task: Task,
    orquestrator: Orquestrator,
    triggerEvents: SwarmEvent[],
    signal?: AbortSignal,
    continuity?: RunContinuity,
  ): AgentRunConfig {
    return this.select(agent, task, orquestrator).buildRunConfig(agent, task, orquestrator, triggerEvents, signal, continuity);
  }

  repairInvalidOutput(
    agent: Agent,
    task: Task,
    orquestrator: Orquestrator,
    errorMessage: string,
    invalidOutput: string,
    signal?: AbortSignal,
  ): Promise<AgentRunResult> {
    return this.select(agent, task, orquestrator).repairInvalidOutput(agent, task, orquestrator, errorMessage, invalidOutput, signal);
  }

  buildRepairRunConfig(
    agent: Agent,
    task: Task,
    orquestrator: Orquestrator,
    errorMessage: string,
    invalidOutput: string,
    signal?: AbortSignal,
  ): AgentRunConfig {
    return this.select(agent, task, orquestrator).buildRepairRunConfig(agent, task, orquestrator, errorMessage, invalidOutput, signal);
  }

  async generateTitle(message: string): Promise<string> {
    // ponytail: titulo nao justifica um app-server spawn do codex (~9s/~30k tokens).
    // Sempre roteia titulos para o pi (chamada in-process ao fast-model, barata),
    // mesmo quando o agent default e codex. Se o pi falhar (ex.: sem key deepseek),
    // cai no truncamento — a mesma heuristica do CodexAgentClient.generateTitle.
    try {
      return await this.forName('pi').generateTitle(message);
    } catch {
      return message.split('\n')[0].slice(0, 60);
    }
  }
}

// ---------------------------------------------------------------------------
// Keys de provider para o worker docker: mesma precedência do pi-runner
// (settings vence quando não vazia; fallback envvar). Só entram keys presentes.
// ---------------------------------------------------------------------------

function resolveProviderEnv(config: SwarmConfig, settingsStore: SettingsStore): Record<string, string> {
  const env: Record<string, string> = {};
  const providers = new Set([config.models.fast.provider, config.models.balanced.provider, config.models.deep.provider]);
  for (const provider of providers) {
    const key = `${provider.toUpperCase()}_API_KEY`;
    const value = settingsStore.getApiKey(provider) ?? process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

// ---------------------------------------------------------------------------
// Orquestrator factory
// ---------------------------------------------------------------------------

export async function createOrquestrator(
  config?: SwarmConfig,
  options?: OrquestratorOptions,
): Promise<Orquestrator> {
  const resolvedConfig = config ?? loadConfig();
  const database = new PostgresDatabase(resolvedConfig.databaseUrl);
  try {
    const sandbox = new PathSandbox(resolvedConfig.dataDir);
    const dataDir = sandbox.getBaseDir();
    const workspace = new TaskWorkspace(sandbox, database.installationId);
    const settingsStore = new SettingsStore(database);
    const piClient = new RoutingAgentClient(
      () => createPiClient(resolvedConfig, settingsStore),
      () => createCodexClient(resolvedConfig, dataDir, database.installationId),
      () => settingsStore.getAgent(),
    );
    const workerSupervisor = new WorkerSupervisor(piClient, {
      mode: resolvedConfig.isolation,
      runTimeoutMs: resolvedConfig.runTimeoutMs,
      dataDir: workspace.directory,
      installationId: database.installationId,
      codexHome: codexHomePath(dataDir),
      workerEnv: () => resolveProviderEnv(resolvedConfig, settingsStore),
    });
    const deps: OrquestratorDeps = {
      database,
      eventStore: new EventStore(database),
      snapshotStore: new SnapshotStore(database),
      taskStore: new TaskStore(database),
      settingsStore,
      workspace,
      sandbox,
      agents: createAgents(),
      piClient,
      workerSupervisor,
      models: {
        fast: { ...resolvedConfig.models.fast, description: 'tarefas simples e baixo custo' },
        balanced: { ...resolvedConfig.models.balanced, description: 'uso geral equilibrado' },
        deep: { ...resolvedConfig.models.deep, description: 'tarefas complexas ou criticas' },
      },
    };
    return new Orquestrator(deps, {
      runTimeoutMs: resolvedConfig.runTimeoutMs,
      maxConcurrentRuns: resolvedConfig.maxConcurrentRuns,
      isolation: resolvedConfig.isolation,
      defaultAgent: settingsStore.getAgent(),
      ...options,
    });
  } catch (error) {
    database.close();
    throw error;
  }
}
