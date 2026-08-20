import pg from 'pg';
import { config } from '../config.js';

/**
 * Postgres connection pool and small query helpers.
 *
 * Every sync takes a Postgres advisory lock keyed by its id, which gives
 * mutual exclusion across Cloud Run instances without a separate lock service.
 */

let pool: pg.Pool | null = null;

export function db(): pg.Pool {
  if (!pool) {
    const settings = config();
    pool = new pg.Pool({
      connectionString: settings.DATABASE_URL,
      ssl: settings.DATABASE_SSL === 'require' ? { rejectUnauthorized: false } : false,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }
  return pool;
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export async function query<T extends pg.QueryResultRow>(
  text: string,
  params: readonly unknown[] = [],
): Promise<T[]> {
  const result = await db().query<T>(text, params as unknown[]);
  return result.rows;
}

export async function queryOne<T extends pg.QueryResultRow>(
  text: string,
  params: readonly unknown[] = [],
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs `fn` while holding an advisory lock for the sync, or returns null if
 * another instance already holds it. Session-scoped, so the lock is released
 * even if the process dies with the connection.
 */
export async function withSyncLock<T>(syncId: string, fn: () => Promise<T>): Promise<T | null> {
  const client = await db().connect();
  try {
    const acquired = await client.query<{ locked: boolean }>(
      'select pg_try_advisory_lock(hashtext($1)) as locked',
      [syncId],
    );
    if (!acquired.rows[0]?.locked) return null;

    try {
      return await fn();
    } finally {
      await client.query('select pg_advisory_unlock(hashtext($1))', [syncId]);
    }
  } finally {
    client.release();
  }
}
