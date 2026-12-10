import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventStore, type EventRecord } from '../../infrastructure/persistence/event-store.js';
import { PostgresDatabase } from '../../infrastructure/persistence/postgres-database.js';
import { TaskStore, type TaskEffect } from '../../infrastructure/persistence/task-store.js';
import { createTestDatabaseUrl, dropTestDatabase, queryTestDatabase } from '../_helpers/postgres.js';

function event(seq: number): EventRecord {
  return {
    seq, eventId: `evt_${seq}`, taskId: 'task_1', ts: '2026-12-10T00:00:00.000Z',
    type: 'MESSAGE_APPENDED', processedByTaskIds: [], payload: { text: `mensagem ${seq}` },
  };
}

describe('EventStore com PostgreSQL', () => {
  let url: string;
  let db: PostgresDatabase;
  let events: EventStore;
  beforeEach(() => {
    url = createTestDatabaseUrl();
    db = new PostgresDatabase(url);
    events = new EventStore(db);
  });
  afterEach(() => {
    db.close();
    dropTestDatabase(url);
  });

  it('recupera os registros confirmados na ordem e impede alterações no histórico', () => {
    expect(events.recover()).toEqual([]);
    const batch = [event(1), event(2), event(3)];
    events.append(batch);
    expect(events.recover()).toEqual(batch);
    for (const statement of ['UPDATE swarm_events SET event_id = event_id', 'DELETE FROM swarm_events', 'TRUNCATE swarm_events']) {
      expect(() => queryTestDatabase(url, statement)).toThrow(expect.objectContaining({ code: '55000' }));
    }
    expect(events.recover()).toEqual(batch);
  });

  it('recusa ID, sequência ou criação de tarefa divergentes sem alterar o original', () => {
    const original = { ...event(1), type: 'TASK_CREATED' } as const;
    events.append(original);
    for (const duplicate of [original, { ...event(2), eventId: original.eventId }, { ...event(2), seq: 1 }, { ...event(2), type: 'TASK_CREATED' } as const]) {
      expect(() => events.append(duplicate)).toThrow(expect.objectContaining({ code: '23505' }));
    }
    expect(events.recover()).toEqual([original]);
  });

  it('reverte eventos e efeitos de bytes ou continuidade se qualquer parte do lote falhar', () => {
    const file: TaskEffect = {
      kind: 'file', fileKind: 'artifact', name: 'a.bin', taskId: 'task_1',
      originalName: 'a.bin', path: 'artifacts/a.bin', mediaType: 'application/octet-stream', content: Buffer.from([0, 255, 66, 10]),
    };
    const progress: TaskEffect = { kind: 'progress', taskId: 'task_1', value: { ts: event(1).ts, action: 'recebida' } };
    events.append(event(1), [file, progress]);
    const conflicting = { ...file, name: 'b.bin' };
    expect(() => events.append(event(2), [progress, conflicting])).toThrow(expect.objectContaining({ code: '23505' }));
    expect(() => events.append([event(2), { ...event(3), eventId: 'evt_1' }], [{ ...file, name: 'c.bin', path: 'artifacts/c.bin' }]))
      .toThrow(expect.objectContaining({ code: '23505' }));
    const tasks = new TaskStore(db);
    expect(tasks.loadProgressLog('task_1')).toEqual([progress.value]);
    expect(tasks.listFiles('task_1')).toHaveLength(1);
    expect(tasks.readArtifact('task_1', 'a.bin')?.toString('hex')).toBe('00ff420a');
    expect(events.recover()).toEqual([event(1)]);
  });

  it('reserva uma sessão por schema e devolve o mesmo identificador ao sucessor', () => {
    const stableId = db.installationId;
    expect(() => new PostgresDatabase(url)).toThrow(/escritor ativo/);
    const independentUrl = createTestDatabaseUrl();
    const independent = new PostgresDatabase(independentUrl);
    try { expect(independent.installationId).not.toBe(stableId); }
    finally { independent.close(); dropTestDatabase(independentUrl); }
    db.close();
    db = new PostgresDatabase(url);
    expect(db.installationId).toBe(stableId);
  });

  it('detecta desconexão em repouso antes que o escritor tente outra operação', async () => {
    const [{ pid }] = db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const failure = new Promise<Error>((resolve) => db.onFailure(resolve));
    queryTestDatabase(url, 'SELECT pg_terminate_backend($1)', [pid]);
    await expect(failure).resolves.toMatchObject({ message: expect.stringContaining('sessão PostgreSQL') });
    expect(() => events.append(event(1))).toThrow(/sessão PostgreSQL/);
    db.close();
    db = new PostgresDatabase(url);
    expect(new EventStore(db).recover()).toEqual([]);
  });

  it('invalida a sessão se a resposta do COMMIT é perdida', () => {
    queryTestDatabase(url, `CREATE FUNCTION test_disconnect() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NEW; END $$`);
    queryTestDatabase(url, `CREATE CONSTRAINT TRIGGER test_disconnect_at_commit AFTER INSERT ON swarm_events
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_disconnect()`);
    expect(() => events.append(event(1))).toThrow(expect.objectContaining({ code: 'COMMIT_UNCONFIRMED' }));
    expect(() => db.query('SELECT 1')).toThrow(expect.objectContaining({ code: 'COMMIT_UNCONFIRMED' }));
    queryTestDatabase(url, 'DROP TRIGGER test_disconnect_at_commit ON swarm_events');
    db.close();
    db = new PostgresDatabase(url);
    const next = new EventStore(db);
    expect(next.recover()).toEqual([]);
    next.append(event(1));
    expect(next.recover()).toEqual([event(1)]);
  });

  it('recusa versão incompatível sem alterar os dados da instalação', () => {
    db.close();
    queryTestDatabase(url, 'UPDATE swarm_installation SET schema_version = 2');
    expect(() => new PostgresDatabase(url)).toThrow(/incompatível/);
    expect(queryTestDatabase(url, 'SELECT schema_version FROM swarm_installation')).toEqual([{ schema_version: 2 }]);
  });
});
