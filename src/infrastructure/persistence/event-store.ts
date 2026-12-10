import type { SwarmEvent } from '../../domain/events.js';
import type { TaskChange } from '../../application/task-history.js';
import type { PostgresDatabase } from './postgres-database.js';
import { taskEffectStatement, type TaskEffect } from './task-store.js';

export type EventRecord = SwarmEvent & { taskChange?: TaskChange };

export class EventStore {
  constructor(private readonly database: PostgresDatabase) {}

  append(records: EventRecord | readonly EventRecord[], effects: readonly TaskEffect[] = []): void {
    const batch: readonly EventRecord[] = Array.isArray(records) ? records : [records as EventRecord];
    if (!batch.length) throw new Error('Nenhum evento para confirmar');
    let previous = 0;
    for (const event of batch) {
      if (!Number.isSafeInteger(event.seq) || event.seq <= previous || !event.eventId) {
        throw new Error('O lote de eventos precisa ter sequências crescentes e identidades válidas');
      }
      previous = event.seq;
    }
    const events = batch.map((record) => ({
      text: 'INSERT INTO swarm_events (seq, event_id, record) VALUES ($1, $2, $3::jsonb)',
      values: [record.seq, record.eventId, JSON.stringify(record)],
    }));
    this.database.transaction([...events, ...effects.map(taskEffectStatement)]);
  }

  recover(): EventRecord[] {
    return this.database.query<{ record: EventRecord }>('SELECT record FROM swarm_events ORDER BY seq').map(({ record }) => record);
  }
}
