import { pool } from '../db/pool.js';
import { config } from '../config.js';
import { recordIngest } from './bandwidth.js';
import { cacheMarketFields } from './price-cache.js';

const queue = [];
const latest = new Map();
const books = new Map();
let coinIds = new Map();
let timer;
let flushing = false;
let droppedEvents = 0;
let websocketClients = 0;
const listeners = new Set();

export function setCoinIds(ids) { coinIds = ids; }
export function getCoinId(symbol) { return coinIds.get(symbol); }
export function getMarketSnapshot() { return { markets: [...latest.values()], orderBooks: [...books.values()] }; }
export function getStoreHealth() { return { queuedEvents: queue.length, droppedEvents, websocketClients }; }
export function setWebSocketClientCount(count) { websocketClients = Math.max(0, Number(count) || 0); }
export function subscribeMarket(listener) { listeners.add(listener); return () => listeners.delete(listener); }
function broadcast(type, data) {
  for (const send of listeners) {
    try { send({ type, data }); } catch { listeners.delete(send); }
  }
}
function enqueue(event) {
  if (queue.length >= config.maxWsQueue) {
    queue.shift(); droppedEvents += 1;
  }
  queue.push(event);
  if (queue.length >= config.batchSize) void flush();
}

export function acceptTicker(symbol, ticker, bytes = 0) {
  const coinId = coinIds.get(symbol);
  if (!coinId) return;
  const item = {
    symbol, coinId, price: ticker.lastPrice, lastPrice: ticker.lastPrice,
    priceChangePct: ticker.priceChangePercent, priceChangePercent: ticker.priceChangePercent,
    quoteVolume: ticker.quoteVolume, tradeCount: ticker.trades,
    eventTime: new Date(Number(ticker.eventTime) || Date.now()).toISOString(),
    updatedAt: new Date().toISOString()
  };
  latest.set(symbol, { ...latest.get(symbol), ...item });
  void cacheMarketFields(symbol, {
    lastPrice: ticker.lastPrice,
    priceChangePercent: ticker.priceChangePercent,
    quoteVolume: ticker.quoteVolume,
    tradeCount: ticker.trades,
    eventTime: item.eventTime,
    updatedAt: item.updatedAt
  });
  enqueue({ kind: 'ticker', ...item });
  recordIngest(bytes, 1);
  broadcast('ticker', latest.get(symbol));
}

export function acceptBook(symbol, book, bytes = 0) {
  const coinId = coinIds.get(symbol);
  if (!coinId) return;
  const item = {
    symbol, coinId, bidPrice: book.bidPrice, bidQuantity: book.bidQuantity,
    askPrice: book.askPrice, askQuantity: book.askQuantity,
    eventTime: new Date(Number(book.eventTime) || Date.now()).toISOString(),
    updatedAt: new Date().toISOString()
  };
  books.set(symbol, item);
  void cacheMarketFields(symbol, {
    bidPrice: book.bidPrice,
    bidQuantity: book.bidQuantity,
    askPrice: book.askPrice,
    askQuantity: book.askQuantity,
    bookEventTime: item.eventTime
  });
  const current = latest.get(symbol);
  if (current) latest.set(symbol, { ...current, ...item });
  enqueue({ kind: 'book', ...item });
  recordIngest(bytes, 1);
  broadcast('order_book', item);
}

