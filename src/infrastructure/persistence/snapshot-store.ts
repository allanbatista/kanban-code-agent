import type { SerializedTask, Task } from '../../domain/task.js';
import type { ProjectData } from '../../domain/project.js';
import type { PostgresDatabase } from './postgres-database.js';

export interface SnapshotData {
  tasks: SerializedTask[];
  rootTaskIds: string[];
  lastSeq: number;
  nextSeq: number;
  eventCount: number;
  projects: ProjectData[];
  version: number;
  timestamp: string;
}

export class SnapshotStore {
  constructor(private readonly database: PostgresDatabase) {}

  saveSnapshot(
    tasks: Map<string, Task>,
    rootTaskIds: string[],
    nextSeq: number,
    projects: Iterable<ProjectData> = [],
    eventCount = nextSeq - 1,
  ): void {
    const snapshot: SnapshotData = {
      tasks: Array.from(tasks.values(), (task) => ({ ...task.serialize(), chat: task.chat })),
      rootTaskIds,
      lastSeq: nextSeq - 1,
      nextSeq,
      eventCount,
      projects: [...projects],
      version: 1,
      timestamp: new Date().toISOString(),
    };
    const { lastSeq, ...state } = snapshot;
    this.database.query(
      `INSERT INTO swarm_snapshot (last_seq, state) VALUES ($1, $2) ON CONFLICT (singleton)
       DO UPDATE SET last_seq = EXCLUDED.last_seq, state = EXCLUDED.state`,
      [lastSeq, state],
    );
  }

  loadSnapshot(): SnapshotData | null {
    const row = this.database.query<{ last_seq: string; state: Omit<SnapshotData, 'lastSeq'> }>(
      'SELECT last_seq, state FROM swarm_snapshot WHERE singleton',
    )[0];
    if (!row || !row.state || !Array.isArray(row.state.tasks) || !Array.isArray(row.state.rootTaskIds) ||
        !Array.isArray(row.state.projects) || row.state.version !== 1) return null;
    const lastSeq = Number(row.last_seq);
    if (!Number.isSafeInteger(lastSeq) || lastSeq < 0 || lastSeq + 1 !== row.state.nextSeq) return null;
    return { ...row.state, lastSeq };
  }
}
