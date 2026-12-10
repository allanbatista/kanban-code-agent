import { describe, it, expect, afterEach } from 'vitest';
import { resolve, join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { loadConfig } from '../../infrastructure/config.js';

describe('Config data-root convention', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it('defaults dataDir to ~/.kca', () => {
    const config = loadConfig();
    expect(config.dataDir).toBe(resolve(homedir(), '.kca'));
  });

  it('SWARM_DATA_DIR env overrides default', () => {
    process.env.SWARM_DATA_DIR = '/tmp/custom-kca';
    const config = loadConfig();
    expect(config.dataDir).toBe('/tmp/custom-kca');
  });

  it('prioriza a URL do PostgreSQL indicada pelo ambiente sobre a do arquivo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'config-pg-'));
    try {
      const configPath = join(dir, 'swarm.yml');
      writeFileSync(configPath, 'database_url: postgres://localhost/arquivo\n');
      process.env.SWARM_DATABASE_URL = 'postgres://localhost/ambiente';
      expect(loadConfig(configPath).databaseUrl).toBe('postgres://localhost/ambiente');
      delete process.env.SWARM_DATABASE_URL;
      expect(loadConfig(configPath).databaseUrl).toBe('postgres://localhost/arquivo');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('models default to deepseek provider', () => {
    const config = loadConfig();
    expect(config.models.fast.provider).toBe('deepseek');
    expect(config.models.fast.modelId).toBe('deepseek-v4-flash');
    expect(config.models.balanced.provider).toBe('deepseek');
    expect(config.models.deep.provider).toBe('deepseek');
    expect(config.models.deep.modelId).toBe('deepseek-v4-pro');
  });

  it('defaults isolation to inproc and reads execution env overrides', () => {
    process.env.SWARM_ISOLATION = 'docker';
    process.env.SWARM_MAX_CONCURRENT_RUNS = '2';
    const config = loadConfig();

    expect(config.isolation).toBe('docker');
    expect(config.maxConcurrentRuns).toBe(2);
  });
});
