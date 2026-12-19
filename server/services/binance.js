import WebSocket from 'ws';
import { config } from '../config.js';
import { upsertCoins } from '../db/migrate.js';
import { pool } from '../db/pool.js';
import { acceptBook, acceptTicker, getCoinId, setCoinIds } from './market-store.js';
import { recordIngest } from './bandwidth.js';

let socket;
let stopped = false;
let reconnectTimer;
let reconnectAttempt = 0;
let klinesTimer;
let coinBySymbol = new Map();
let lastRequestAt = 0;
let retryAfterUntil = 0;
let connectionState = 'stopped';
let lastError = null;
let lastConnectedAt = null;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const getBaseQuote = symbol => {
  const quote = ['USDT','USDC','FDUSD','BTC','ETH','BNB','TRY','EUR','GBP','BRL','AUD','JPY','TUSD','USDP','DAI'].find(x => symbol.endsWith(x) && symbol.length > x.length);
  if (!quote) throw new Error(`Unsupported quote suffix in configured symbol ${symbol}`);
  return { baseAsset: symbol.slice(0, -quote.length), quoteAsset: quote };
};

async function binanceFetch(path, { params = {}, attempts = 4 } = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const waitForRateLimit = Math.max(0, retryAfterUntil - Date.now());
    const pace = Math.max(0, 120 - (Date.now() - lastRequestAt));
    if (waitForRateLimit || pace) await pause(Math.max(waitForRateLimit, pace));
    const url = new URL(path, config.binanceRestUrl);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    lastRequestAt = Date.now();
    try {
      const response = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
      clearTimeout(timeout);
      if (response.ok) return await response.json();
      const body = await response.text().catch(() => '');
      if (response.status === 418 || response.status === 429) {
        const seconds = Number(response.headers.get('retry-after'));
        retryAfterUntil = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Math.min(60000, 1000 * 2 ** attempt));
        lastError = new Error(`Binance rate limit HTTP ${response.status}; retry delayed`);
      } else if (response.status >= 500 && attempt < attempts - 1) {
        lastError = new Error(`Binance server error HTTP ${response.status}`);
      } else {
        const error = new Error(`Binance request failed HTTP ${response.status}: ${body.slice(0, 180)}`);
        error.retryable = response.status >= 500;
        throw error;
      }
    } catch (error) {
      clearTimeout(timeout);
      lastError = error;
      if (error.retryable === false || attempt === attempts - 1) break;
    }
    await pause(Math.min(30000, Math.max(retryAfterUntil - Date.now(), 500 * 2 ** attempt)));
  }
  throw lastError || new Error('Binance request failed');
}

async function loadExchangeInfo() {
  const symbols = await binanceFetch('/api/v3/exchangeInfo', { params: { symbols: JSON.stringify(config.symbols) } });
  const desired = new Set(config.symbols);
  const rows = (symbols.symbols || []).filter(item => desired.has(item.symbol)).map(item => ({
    symbol: item.symbol,
    baseAsset: item.baseAsset,
    quoteAsset: item.quoteAsset,
    displayName: `${item.baseAsset}/${item.quoteAsset}`,
    exchangeStatus: item.status,
    metadata: {
      permissions: item.permissions || [],
      baseAssetPrecision: item.baseAssetPrecision,
      quoteAssetPrecision: item.quoteAssetPrecision,
      filters: (item.filters || []).filter(filter => ['PRICE_FILTER','LOT_SIZE','MIN_NOTIONAL','NOTIONAL'].includes(filter.filterType))
    }
  }));
  const found = new Set(rows.map(row => row.symbol));
  const missing = config.symbols.filter(symbol => !found.has(symbol));
  if (missing.length) console.warn(`[binance] symbols not listed by exchangeInfo and skipped: ${missing.join(', ')}`);
  if (!rows.length) throw new Error('None of BINANCE_SYMBOLS are available on Binance spot');
  coinBySymbol = new Map(rows.map(row => [row.symbol, row]));
  const ids = await upsertCoins(rows);
  setCoinIds(ids);
  console.info(`[binance] loaded metadata for ${rows.length} symbols`);
  return rows;
}

async function saveKlines(symbol, rows, interval = '1m') {
  if (!rows.length) return;
  const id = getCoinId(symbol);
  if (!id) return;
  await pool.query(`
    INSERT INTO historical_klines
      (coin_id, interval, open_time, close_time, open, high, low, close, volume, quote_volume, trade_count, taker_buy_base_volume, taker_buy_quote_volume)
    SELECT * FROM UNNEST(
      $1::bigint[], $2::text[], $3::timestamptz[], $4::timestamptz[], $5::numeric[], $6::numeric[],
      $7::numeric[], $8::numeric[], $9::numeric[], $10::numeric[], $11::bigint[], $12::numeric[], $13::numeric[]
    )
    ON CONFLICT (coin_id, interval, open_time) DO UPDATE SET
      close_time = EXCLUDED.close_time, open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
      close = EXCLUDED.close, volume = EXCLUDED.volume, quote_volume = EXCLUDED.quote_volume,
      trade_count = EXCLUDED.trade_count, taker_buy_base_volume = EXCLUDED.taker_buy_base_volume,
      taker_buy_quote_volume = EXCLUDED.taker_buy_quote_volume
  `, [
    rows.map(() => id), rows.map(() => interval), rows.map(row => new Date(row[0]).toISOString()), rows.map(row => new Date(row[6]).toISOString()),
    rows.map(row => row[1]), rows.map(row => row[2]), rows.map(row => row[3]), rows.map(row => row[4]),
    rows.map(row => row[5]), rows.map(row => row[7]), rows.map(row => row[8]), rows.map(row => row[9]), rows.map(row => row[10])
  ]);
}

