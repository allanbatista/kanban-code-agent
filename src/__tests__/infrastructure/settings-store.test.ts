import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PostgresDatabase } from '../../infrastructure/persistence/postgres-database.js';
import { DEFAULT_SETTINGS, SettingsStore } from '../../infrastructure/persistence/settings-store.js';
import { createTestDatabaseUrl, dropTestDatabase, queryTestDatabase } from '../_helpers/postgres.js';

describe('SettingsStore', () => {
  let url: string;
  let db: PostgresDatabase;
  beforeEach(() => { url = createTestDatabaseUrl(); db = new PostgresDatabase(url); });
  afterEach(() => { db.close(); dropTestDatabase(url); });

  it('retorna a configuração padrão para a instalação vazia', () => {
    const store = new SettingsStore(db);
    expect(store.load()).toEqual(DEFAULT_SETTINGS);
    expect(store.getAgent()).toBe('pi');
    expect(store.getApiKey('deepseek')).toBeUndefined();
  });

  it('preserva agente, tema e chave do provedor para outro consumidor e para o sucessor', () => {
    const next = structuredClone(DEFAULT_SETTINGS);
    next.agent = 'codex';
    next.appearance.theme = 'dark';
    next.providers[1].apiKey = 'chave-ficticia-para-teste';
    new SettingsStore(db).save(next);
    expect(new SettingsStore(db).getAgent()).toBe('codex');
    db.close();
    db = new PostgresDatabase(url);
    const reopened = new SettingsStore(db);
    expect(reopened.load()).toEqual(next);
    expect(reopened.getApiKey('deepseek')).toBe(next.providers[1].apiKey);
    expect(reopened.getApiKey('openai')).toBeUndefined();
  });

  it('mantém a leitura das chaves fora dos privilégios de PUBLIC', () => {
    const grants = queryTestDatabase(url, `SELECT 1 FROM pg_class, LATERAL aclexplode(relacl) AS a
      WHERE oid='swarm_settings'::regclass AND a.grantee=0 AND a.privilege_type='SELECT'`);
    expect(grants).toEqual([]);
  });
});
