import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');

test('database schema has the market, history, bandwidth, sync, and storage tables', () => {
  for (const table of ['coins','market_ticks','current_market','order_book_tops','historical_klines','bandwidth_logs','sync_jobs','storage_clusters']) {
    assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`), `${table} table is declared`);
  }
});

test('market time-series schema has range partitioning and query indexes', () => {
  assert.match(schema, /PARTITION BY RANGE \(event_time\)/);
  assert.match(schema, /PARTITION OF market_ticks DEFAULT/);
  assert.match(schema, /market_ticks_coin_time_idx/);
  assert.match(schema, /market_ticks_time_brin_idx/);
  assert.match(schema, /historical_klines_coin_interval_time_idx/);
  assert.match(schema, /bandwidth_logs_time_direction_idx/);
  assert.match(schema, /sync_jobs_status_updated_idx/);
});

test('schema constraints restrict state/direction and prevent duplicate kline points', () => {
  assert.match(schema, /CHECK \(direction IN \('ingest','egress'\)\)/);
  assert.match(schema, /CHECK \(status IN \('active','queued','paused','completed','failed','cancelled'\)\)/);
  assert.match(schema, /PRIMARY KEY \(coin_id, interval, open_time\)/);
});
