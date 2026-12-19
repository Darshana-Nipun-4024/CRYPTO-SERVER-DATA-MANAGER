import { Router } from 'express';
import { pool } from '../db/pool.js';
import { config } from '../config.js';
import { getBinanceHealth } from '../services/binance.js';
import { getMarketSnapshot, getStoreHealth } from '../services/market-store.js';
import { cacheMarketFields, getCachedMarketSnapshots, getPriceCacheHealth } from '../services/price-cache.js';

export const api = Router();
const validSymbol = /^[A-Z0-9]{3,24}$/;
const validIntervals = new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','12h','1d']);
const validBuckets = new Map([['1m',60],['5m',300],['15m',900],['1h',3600],['6h',21600],['1d',86400]]);
const validWindows = new Map([['1h',3600],['6h',21600],['24h',86400],['7d',604800],['30d',2592000]]);
const sendError = (res, status, code, message) => res.status(status).json({ error: { code, message } });
const marketFields = row => ({
  lastPrice: row.lastPrice, priceChangePercent: row.priceChangePercent, quoteVolume: row.quoteVolume,
  tradeCount: row.tradeCount, eventTime: row.eventTime, updatedAt: row.updatedAt,
  bidPrice: row.bidPrice, bidQuantity: row.bidQuantity, askPrice: row.askPrice,
  askQuantity: row.askQuantity, bookEventTime: row.bookEventTime
});

api.get('/health', async (req, res) => {
  let database = false;
  try { await pool.query('SELECT 1'); database = true; } catch {}
  const binance = getBinanceHealth();
  const cache = getPriceCacheHealth();
  res.status(database ? 200 : 503).json({ status: database ? 'ok' : 'degraded', database, binance, cache, timestamp: new Date().toISOString() });
});

api.get('/coins', async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const cacheHealth = getPriceCacheHealth();
    if (cacheHealth.connection !== 'ready') {
      const result = await pool.query(`
        SELECT c.symbol, c.base_asset AS "baseAsset", c.quote_asset AS "quoteAsset", c.display_name AS "displayName",
          c.status, c.binance_status AS "exchangeStatus", c.metadata,
          m.last_price AS "lastPrice", m.price_change_pct AS "priceChangePercent", m.quote_volume AS "quoteVolume",
          m.trade_count AS "tradeCount", m.event_time AS "eventTime", m.updated_at AS "updatedAt",
          b.bid_price AS "bidPrice", b.bid_quantity AS "bidQuantity", b.ask_price AS "askPrice",
          b.ask_quantity AS "askQuantity", b.event_time AS "bookEventTime"
        FROM coins c LEFT JOIN current_market m ON m.coin_id = c.id
        LEFT JOIN order_book_tops b ON b.coin_id = c.id
        WHERE ($1::text IS NULL OR c.status = $1) ORDER BY c.symbol
      `, [status]);
      res.json({ data: result.rows, binance: getBinanceHealth(), cache: cacheHealth, timestamp: new Date().toISOString() });
      return;
    }
    const coinsResult = await pool.query(`
      SELECT symbol, base_asset AS "baseAsset", quote_asset AS "quoteAsset", display_name AS "displayName",
        status, binance_status AS "exchangeStatus", metadata
      FROM coins WHERE ($1::text IS NULL OR status = $1) ORDER BY symbol
    `, [status]);
    const symbols = coinsResult.rows.map(row => row.symbol);
    const cached = await getCachedMarketSnapshots(symbols);
    const missing = symbols.filter(symbol => {
      const fields = cached.get(symbol);
      return !fields?.lastPrice || !fields?.bidPrice;
    });
    const fallback = new Map();
    if (missing.length) {
      const result = await pool.query(`
        SELECT c.symbol, m.last_price AS "lastPrice", m.price_change_pct AS "priceChangePercent",
          m.quote_volume AS "quoteVolume", m.trade_count AS "tradeCount", m.event_time AS "eventTime",
          m.updated_at AS "updatedAt", b.bid_price AS "bidPrice", b.bid_quantity AS "bidQuantity",
          b.ask_price AS "askPrice", b.ask_quantity AS "askQuantity", b.event_time AS "bookEventTime"
        FROM coins c LEFT JOIN current_market m ON m.coin_id = c.id
        LEFT JOIN order_book_tops b ON b.coin_id = c.id WHERE c.symbol = ANY($1::text[])
      `, [missing]);
      for (const row of result.rows) {
        fallback.set(row.symbol, marketFields(row));
        void cacheMarketFields(row.symbol, marketFields(row));
      }
    }
    const data = coinsResult.rows.map(coin => ({
      ...coin,
      ...fallback.get(coin.symbol),
      ...cached.get(coin.symbol)
    }));
    res.json({ data, binance: getBinanceHealth(), cache: cacheHealth, timestamp: new Date().toISOString() });
  } catch (error) { next(error); }
});

