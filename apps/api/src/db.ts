/** Single Postgres pool for the api process. Parameterized queries only. No ORM. */
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  // eslint-disable-next-line no-console
  console.warn('[api] DATABASE_URL not set — DB queries will fail');
}

/** Supabase + remote managed pg services require TLS; localhost does not. */
const isRemote = !!url && !/(?:localhost|127\.0\.0\.1)/.test(url);

export const pool = new pg.Pool({
  connectionString: url,
  ssl: isRemote ? { rejectUnauthorized: false } : false,
  max: 10,
  idleTimeoutMillis: 30_000,
});

export async function withTx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
