import pg from 'pg';
import tls from 'node:tls';
import { env } from './env.js';

const { Pool } = pg;
const databaseCa = process.env.DATABASE_SSL_CA?.replace(/\\n/g, '\n');
export const pool = env.databaseUrl ? new Pool({
  connectionString: env.databaseUrl,
  ssl: /supabase\.(co|com)/i.test(env.databaseUrl)
    ? { rejectUnauthorized: true, ...(databaseCa ? { ca: [...tls.rootCertificates, databaseCa] } : {}) }
    : undefined,
  max: Number(process.env.PG_POOL_MAX || 5),
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 10_000,
  maxLifetimeSeconds: 60,
}) : null;

export async function query(text, values = []) {
  if (!pool) throw new Error('Database is not configured');
  return pool.query(text, values);
}

export async function withTransaction(work) {
  if (!pool) throw new Error('Database is not configured');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
