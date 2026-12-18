import { randomUUID } from 'node:crypto';
import { BroadcastChannel } from 'node:worker_threads';
import { Client } from 'pg';
import { runAsWorker } from 'synckit';

export interface SqlStatement {
  text: string;
  values?: unknown[];
}

export type DatabaseRequest =
  | { action: 'open'; session: string; url: string }
  | { action: 'query'; session: string; statement: SqlStatement }
  | { action: 'transaction'; session: string; statements: SqlStatement[] }
  | { action: 'close'; session: string };

interface Session {
  client: Client;
  channel: BroadcastChannel;
}

const clients = new Map<string, Session>();
const installationSchema = `
  CREATE TABLE IF NOT EXISTS swarm_installation (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    installation_id uuid NOT NULL,
    schema_version integer NOT NULL
  );
`;

const schema = `
  CREATE TABLE IF NOT EXISTS swarm_events (
    seq bigint PRIMARY KEY CHECK (seq BETWEEN 1 AND 9007199254740991),
    event_id text NOT NULL UNIQUE CHECK (event_id <> ''),
    record jsonb NOT NULL CHECK (
      jsonb_typeof(record) = 'object' AND record ?& ARRAY['seq','eventId','type']
      AND (record->>'seq')::bigint = seq AND record->>'eventId' = event_id
    )
  );
  CREATE OR REPLACE FUNCTION swarm_check_event_order() RETURNS trigger
    LANGUAGE plpgsql AS $body$
    BEGIN
      IF NEW.seq < (SELECT max(seq) FROM swarm_events)
         AND NOT EXISTS (SELECT 1 FROM swarm_events WHERE seq = NEW.seq OR event_id = NEW.event_id) THEN
        RAISE EXCEPTION 'Sequência fora de ordem' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END
    $body$;
  CREATE OR REPLACE TRIGGER swarm_events_ordered BEFORE INSERT ON swarm_events
    FOR EACH ROW EXECUTE FUNCTION swarm_check_event_order();
  CREATE UNIQUE INDEX IF NOT EXISTS swarm_event_task_creation
    ON swarm_events ((record->>'taskId'))
    WHERE record->>'type' IN ('TASK_CREATED', 'SUBTASK_CREATED');
  CREATE OR REPLACE FUNCTION swarm_protect_events() RETURNS trigger
    LANGUAGE plpgsql AS $body$
    BEGIN
      RAISE EXCEPTION 'O histórico de eventos é imutável' USING ERRCODE = '55000';
    END
    $body$;
  CREATE OR REPLACE TRIGGER swarm_events_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON swarm_events
    FOR EACH STATEMENT EXECUTE FUNCTION swarm_protect_events();
  CREATE TABLE IF NOT EXISTS swarm_snapshot (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    last_seq bigint NOT NULL CHECK (last_seq BETWEEN 0 AND 9007199254740991),
    state jsonb NOT NULL
  );
  CREATE TABLE IF NOT EXISTS swarm_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    settings jsonb NOT NULL
  );
  REVOKE ALL ON swarm_settings FROM PUBLIC;
  CREATE TABLE IF NOT EXISTS swarm_files (
    task_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('attachment', 'artifact')),
    name text NOT NULL,
    original_name text NOT NULL,
    path text NOT NULL,
    media_type text NOT NULL,
    metadata jsonb NOT NULL CHECK (jsonb_typeof(metadata) = 'object'),
    content bytea NOT NULL,
    PRIMARY KEY (task_id, kind, name),
    UNIQUE (task_id, path)
  );
  CREATE TABLE IF NOT EXISTS swarm_continuity (
    task_id text PRIMARY KEY,
    scope jsonb NOT NULL DEFAULT '[]',
    progress jsonb NOT NULL DEFAULT '[]',
    environment jsonb
  );
`;

// O diagnóstico atravessa a fronteira da thread sem carregar URI, senha, SQL ou dados rejeitados.
function databaseError(error: unknown, stage = 'executar a operação'): Error & { code: string } {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  const safeCode = /^[A-Z0-9_]{2,40}$/.test(code) ? code : 'CONNECTION_ERROR';
  const constraint = error && typeof error === 'object' && 'constraint' in error ? String(error.constraint) : '';
  const reason = /^swarm_[a-z_]{1,55}$/.test(constraint) ? `${safeCode}, ${constraint}` : safeCode;
  return Object.assign(new Error(`Falha no PostgreSQL ao ${stage} (${reason})`), { code: safeCode });
}

