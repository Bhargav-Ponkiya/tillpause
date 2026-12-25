import { readFileSync } from 'node:fs';
import pg, { type PoolClient } from 'pg';

export class Db {
  private readonly pool: pg.Pool;
  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 5_000 });
    this.pool.on('error', (error) => console.error(`Database connection lost: ${error.message}`));
  }

  async migrate(): Promise<void> {
    await this.pool.query(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'));
  }

  /** Runs `work` in one transaction: everything it changed is kept, or nothing is. */
  tx<T>(work: (db: PoolClient) => Promise<T>): Promise<T> {
    return this.run('begin', work);
  }

  /** The database itself refuses every change made in `work`. */
  view<T>(work: (db: PoolClient) => Promise<T>): Promise<T> {
    return this.run('begin read only', work);
  }

  private async run<T>(begin: string, work: (db: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query(begin);
      const result = await work(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback').catch((e: Error) => (broken = e));
      throw error;
    } finally {
      client.release(broken);
    }
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}

export type Actor = 'customer' | 'model' | 'rules' | 'manager' | 'workflow' | 'service';

/** Pass the transaction that makes the change, so a change and its audit entry are saved together. */
export async function audit(db: PoolClient, requestId: string | null, actor: Actor, event: string, detail: object = {}): Promise<void> {
  await db.query('insert into audit_log (request_id, actor, event, detail) values ($1, $2, $3, $4)', [requestId, actor, event, detail]);
}
