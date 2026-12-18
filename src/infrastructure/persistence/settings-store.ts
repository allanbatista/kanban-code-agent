import type { PostgresDatabase } from './postgres-database.js';

export type AgentKind = 'pi' | 'codex';

export interface ProviderConfig {
  name: string;
  provider: string;
  modelId: string;
  apiKey: string;
  enabled: boolean;
}

export interface Settings {
  agent: AgentKind;
  appearance: {
    theme: 'light' | 'dark' | 'system';
    language: string;
  };
  providers: ProviderConfig[];
  advanced: {
    runTimeoutMs: number;
    maxTaskDepth: number;
    maxSubtasksPerTask: number;
    maxRetries: number;
    maxTechnicalRetries: number;
    dataDir: string;
  };
}

export const DEFAULT_SETTINGS: Settings = {
  agent: 'pi',
  appearance: {
    theme: 'system',
    language: 'pt-BR',
  },
  providers: [
    { name: 'fast', provider: 'deepseek', modelId: 'deepseek-v4-flash', apiKey: '', enabled: true },
    { name: 'balanced', provider: 'deepseek', modelId: 'deepseek-v4-flash', apiKey: '', enabled: true },
    { name: 'deep', provider: 'deepseek', modelId: 'deepseek-v4-pro', apiKey: '', enabled: true },
  ],
  advanced: {
    runTimeoutMs: 300000,
    maxTaskDepth: 5,
    maxSubtasksPerTask: 10,
    maxRetries: 3,
    maxTechnicalRetries: 2,
    dataDir: '~/.kca',
  },
};

export class SettingsStore {
  constructor(private readonly database: PostgresDatabase) {}

  load(): Settings {
    const row = this.database.query<{ settings: Settings }>('SELECT settings FROM swarm_settings WHERE singleton')[0];
    return row?.settings ?? structuredClone(DEFAULT_SETTINGS);
  }

  save(settings: Settings): void {
    this.database.query(
      'INSERT INTO swarm_settings (settings) VALUES ($1) ON CONFLICT (singleton) DO UPDATE SET settings = EXCLUDED.settings',
      [settings],
    );
  }

  getAgent(): AgentKind {
    return this.load().agent;
  }

  getApiKey(provider: string): string | undefined {
    return this.load().providers.find((item) => item.provider === provider && item.apiKey)?.apiKey || undefined;
  }
}