api.get('/market/:symbol', async (req, res, next) => {
  const symbol = String(req.params.symbol).toUpperCase();
  if (!validSymbol.test(symbol)) return sendError(res, 400, 'INVALID_SYMBOL', 'Symbol format is invalid.');
  try {
    const cached = (await getCachedMarketSnapshots([symbol])).get(symbol);
    if (getPriceCacheHealth().connection === 'ready' && cached?.lastPrice && cached?.bidPrice) {
      const coin = await pool.query(`SELECT symbol, status, binance_status AS "exchangeStatus" FROM coins WHERE symbol = $1`, [symbol]);
      if (!coin.rowCount) return sendError(res, 404, 'COIN_NOT_FOUND', `No market is configured for ${symbol}.`);
      res.json({ data: { ...coin.rows[0], ...cached } });
      return;
    }
    const result = await pool.query(`
      SELECT c.symbol, c.status, c.binance_status AS "exchangeStatus",
        m.last_price AS "lastPrice", m.price_change_pct AS "priceChangePercent", m.quote_volume AS "quoteVolume",
        m.trade_count AS "tradeCount", m.event_time AS "eventTime", m.updated_at AS "updatedAt",
        b.bid_price AS "bidPrice", b.bid_quantity AS "bidQuantity", b.ask_price AS "askPrice",
        b.ask_quantity AS "askQuantity", b.event_time AS "bookEventTime"
      FROM coins c LEFT JOIN current_market m ON m.coin_id = c.id LEFT JOIN order_book_tops b ON b.coin_id = c.id
      WHERE c.symbol = $1
    `, [symbol]);
    if (!result.rowCount) return sendError(res, 404, 'COIN_NOT_FOUND', `No market is configured for ${symbol}.`);
    void cacheMarketFields(symbol, marketFields(result.rows[0]));
    res.json({ data: result.rows[0] });
  } catch (error) { next(error); }
});

api.get('/market/:symbol/history', async (req, res, next) => {
  const symbol = String(req.params.symbol).toUpperCase();
  const interval = String(req.query.interval || '1m');
  const limit = Math.min(1000, Math.max(1, Number.parseInt(req.query.limit, 10) || 200));
  if (!validSymbol.test(symbol)) return sendError(res, 400, 'INVALID_SYMBOL', 'Symbol format is invalid.');
  if (!validIntervals.has(interval)) return sendError(res, 400, 'INVALID_INTERVAL', `Allowed intervals: ${[...validIntervals].join(', ')}.`);
  const from = parseDate(req.query.from), to = parseDate(req.query.to);
  if ((req.query.from && !from) || (req.query.to && !to)) return sendError(res, 400, 'INVALID_DATE', 'from and to must be valid ISO-compatible dates.');
  if (from && to && new Date(from) > new Date(to)) return sendError(res, 400, 'INVALID_DATE_RANGE', 'from must be earlier than or equal to to.');
  try {
    const result = await pool.query(`
      SELECT c.symbol, k.interval, k.open_time AS "openTime", k.close_time AS "closeTime",
        k.open, k.high, k.low, k.close, k.volume, k.quote_volume AS "quoteVolume", k.trade_count AS "tradeCount"
      FROM historical_klines k JOIN coins c ON c.id = k.coin_id
      WHERE c.symbol = $1 AND k.interval = $2
        AND ($3::timestamptz IS NULL OR k.open_time >= $3)
        AND ($4::timestamptz IS NULL OR k.open_time <= $4)
      ORDER BY k.open_time DESC LIMIT $5
    `, [symbol, interval, from, to, limit]);
    res.json({ data: result.rows.reverse(), interval, limit });
  } catch (error) { next(error); }
});

api.get('/streams', async (req, res, next) => {
  try {
    const snapshot = getMarketSnapshot();
    const result = await pool.query(`SELECT symbol, status FROM coins WHERE status = 'active' ORDER BY symbol`);
    res.json({ activeStreams: result.rows.map(row => row.symbol), markets: snapshot.markets, orderBooks: snapshot.orderBooks, binance: getBinanceHealth(), cache: getPriceCacheHealth(), websocketClients: getStoreHealth().websocketClients });
  } catch (error) { next(error); }
});

