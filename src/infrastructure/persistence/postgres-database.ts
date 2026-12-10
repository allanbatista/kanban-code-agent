import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { BroadcastChannel } from 'node:worker_threads';
import { createSyncFn, IMPORT_FLAG_SUPPORTED } from 'synckit';
import type { DatabaseRequest, execute, SqlStatement } from './postgres-session.js';

export type { SqlStatement } from './postgres-session.js';

/** A sessão que detém o lock é também a que confirma todas as escritas da instalação. */
export class PostgresDatabase {
  readonly installationId: string;
  private readonly call = createSyncFn<typeof execute>(new URL('./postgres-session.js', import.meta.url), {
    timeout: 30_000,
    ...(new URL(import.meta.url).pathname.endsWith('.ts') && {
      tsRunner: 'tsx',
      execArgv: [IMPORT_FLAG_SUPPORTED ? '--import' : '--loader', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href],
    }),
  });
  private readonly session = randomUUID();
  private readonly channel = new BroadcastChannel(this.session);
  private readonly listeners = new Set<(error: Error) => void>();
  private failure?: Error;
  private closed = false;

  constructor(url: string) {
    this.channel.unref();
    this.channel.onmessage = ({ data }) => {
      this.invalidate(new Error(`A sessão PostgreSQL foi encerrada (${data.code})`));
    };
    try {
      if (!url || !/^postgres(?:ql)?:\/\//i.test(url)) throw new Error('Configure uma URL de conexão PostgreSQL válida');
      this.installationId = this.call({ action: 'open', session: this.session, url }) as string;
    } catch (error) {
      this.channel.postMessage('abort');
      this.channel.close();
      throw error;
    }
  }

  onFailure(listener: (error: Error) => void): () => void {
    if (this.failure) {
      listener(this.failure);
      return () => {};
    }
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private invalidate(error: Error): void {
    if (this.closed || this.failure) return;
    this.failure = error;
    this.channel.postMessage('abort');
    queueMicrotask(() => {
      for (const listener of this.listeners) listener(error);
    });
  }

  private dispatch(request: DatabaseRequest): unknown {
    if (this.failure) throw this.failure;
    if (this.closed) throw new Error('Sessão PostgreSQL encerrada');
    try {
      return this.call(request);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      if (!/^[A-Z0-9]{5}$/.test(code) || /^(08|57P|40003$)/.test(code)) {
        this.invalidate(error instanceof Error ? error : new Error('Falha de comunicação com o PostgreSQL'));
      }
      throw error;
    }
  }

  query<Row>(text: string, values?: unknown[]): Row[] {
    return this.dispatch({ action: 'query', session: this.session, statement: { text, values } }) as Row[];
  }

  transaction(statements: SqlStatement[]): void {
    this.dispatch({ action: 'transaction', session: this.session, statements });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    this.channel.close();
    this.call({ action: 'close', session: this.session });
  }
}