async function flush() {
  if (flushing || !queue.length) return;
  flushing = true;
  const batch = queue.splice(0, config.batchSize);
  const tickerRows = batch.filter(row => row.kind === 'ticker');
  const bookRows = batch.filter(row => row.kind === 'book');
  const client = await pool.connect().catch(error => {
    queue.unshift(...batch);
    console.error('[market-store] database unavailable; buffered updates retained:', error.message);
    return null;
  });
  if (!client) { flushing = false; return; }
  try {
    await client.query('BEGIN');
    if (tickerRows.length) {
      const cols = tickerRows.map(row => row.coinId);
      const prices = tickerRows.map(row => row.price);
      const changes = tickerRows.map(row => row.priceChangePct);
      const volumes = tickerRows.map(row => row.quoteVolume);
      const trades = tickerRows.map(row => row.tradeCount);
      const times = tickerRows.map(row => row.eventTime);
      await client.query(`
        INSERT INTO market_ticks (coin_id, price, price_change_pct, quote_volume, trade_count, event_time)
        SELECT * FROM UNNEST($1::bigint[], $2::numeric[], $3::numeric[], $4::numeric[], $5::bigint[], $6::timestamptz[])
      `, [cols, prices, changes, volumes, trades, times]);
      await client.query(`
        INSERT INTO current_market (coin_id, last_price, price_change_pct, quote_volume, trade_count, event_time, updated_at)
        SELECT DISTINCT ON (coin_id) coin_id, price, price_change_pct, quote_volume, trade_count, event_time, now()
        FROM UNNEST($1::bigint[], $2::numeric[], $3::numeric[], $4::numeric[], $5::bigint[], $6::timestamptz[])
          AS t(coin_id, price, price_change_pct, quote_volume, trade_count, event_time)
        ORDER BY coin_id, event_time DESC
        ON CONFLICT (coin_id) DO UPDATE SET
          last_price = EXCLUDED.last_price, price_change_pct = EXCLUDED.price_change_pct,
          quote_volume = EXCLUDED.quote_volume, trade_count = EXCLUDED.trade_count,
          event_time = EXCLUDED.event_time, updated_at = now()
        WHERE current_market.event_time IS NULL OR current_market.event_time <= EXCLUDED.event_time
      `, [cols, prices, changes, volumes, trades, times]);
    }
    if (bookRows.length) {
      const latestBooks = new Map();
      for (const row of bookRows) {
        const previous = latestBooks.get(row.coinId);
        if (!previous || row.eventTime >= previous.eventTime) latestBooks.set(row.coinId, row);
      }
      const bookBatch = [...latestBooks.values()];
      await client.query(`
        INSERT INTO order_book_tops (coin_id, bid_price, bid_quantity, ask_price, ask_quantity, event_time, updated_at)
        SELECT * FROM UNNEST($1::bigint[], $2::numeric[], $3::numeric[], $4::numeric[], $5::numeric[], $6::timestamptz[], $7::timestamptz[])
        ON CONFLICT (coin_id) DO UPDATE SET
          bid_price = EXCLUDED.bid_price, bid_quantity = EXCLUDED.bid_quantity,
          ask_price = EXCLUDED.ask_price, ask_quantity = EXCLUDED.ask_quantity,
          event_time = EXCLUDED.event_time, updated_at = now()
        WHERE order_book_tops.event_time <= EXCLUDED.event_time
      `, [bookBatch.map(x=>x.coinId), bookBatch.map(x=>x.bidPrice), bookBatch.map(x=>x.bidQuantity), bookBatch.map(x=>x.askPrice), bookBatch.map(x=>x.askQuantity), bookBatch.map(x=>x.eventTime), bookBatch.map(x=>x.updatedAt)]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    queue.unshift(...batch);
    if (queue.length > config.maxWsQueue) { const dropped = queue.length - config.maxWsQueue; queue.splice(0, dropped); droppedEvents += dropped; }
    console.error('[market-store] batch write failed; buffered updates retained:', error.message);
  } finally {
    client.release();
    flushing = false;
    if (queue.length >= config.batchSize) setImmediate(() => void flush());
  }
}

export async function startMarketStore() {
  timer = setInterval(() => void flush(), config.flushIntervalMs);
  timer.unref?.();
}
export async function stopMarketStore() {
  if (timer) clearInterval(timer);
  for (let attempt = 0; attempt < 3 && queue.length; attempt += 1) {
    if (flushing) await new Promise(resolve => setTimeout(resolve, 100));
    else await flush();
    if (queue.length) await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (queue.length) console.warn(`[market-store] shutdown with ${queue.length} buffered updates not persisted`);
}
