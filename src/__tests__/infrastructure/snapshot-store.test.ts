import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Task } from '../../domain/task.js';
import { PostgresDatabase } from '../../infrastructure/persistence/postgres-database.js';
import { SnapshotStore } from '../../infrastructure/persistence/snapshot-store.js';
import { createTestDatabaseUrl, dropTestDatabase, queryTestDatabase } from '../_helpers/postgres.js';

describe('SnapshotStore', () => {
  let url: string;
  let db: PostgresDatabase;
  beforeEach(() => { url = createTestDatabaseUrl(); db = new PostgresDatabase(url); });
  afterEach(() => { db.close(); dropTestDatabase(url); });

  it('mantém uma projeção com cursor, chat e raízes após reabrir a instalação', () => {
    const store = new SnapshotStore(db);
    expect(store.loadSnapshot()).toBeNull();
    const task = new Task({ taskId: 'task_1', title: 'Primeiro pedido', assignedTo: 'Manager', depth: 0 });
    store.saveSnapshot(new Map([[task.taskId, task]]), [task.taskId], 2, [], 1);
    task.appendChat('user', 'text', 'segundo');
    store.saveSnapshot(new Map([[task.taskId, task]]), [task.taskId], 3, [], 2);
    db.close();
    db = new PostgresDatabase(url);
    const checkpoint = new SnapshotStore(db).loadSnapshot();
    expect(checkpoint).toMatchObject({ lastSeq: 2, rootTaskIds: ['task_1'], version: 1, projects: [] });
    expect(checkpoint?.tasks[0].chat?.map((message) => message.text)).toEqual(['Primeiro pedido', 'segundo']);
    expect(queryTestDatabase(url, 'SELECT count(*)::int AS count FROM swarm_snapshot')).toEqual([{ count: 1 }]);
  });

  it('descarta a projeção com estrutura inválida', () => {
    queryTestDatabase(url, "INSERT INTO swarm_snapshot(last_seq, state) VALUES (0, '{}')");
    expect(new SnapshotStore(db).loadSnapshot()).toBeNull();
  });
});
