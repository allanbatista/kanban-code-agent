import { createHash, randomUUID } from 'node:crypto';
import { workerData } from 'node:worker_threads';
import { Client } from 'pg';
import { createSyncFn, runAsWorker } from 'synckit';

// O inspector abre uma conexão independente, inclusive quando o escritor está bloqueado ou morto.
async function inspect(url: string, text: string, values?: unknown[]): Promise<unknown[]> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000, statement_timeout: 10_000 });
  try {
    await client.connect();
    const result = await client.query(text, values);
    return result.rows;
  } finally {
    await client.end();
  }
}

if (workerData?.workerPort && workerData?.sharedBufferView) runAsWorker(inspect);

export function queryTestDatabase<Row>(url: string, text: string, values?: unknown[]): Row[] {
  const run = createSyncFn<typeof inspect>(new URL(import.meta.url), { timeout: 20_000, tsRunner: 'tsx' });
  return run(url, text, values) as Row[];
}

function testDatabaseUrl(): URL {
  const value = process.env.SWARM_DATABASE_URL;
  if (!value) throw new Error('Os testes de persistência exigem SWARM_DATABASE_URL para um PostgreSQL real');
  return new URL(value);
}

export function createTestDatabaseUrl(installation: string = randomUUID()): string {
  const url = testDatabaseUrl();
  const schema = 'kca_test_' + createHash('sha256').update(installation).digest('hex').slice(0, 28);
  queryTestDatabase(url.href, `CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  const options = url.searchParams.get('options');
  url.searchParams.set('options', [options, `-csearch_path=${schema}`].filter(Boolean).join(' '));
  return url.href;
}

export function dropTestDatabase(url: string): void {
  const options = new URL(url).searchParams.get('options');
  const schema = options?.match(/(?:^| )-csearch_path=(kca_test_[a-f0-9]{28})$/)?.[1];
  if (!schema) throw new Error('A limpeza exige um schema exclusivo criado pela fixture PostgreSQL');
  queryTestDatabase(url, `DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
}
