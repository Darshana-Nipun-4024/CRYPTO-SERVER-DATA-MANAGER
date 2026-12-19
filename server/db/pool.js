import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;
if (!config.databaseUrl) {
  throw new Error('DATABASE_URL is required. Copy .env.example to .env and configure PostgreSQL.');
}

export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: Number(process.env.PG_POOL_MAX || 15),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  query_timeout: 15000,
  ssl: config.pgSsl ? { rejectUnauthorized: config.pgSslRejectUnauthorized } : undefined,
  application_name: 'crypto-server-data-manager'
});

pool.on('error', error => {
  console.error('[postgres] idle client error:', error.message);
});

export async function checkDatabase() {
  const result = await pool.query('SELECT 1 AS ok');
  return result.rows[0]?.ok === 1;
}
