import { pool } from '../db/pool.js';
import { config } from '../config.js';

let ingestBytes = 0, ingestEvents = 0, egressBytes = 0, egressEvents = 0;
let timer;

export function recordIngest(bytes, events = 1) {
  ingestBytes += Math.max(0, Number(bytes) || 0);
  ingestEvents += Math.max(0, Number(events) || 0);
}

export function recordEgress(bytes) {
  egressBytes += Math.max(0, Number(bytes) || 0);
  egressEvents += 1;
}

export async function flushBandwidth() {
  const rows = [];
  if (ingestEvents || ingestBytes) rows.push(['ingest', ingestBytes, ingestEvents]);
  if (egressEvents || egressBytes) rows.push(['egress', egressBytes, egressEvents]);
  ingestBytes = ingestEvents = egressBytes = egressEvents = 0;
  if (!rows.length) return;
  try {
    await pool.query(`
      INSERT INTO bandwidth_logs (direction, bytes, event_count)
      SELECT * FROM UNNEST($1::text[], $2::bigint[], $3::bigint[])
    `, [rows.map(row => row[0]), rows.map(row => row[1]), rows.map(row => row[2])]);
  } catch (error) {
    console.error('[bandwidth] could not persist interval:', error.message);
  }
}

export function startBandwidthLogger() {
  timer = setInterval(flushBandwidth, config.bandwidthIntervalMs);
  timer.unref?.();
}

export async function stopBandwidthLogger() {
  if (timer) clearInterval(timer);
  await flushBandwidth();
}