async function close(session: string): Promise<void> {
  const entry = clients.get(session);
  if (!entry) return;
  clients.delete(session);
  entry.channel.close();
  await entry.client.end();
}

async function open(session: string, url: string): Promise<string> {
  let client: Client;
  try {
    client = new Client({
      connectionString: url,
      application_name: 'kanban-code-agent',
      options: '-csearch_path=public',
      connectionTimeoutMillis: 5_000,
      statement_timeout: 20_000,
      query_timeout: 24_000,
      keepAlive: true,
    });
  } catch (error) {
    throw databaseError(error, 'configurar a conexão');
  }
  const channel = new BroadcastChannel(session);
  const disconnect = (code: string) => {
    if (!clients.has(session)) return;
    channel.postMessage({ code });
    void close(session).catch(() => {});
  };
  clients.set(session, { client, channel });
  channel.onmessage = ({ data }) => {
    if (data === 'abort') void close(session).catch(() => {});
  };
  client.on('error', (error) => disconnect(databaseError(error).code));
  client.on('end', () => disconnect('CONNECTION_CLOSED'));
  try {
    await client.connect();
    const lock = await client.query<{ owner: boolean | null }>(
      'SELECT pg_try_advisory_lock(1262698839, current_schema()::regnamespace::oid::int) AS owner',
    );
    if (lock.rows[0].owner === null) throw new Error('O schema PostgreSQL configurado não existe ou não está acessível');
    if (!lock.rows[0].owner) throw new Error('O PostgreSQL já possui um escritor ativo neste schema');
    await client.query('SET synchronous_commit = on');
    await client.query('SET transaction_timeout = 25000');
    await client.query('BEGIN');
    await client.query(installationSchema);
    await client.query('INSERT INTO swarm_installation (installation_id, schema_version) VALUES ($1, 1) ON CONFLICT DO NOTHING', [randomUUID()]);
    const { rows } = await client.query<{ installation_id: string; schema_version: number }>(
      'SELECT installation_id, schema_version FROM swarm_installation WHERE singleton',
    );
    if (rows[0].schema_version !== 1) throw new Error('Versão do schema PostgreSQL incompatível');
    await client.query(schema);
    await client.query('COMMIT');
    return rows[0].installation_id;
  } catch (error) {
    await close(session).catch(() => {});
    if (error instanceof Error && !('code' in error) && /^(O schema |O PostgreSQL |Versão do schema )/.test(error.message)) throw error;
    throw databaseError(error, 'abrir a instalação');
  }
}

export async function execute(request: DatabaseRequest): Promise<unknown> {
  if (request.action === 'open') return open(request.session, request.url);
  if (request.action === 'close') return close(request.session);
  const client = clients.get(request.session)?.client;
  if (!client) throw databaseError({ code: 'CONNECTION_CLOSED' });
  try {
    if (request.action === 'query') {
      const { rows } = await client.query(request.statement.text, request.statement.values);
      return rows;
    }
    await client.query('BEGIN');
    try {
      for (const statement of request.statements) await client.query(statement.text, statement.values);
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        await close(request.session).catch(() => {});
        throw databaseError({ code: 'CONNECTION_CLOSED' });
      }
      throw error;
    }
    try {
      await client.query('COMMIT');
    } catch (error) {
      // Uma rejeição explicitamente recebida do servidor (ex.: constraint diferida) identifica o rollback.
      if (error && typeof error === 'object' && 'severity' in error && error.severity === 'ERROR' &&
          'code' in error && error.code !== '40003' && !String(error.code).startsWith('08')) throw error;
      await close(request.session).catch(() => {});
      throw databaseError({ code: 'COMMIT_UNCONFIRMED' }, 'confirmar a transação');
    }
  } catch (error) {
    throw databaseError(error, request.action === 'transaction' ? 'gravar a transação' : 'executar a consulta');
  }
}

runAsWorker(execute);