api.get('/storage/metrics', async (req, res, next) => {
  try {
    const [database, activity, stats, relations] = await Promise.all([
      pool.query(`SELECT current_database() AS name, pg_database_size(current_database())::text AS "usedBytes"`),
      pool.query(`SELECT count(*) FILTER (WHERE state = 'active')::int AS "activeConnections", count(*)::int AS "totalConnections" FROM pg_stat_activity WHERE datname = current_database()`),
      pool.query(`SELECT xact_commit::text AS "committedTransactions", blks_read::text AS "blocksRead", blks_hit::text AS "blocksHit", deadlocks::text AS deadlocks FROM pg_stat_database WHERE datname = current_database()`),
      pool.query(`SELECT relname AS table, pg_total_relation_size(relid)::text AS "bytes" FROM pg_catalog.pg_statio_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 10`)
    ]);
    const usedBytes = Number(database.rows[0].usedBytes);
    const maxConnectionsResult = await pool.query(`SELECT setting::int AS value FROM pg_settings WHERE name = 'max_connections'`);
    const maxConnections = maxConnectionsResult.rows[0]?.value || 0;
    const activeConnections = activity.rows[0].activeConnections;
    const limitBytes = config.storageLimitBytes || null;
    res.json({
      database: { name: database.rows[0].name, usedBytes, usedHuman: formatBytes(usedBytes), capacityBytes: limitBytes, utilizationPct: limitBytes ? Number((usedBytes / limitBytes * 100).toFixed(2)) : null },
      clusterLoad: { activeConnections, totalConnections: activity.rows[0].totalConnections, maxConnections, connectionUtilizationPct: maxConnections ? Number((activity.rows[0].totalConnections / maxConnections * 100).toFixed(2)) : null },
      postgres: stats.rows[0], largestTables: relations.rows.map(row => ({ ...row, bytes: Number(row.bytes) })),
      ingestion: getStoreHealth(), timestamp: new Date().toISOString()
    });
  } catch (error) { next(error); }
});

api.get('/sync/jobs', async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const result = await pool.query(`SELECT id, symbol, job_type AS "jobType", target, status, progress, bytes_total AS "bytesTotal", bytes_processed AS "bytesProcessed", error, created_at AS "createdAt", started_at AS "startedAt", updated_at AS "updatedAt" FROM sync_jobs WHERE ($1::text IS NULL OR status = $1) ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'queued' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END, created_at DESC LIMIT 500`, [status]);
    const counts = await pool.query(`SELECT count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status = 'queued')::int AS queued, count(*) FILTER (WHERE status = 'paused')::int AS paused, count(*) FILTER (WHERE status = 'completed')::int AS completed FROM sync_jobs`);
    res.json({ data: result.rows, counts: counts.rows[0] });
  } catch (error) { next(error); }
});

api.post('/sync/jobs', async (req, res, next) => {
  const body = req.body || {};
  const symbol = String(body.symbol || '').toUpperCase();
  const jobType = String(body.jobType || '').trim();
  const target = String(body.target || 'primary').trim();
  const bytesTotal = body.bytesTotal === undefined ? 0 : Number(body.bytesTotal);
  if (!validSymbol.test(symbol) || !jobType || jobType.length > 80 || target.length > 80 || !Number.isSafeInteger(bytesTotal) || bytesTotal < 0) return sendError(res, 400, 'INVALID_JOB', 'Provide a valid symbol, jobType (max 80 chars), target (max 80 chars), and non-negative integer bytesTotal.');
  try {
    const result = await pool.query(`INSERT INTO sync_jobs (symbol, job_type, target, status, bytes_total) SELECT symbol, $2, $3, 'queued', $4 FROM coins WHERE symbol = $1 AND status = 'active' RETURNING id, symbol, job_type AS "jobType", target, status, progress, created_at AS "createdAt"`, [symbol, jobType, target, bytesTotal]);
    if (!result.rowCount) return sendError(res, 404, 'COIN_NOT_FOUND', 'Coin is not configured or is not active.');
    res.status(201).json({ data: result.rows[0] });
  } catch (error) { next(error); }
});

