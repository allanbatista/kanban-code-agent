import { appendFileSync, existsSync, readFileSync, truncateSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { AtomicWriter } from '../filesystem/atomic-writer.js';
import { PathSandbox } from '../filesystem/sandbox.js';
import type { SwarmEvent } from '../../domain/events.js';
import type { TaskChange } from '../../application/task-history.js';

export type EventRecord = SwarmEvent & { taskChange?: TaskChange };

/** Snapshots antigos só informam nextSeq. Uma sequência reutilizada invalida
 * o corte a partir da primeira ocorrência, mesmo que o snapshot tenha avançado. */
export function legacySnapshotCursor(events: EventRecord[], nextSeq: number): number {
  let firstUnconfirmed = nextSeq;
  let highest = 0;
  for (const event of events) {
    if (event.seq <= highest) firstUnconfirmed = Math.min(firstUnconfirmed, event.seq);
    highest = Math.max(event.seq, highest);
  }
  const index = events.findIndex((event) => event.seq >= firstUnconfirmed);
  return index === -1 ? events.length : index;
}

function verifyIdentities(events: EventRecord[]): void {
  const eventPositions = new Map<string, number>();
  const creationPositions = new Map<string, number>();
  for (const [index, event] of events.entries()) {
    if (typeof event.eventId !== 'string' || !Number.isSafeInteger(event.seq) || event.seq < 1) {
      throw new Error(`Registro ${index + 1} do histórico sem identificador ou sequência válida`);
    }
    const previous = eventPositions.get(event.eventId);
    if (previous !== undefined && !isDeepStrictEqual(events[previous], event)) {
      throw new Error(`Histórico ambíguo: eventos diferentes usam ${event.eventId} nos registros ${previous + 1} e ${index + 1}`);
    }
    eventPositions.set(event.eventId, index);
    if (!event.taskId || (event.type !== 'TASK_CREATED' && event.type !== 'SUBTASK_CREATED')) continue;
    const creation = creationPositions.get(event.taskId);
    if (creation !== undefined && events[creation].eventId !== event.eventId) {
      throw new Error(`Histórico ambíguo: a tarefa ${event.taskId} foi criada nos registros ${creation + 1} e ${index + 1}`);
    }
    creationPositions.set(event.taskId, index);
  }
}

/** Histórico append-only em `.swarm/events/current.jsonl`. */
export class EventStore {
  private readonly logPath: string;

  constructor(sandbox: PathSandbox) {
    this.logPath = sandbox.resolve('.swarm/events/current.jsonl');
  }

  append(event: EventRecord): void {
    AtomicWriter.appendLine(this.logPath, JSON.stringify(event));
  }

  loadAll(): SwarmEvent[] {
    return this.readEvents(false);
  }

  getByTaskId(taskId: string): SwarmEvent[] {
    return this.loadAll().filter((event) => event.taskId === taskId);
  }

  getLatestByTaskId(taskId: string): SwarmEvent | undefined {
    return this.getByTaskId(taskId).at(-1);
  }

  count(): number {
    return this.loadAll().length;
  }

  /** Chamado somente após adquirir o bloqueio exclusivo do escritor. */
  recover(): EventRecord[] {
    return this.readEvents(true);
  }

  private readEvents(repair: boolean): EventRecord[] {
    if (!existsSync(this.logPath)) return [];
    const text = readFileSync(this.logPath, 'utf8');
    const lines = text.trimEnd().split('\n');
    const last = lines.pop() ?? '';
    const events = lines.filter((line) => line.trim()).map((line) => JSON.parse(line) as EventRecord);
    let truncated = false;
    if (last.trim()) {
      try {
        events.push(JSON.parse(last) as EventRecord);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        truncated = true;
      }
    }
    if (repair) {
      verifyIdentities(events);
      if (truncated) {
        // Preserva os bytes de todos os registros íntegros antes do próximo append.
        truncateSync(this.logPath, Buffer.byteLength(lines.length ? lines.join('\n') + '\n' : ''));
      } else if (text && !text.endsWith('\n')) {
        appendFileSync(this.logPath, '\n');
      }
    }
    return events;
  }
}