async function syncHistorical({ initial = false } = {}) {
  for (const symbol of coinBySymbol.keys()) {
    if (stopped) return;
    try {
      const rows = await binanceFetch('/api/v3/klines', { params: { symbol, interval: '1m', limit: initial ? 120 : 2 } });
      recordIngest(Buffer.byteLength(JSON.stringify(rows)), rows.length);
      await saveKlines(symbol, rows);
    } catch (error) {
      console.error(`[binance] kline sync failed for ${symbol}:`, error.message);
      if (/rate limit/i.test(error.message)) break;
    }
  }
}

function connectStream() {
  if (stopped || !coinBySymbol.size) return;
  const streams = [...coinBySymbol.keys()].flatMap(symbol => [`${symbol.toLowerCase()}@ticker`, `${symbol.toLowerCase()}@bookTicker`]).join('/');
  const url = `${config.binanceWsUrl}?streams=${streams}`;
  socket = new WebSocket(url, { handshakeTimeout: 12000, perMessageDeflate: false });
  socket.on('open', () => {
    reconnectAttempt = 0;
    connectionState = 'connected';
    lastError = null;
    lastConnectedAt = new Date().toISOString();
    console.info(`[binance] websocket connected (${coinBySymbol.size} markets)`);
  });
  socket.on('message', (raw, isBinary) => {
    if (isBinary) return;
    const bytes = Buffer.byteLength(raw);
    try {
      const message = JSON.parse(raw.toString());
      const data = message.data || message;
      const symbol = String(data.s || '').toUpperCase();
      if (!coinBySymbol.has(symbol)) return;
      if (data.e === '24hrTicker') {
        acceptTicker(symbol, {
          lastPrice: data.c,
          priceChangePercent: data.P,
          quoteVolume: data.q,
          trades: data.n,
          eventTime: data.E
        }, bytes);
      } else if (data.e === 'bookTicker' || (data.b !== undefined && data.a !== undefined)) {
        acceptBook(symbol, {
          bidPrice: data.b,
          bidQuantity: data.B,
          askPrice: data.a,
          askQuantity: data.A,
          eventTime: data.E || Date.now()
        }, bytes);
      }
    } catch (error) {
      console.warn('[binance] ignored malformed stream message:', error.message);
    }
  });
  socket.on('error', error => {
    lastError = error.message;
    connectionState = 'degraded';
    console.error('[binance] websocket error:', error.message);
  });
  socket.on('close', (code) => {
    if (stopped) return;
    connectionState = 'reconnecting';
    reconnectAttempt += 1;
    const delay = Math.min(60000, 1000 * 2 ** Math.min(reconnectAttempt, 6)) + Math.floor(Math.random() * 400);
    console.warn(`[binance] websocket closed (${code}); reconnecting in ${delay}ms`);
    reconnectTimer = setTimeout(connectStream, delay);
    reconnectTimer.unref?.();
  });
}

export function getBinanceHealth() {
  return { connection: connectionState, symbols: [...coinBySymbol.keys()], lastConnectedAt, lastError };
}

export async function startBinance() {
  stopped = false;
  connectionState = 'connecting';
  const fallbackRows = config.symbols.map(symbol => {
    const { baseAsset, quoteAsset } = getBaseQuote(symbol);
    return { symbol, baseAsset, quoteAsset, displayName: `${baseAsset}/${quoteAsset}`, exchangeStatus: null, metadata: {} };
  });
  coinBySymbol = new Map(fallbackRows.map(row => [row.symbol, row]));
  setCoinIds(await upsertCoins(fallbackRows));
  try {
    await loadExchangeInfo();
  } catch (error) {
    console.error('[binance] exchange metadata unavailable; using configured symbol list:', error.message);
  }
  if (coinBySymbol.size) connectStream();
  if (coinBySymbol.size) {
    void syncHistorical({ initial: true });
    klinesTimer = setInterval(() => void syncHistorical(), 60000);
    klinesTimer.unref?.();
  }
}

export async function stopBinance() {
  stopped = true;
  connectionState = 'stopped';
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (klinesTimer) clearInterval(klinesTimer);
  if (socket && socket.readyState < WebSocket.CLOSING) {
    await new Promise(resolve => {
      const timeout = setTimeout(() => { socket.terminate(); resolve(); }, 2000);
      socket.once('close', () => { clearTimeout(timeout); resolve(); });
      socket.close(1000, 'server shutdown');
    });
  }
}
