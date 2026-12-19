import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';

const schemaPath = fileURLToPath(new URL('./schema.sql', import.meta.url));

export async function migrate() {
  const schema = await readFile(schemaPath, 'utf8');
  await pool.query(schema);
  console.info('[postgres] schema is ready');
}

export async function upsertCoins(symbolRows) {
  if (!symbolRows.length) return new Map();
  const symbols = symbolRows.map(row => row.symbol);
  const bases = symbolRows.map(row => row.baseAsset);
  const quotes = symbolRows.map(row => row.quoteAsset);
  const names = symbolRows.map(row => row.displayName || row.baseAsset);
  const exchangeStatuses = symbolRows.map(row => row.exchangeStatus || null);
  const metadata = symbolRows.map(row => JSON.stringify(row.metadata || {}));
  await pool.query(`
    INSERT INTO coins (symbol, base_asset, quote_asset, display_name, binance_status, metadata)
    SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::jsonb[])
    ON CONFLICT (symbol) DO UPDATE SET
      base_asset = EXCLUDED.base_asset,
      quote_asset = EXCLUDED.quote_asset,
      display_name = EXCLUDED.display_name,
      binance_status = EXCLUDED.binance_status,
      metadata = EXCLUDED.metadata,
      updated_at = now()
  `, [symbols, bases, quotes, names, exchangeStatuses, metadata]);
  const rows = await pool.query('SELECT id, symbol FROM coins WHERE symbol = ANY($1::text[])', [symbols]);
  return new Map(rows.rows.map(row => [row.symbol, Number(row.id)]));
}
