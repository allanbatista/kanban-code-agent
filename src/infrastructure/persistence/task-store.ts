import type { PostgresDatabase, SqlStatement } from './postgres-database.js';

export interface ScopeSpecItem {
  id: string;
  description: string;
  verification?: string;
  satisfied: boolean;
  verifiedAt?: string;
}

export interface ProgressLogEntry {
  ts: string;
  epoch?: number;
  action: string;
  detail?: string;
}

export interface EnvResume {
  testCommand?: string;
  buildCommand?: string;
  notes?: string;
}

export type TaskFileKind = 'attachment' | 'artifact';

export interface StoredTaskFile {
  kind: TaskFileKind;
  taskId: string;
  name: string;
  originalName: string;
  path: string;
  mediaType: string;
  id?: string;
  description?: string;
  content: Buffer;
}

export type TaskEffect =
  | { kind: 'file'; taskId: string; fileKind: TaskFileKind; name: string; originalName: string; path: string; mediaType: string; id?: string; description?: string; content: Uint8Array }
  | { kind: 'scope'; taskId: string; value: ScopeSpecItem[] }
  | { kind: 'progress'; taskId: string; value: ProgressLogEntry }
  | { kind: 'environment'; taskId: string; value: EnvResume };

export function taskEffectStatement(effect: TaskEffect): SqlStatement {
  if (effect.kind === 'file') {
    if (!effect.name || /[\\/\0]/.test(effect.name) || effect.name === '.' || effect.name === '..') {
      throw new Error('Nome de arquivo inválido');
    }
    const replaceArtifact = effect.fileKind === 'artifact'
      ? `ON CONFLICT (task_id, kind, name) DO UPDATE
         SET original_name = EXCLUDED.original_name, path = EXCLUDED.path, media_type = EXCLUDED.media_type,
             metadata = EXCLUDED.metadata, content = EXCLUDED.content`
      : '';
    return {
      text: `INSERT INTO swarm_files (task_id, kind, name, original_name, path, media_type, metadata, content)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ${replaceArtifact}`,
      values: [effect.taskId, effect.fileKind, effect.name, effect.originalName, effect.path, effect.mediaType, { id: effect.id, description: effect.description }, effect.content],
    };
  }
  const columns = { scope: 'scope', environment: 'environment', progress: 'progress' } as const;
  const column = Object.hasOwn(columns, effect.kind) ? columns[effect.kind] : undefined;
  if (!column) throw new Error('Efeito de continuidade inválido');
  const append = column === 'progress';
  return {
    text: `INSERT INTO swarm_continuity (task_id, ${column}) VALUES ($1, $2::jsonb)
           ON CONFLICT (task_id) DO UPDATE SET ${column} = ${append ? 'swarm_continuity.progress || ' : ''}EXCLUDED.${column}`,
    values: [effect.taskId, JSON.stringify(append ? [effect.value] : effect.value)],
  };
}

export class TaskStore {
  constructor(private readonly database: PostgresDatabase) {}

  loadScopeSpec(taskId: string): ScopeSpecItem[] {
    return this.database.query<{ scope: ScopeSpecItem[] }>('SELECT scope FROM swarm_continuity WHERE task_id = $1', [taskId])[0]?.scope ?? [];
  }

  loadProgressLog(taskId: string): ProgressLogEntry[] {
    return this.database.query<{ progress: ProgressLogEntry[] }>('SELECT progress FROM swarm_continuity WHERE task_id = $1', [taskId])[0]?.progress ?? [];
  }

  loadEnvResume(taskId: string): EnvResume | null {
    return this.database.query<{ environment: EnvResume | null }>('SELECT environment FROM swarm_continuity WHERE task_id = $1', [taskId])[0]?.environment ?? null;
  }

  saveScopeSpec(taskId: string, value: ScopeSpecItem[]): void {
    this.apply({ kind: 'scope', taskId, value });
  }

  appendProgressLog(taskId: string, value: ProgressLogEntry): void {
    this.apply({ kind: 'progress', taskId, value });
  }

  saveEnvResume(taskId: string, value: EnvResume): void {
    this.apply({ kind: 'environment', taskId, value });
  }

  private apply(effect: TaskEffect): void {
    const { text, values } = taskEffectStatement(effect);
    this.database.query(text, values);
  }

  readArtifact(taskId: string, name: string): Buffer | null {
    const row = this.database.query<{ content: Uint8Array }>(
      "SELECT content FROM swarm_files WHERE task_id = $1 AND kind = 'artifact' AND name = $2", [taskId, name],
    )[0];
    return row ? Buffer.from(row.content) : null;
  }

  hasFile(taskId: string, path: string): boolean {
    return this.database.query('SELECT 1 FROM swarm_files WHERE task_id = $1 AND path = $2', [taskId, path]).length === 1;
  }

  listFiles(taskId: string): StoredTaskFile[] {
    const rows = this.database.query<Omit<StoredTaskFile, 'id' | 'description' | 'content'> & { metadata: Pick<StoredTaskFile, 'id' | 'description'>; content: Uint8Array }>(
      `SELECT task_id AS "taskId", kind, name, original_name AS "originalName", path,
              media_type AS "mediaType", metadata, content FROM swarm_files WHERE task_id = $1 ORDER BY kind, name`, [taskId],
    );
    return rows.map(({ metadata, content, ...row }) => ({ ...metadata, ...row, content: Buffer.from(content) }));
  }
}