api.patch('/sync/jobs/:id', async (req, res, next) => {
  const body = req.body || {};
  const id = Number.parseInt(req.params.id, 10);
  const allowed = new Set(['active','queued','paused','completed','failed','cancelled']);
  const status = String(body.status || '');
  if (!Number.isSafeInteger(id) || id < 1) return sendError(res, 400, 'INVALID_JOB_ID', 'Job ID must be a positive integer.');
  if (!allowed.has(status)) return sendError(res, 400, 'INVALID_STATUS', `Status must be one of: ${[...allowed].join(', ')}.`);
  const progress = body.progress === undefined ? null : Number(body.progress);
  const bytesProcessed = body.bytesProcessed === undefined ? null : Number(body.bytesProcessed);
  if ((progress !== null && (!Number.isFinite(progress) || progress < 0 || progress > 100)) || (bytesProcessed !== null && (!Number.isSafeInteger(bytesProcessed) || bytesProcessed < 0))) return sendError(res, 400, 'INVALID_PROGRESS', 'Progress must be 0–100 and bytesProcessed a non-negative integer.');
  try {
    const result = await pool.query(`UPDATE sync_jobs SET status = $2, progress = COALESCE($3, progress), bytes_processed = COALESCE($4, bytes_processed), error = CASE WHEN $2 = 'failed' THEN LEFT($5, 1000) ELSE NULL END, started_at = CASE WHEN $2 = 'active' AND started_at IS NULL THEN now() ELSE started_at END, completed_at = CASE WHEN $2 IN ('completed','failed','cancelled') THEN now() ELSE NULL END, updated_at = now() WHERE id = $1 RETURNING id, symbol, job_type AS "jobType", target, status, progress, bytes_total AS "bytesTotal", bytes_processed AS "bytesProcessed", error, created_at AS "createdAt", started_at AS "startedAt", completed_at AS "completedAt", updated_at AS "updatedAt"`, [id, status, progress, bytesProcessed, String(body.error || '')]);
    if (!result.rowCount) return sendError(res, 404, 'JOB_NOT_FOUND', 'Sync job does not exist.');
    res.json({ data: result.rows[0] });
  } catch (error) { next(error); }
});

api.get('/metrics/throughput', async (req, res, next) => {
  const window = String(req.query.window || '24h');
  const bucket = String(req.query.bucket || (window === '7d' || window === '30d' ? '1h' : '5m'));
  const windowSecs = validWindows.get(window), bucketSecs = validBuckets.get(bucket);
  if (!windowSecs) return sendError(res, 400, 'INVALID_WINDOW', `Allowed windows: ${[...validWindows.keys()].join(', ')}.`);
  if (!bucketSecs) return sendError(res, 400, 'INVALID_BUCKET', `Allowed buckets: ${[...validBuckets.keys()].join(', ')}.`);
  try {
    const result = await pool.query(`
      SELECT to_timestamp(floor(extract(epoch FROM recorded_at) / $1) * $1) AS time,
        direction, sum(bytes)::bigint AS bytes, sum(event_count)::bigint AS events,
        round(sum(bytes) * 8.0 / $1, 2) AS bits_per_second
      FROM bandwidth_logs
      WHERE recorded_at >= now() - ($2 * interval '1 second')
      GROUP BY floor(extract(epoch FROM recorded_at) / $1), direction
      ORDER BY time ASC, direction
    `, [bucketSecs, windowSecs]);
    res.json({ window, bucket, data: result.rows, unit: 'bits/s', timestamp: new Date().toISOString() });
  } catch (error) { next(error); }
});

api.get('/metrics/summary', async (req, res, next) => {
  try {
    const result = await pool.query(`
      SELECT (SELECT count(*)::int FROM coins WHERE status = 'active') AS "activeCoins",
        (SELECT count(*)::int FROM current_market WHERE event_time > now() - interval '2 minutes') AS "marketsUpdating",
        (SELECT count(*)::int FROM sync_jobs WHERE status = 'active') AS "activeJobs",
        (SELECT count(*)::int FROM sync_jobs WHERE status = 'queued') AS "queuedJobs",
        (SELECT count(*)::int FROM sync_jobs WHERE status = 'paused') AS "pausedJobs",
        (SELECT count(*)::int FROM sync_jobs WHERE status = 'completed' AND completed_at > now() - interval '24 hours') AS "completedJobs24h"
    `);
    res.json({ ...result.rows[0], binance: getBinanceHealth(), timestamp: new Date().toISOString() });
  } catch (error) { next(error); }
});

function parseDate(value) {
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return null;
  const units = ['B','KB','MB','GB','TB','PB'];
  let value = bytes, index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value.toFixed(index ? 2 : 0)} ${units[index]}`;
}
