import { createClient } from 'redis';
import { config } from '../config.js';

const KEY_PREFIX = 'csdm:market:v1:';
let client = null;
let state = config.redisUrl ? 'connecting' : 'disabled';
let lastError = null;

function keyFor(symbol, segment = 'ticker') {
  return `${KEY_PREFIX}${String(symbol).toUpperCase()}:${segment}`;
}

function readyClient() {
  return client?.isReady ? client : null;
}

export async function startPriceCache() {
  if (!config.redisUrl) {
    state = 'disabled';
    console.info('[redis] REDIS_URL is unset; market reads use PostgreSQL fallback');
    return;
  }
  if (client) return;

  client = createClient({
    url: config.redisUrl,
    socket: {
      connectTimeout: 3000,
      reconnectStrategy: retries => Math.min(1000 * 2 ** Math.min(retries, 5), 30000)
    }
  });
  client.on('error', error => {
    lastError = error.message;
    state = 'degraded';
    console.warn('[redis] cache connection error:', error.message);
  });
  client.on('ready', () => {
    state = 'ready';
    lastError = null;
    console.info('[redis] market price cache ready');
  });
  client.on('reconnecting', () => { state = 'reconnecting'; });
  client.on('end', () => { state = 'disconnected'; });

  void client.connect().catch(error => {
    state = 'degraded';
    lastError = error.message;
    console.warn('[redis] initial connection failed; PostgreSQL fallback remains active:', error.message);
  });
}

export async function cacheMarketFields(symbol, fields) {
  const redis = readyClient();
  if (!redis || !symbol || !fields) return false;
  const bookNames = new Set(['bidPrice','bidQuantity','askPrice','askQuantity','bookEventTime']);
  const clean = entries => Object.fromEntries(entries
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([field, value]) => [field, String(value)]));
  const tickerValues = clean(Object.entries(fields).filter(([field]) => !bookNames.has(field)));
  const bookValues = clean(Object.entries(fields).filter(([field]) => bookNames.has(field)));
  if (!Object.keys(tickerValues).length && !Object.keys(bookValues).length) return false;

  try {
    const transaction = redis.multi();
    for (const [segment, values] of [['ticker',tickerValues],['book',bookValues]]) {
      if (!Object.keys(values).length) continue;
      const key = keyFor(symbol, segment);
      transaction.hSet(key, values).expire(key, config.marketCacheTtlSeconds);
    }
    await transaction.exec();
    return true;
  } catch (error) {
    lastError = error.message;
    state = 'degraded';
    return false;
  }
}

export async function getCachedMarketSnapshots(symbols) {
  const redis = readyClient();
  const uniqueSymbols = [...new Set((symbols || []).map(symbol => String(symbol).toUpperCase()).filter(Boolean))];
  if (!redis || !uniqueSymbols.length) return new Map();

  try {
    const transaction = redis.multi();
    uniqueSymbols.forEach(symbol => transaction.hGetAll(keyFor(symbol, 'ticker')).hGetAll(keyFor(symbol, 'book')));
    const results = await transaction.exec();
    return new Map(uniqueSymbols.flatMap((symbol, index) => {
      const fields = { ...(results[index * 2] || {}), ...(results[index * 2 + 1] || {}) };
      return Object.keys(fields).length ? [[symbol, fields]] : [];
    }));
  } catch (error) {
    lastError = error.message;
    state = 'degraded';
    return new Map();
  }
}

export function getPriceCacheHealth() {
  return {
    enabled: Boolean(config.redisUrl),
    connection: state,
    ttlSeconds: config.marketCacheTtlSeconds,
    lastError: lastError ? 'Redis is unavailable; using PostgreSQL fallback' : null
  };
}

export async function stopPriceCache() {
  const redis = client;
  client = null;
  if (!redis) return;
  try {
    if (redis.isReady) await redis.quit();
    else redis.destroy();
  } catch {
    redis.destroy();
  }
  state = config.redisUrl ? 'disconnected' : 'disabled';
}
