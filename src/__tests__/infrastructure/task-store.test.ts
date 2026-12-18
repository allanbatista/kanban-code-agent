import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventStore } from '../../infrastructure/persistence/event-store.js';
import { PostgresDatabase } from '../../infrastructure/persistence/postgres-database.js';
import { TaskStore, type TaskEffect } from '../../infrastructure/persistence/task-store.js';
import { createTestDatabaseUrl, dropTestDatabase, queryTestDatabase } from '../_helpers/postgres.js';

describe('TaskStore', () => {
  let url: string;
  let db: PostgresDatabase;
  let store: TaskStore;
  beforeEach(() => { url = createTestDatabaseUrl(); db = new PostgresDatabase(url); store = new TaskStore(db); });
  afterEach(() => { db.close(); dropTestDatabase(url); });

  it('lê os defaults e retoma escopo, progresso ordenado e ambiente da tarefa correta', () => {
    expect(store.loadScopeSpec('task_1')).toEqual([]);
    expect(store.loadProgressLog('task_1')).toEqual([]);
    expect(store.loadEnvResume('task_1')).toBeNull();
    const scope = [{ id: '1', description: 'revisar nota', satisfied: false }];
    store.saveScopeSpec('task_1', scope);
    store.appendProgressLog('task_1', { ts: '1', action: 'evento 1' });
    store.saveEnvResume('task_1', { testCommand: 'pnpm test' });
    store.appendProgressLog('task_1', { ts: '2', action: 'evento 2' });
    db.close();
    db = new PostgresDatabase(url);
    store = new TaskStore(db);
    expect(store.loadScopeSpec('task_1')).toEqual(scope);
    expect(store.loadProgressLog('task_1').map((entry) => entry.action)).toEqual(['evento 1', 'evento 2']);
    expect(store.loadEnvResume('task_1')).toEqual({ testCommand: 'pnpm test' });
    expect(store.loadEnvResume('task_2')).toBeNull();
  });

  it('preserva bytes vazios, nomes e tipo e entrega somente o conteúdo da tarefa e tipo pedidos', () => {
    const kind = 'MESSAGE_APPENDED' as const;
    const events = new EventStore(db);
    const file: TaskEffect = {
      kind: 'file', taskId: 'task_1', fileKind: 'artifact', name: 'saida.md', originalName: 'saida.md',
      path: '.swarm/tasks/task_1/artifacts/saida.md', mediaType: 'text/markdown', description: 'nota', content: Buffer.alloc(0),
    };
    const add = (seq: number, effects: TaskEffect[]) => events.append({
      seq, eventId: 'evt_' + seq, type: kind, ts: '2026-12-10T00:00:00Z', processedByTaskIds: [], taskId: 'task_1',
    }, effects);
    add(1, [file]);
    expect(store.readArtifact('task_1', 'saida.md')).toEqual(Buffer.alloc(0));
    const bytes = Buffer.from('rev2\n');
    add(2, [{ ...file, content: bytes }]);
    const attachment = { ...file, fileKind: 'attachment', id: 'abc', name: 'abc_saida.md', path: '.swarm/tasks/task_1/attachments/abc_saida.md' } as const;
    add(3, [attachment]);
    expect(() => add(4, [{ ...attachment, content: Buffer.from('trocar') }])).toThrow(expect.objectContaining({ code: '23505' }));
    expect(events.recover().at(-1)?.seq).toBe(3);
    expect(store.readArtifact('task_1', 'saida.md')).toEqual(bytes);
    expect(store.readArtifact('task_1', 'abc_saida.md')).toBeNull();
    expect(store.readArtifact('task_2', 'saida.md')).toBeNull();
    expect(store.hasFile('task_1', file.path)).toBe(true);
    expect(store.listFiles('task_1')).toEqual([
      expect.objectContaining({ kind: 'artifact', content: bytes, mediaType: 'text/markdown', description: 'nota' }),
      expect.objectContaining({ kind: 'attachment', id: 'abc', originalName: 'saida.md', content: Buffer.alloc(0) }),
    ]);
    expect(queryTestDatabase(url, "SELECT octet_length(content) AS size FROM swarm_files WHERE kind='artifact'")).toEqual([{ size: 5 }]);
  });
});
