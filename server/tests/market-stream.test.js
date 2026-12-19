import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:5432/test';
process.env.REDIS_URL = '';
const { acceptTicker, getMarketSnapshot, setCoinIds, subscribeMarket } = await import('../services/market-store.js');

test('Binance ticker events publish the live price field consumed by the dashboard', () => {
  setCoinIds(new Map([['BTCUSDT', 7]]));
  let received;
  const unsubscribe = subscribeMarket(message => { received = message; });
  acceptTicker('BTCUSDT', {
    lastPrice: '67234.50', priceChangePercent: '1.25', quoteVolume: '123456', trades: 321,
    eventTime: Date.now()
  }, 128);
  unsubscribe();

  assert.equal(received.type, 'ticker');
  assert.equal(received.data.lastPrice, '67234.50');
  assert.equal(received.data.price, '67234.50');
  assert.equal(received.data.priceChangePercent, '1.25');
  assert.equal(getMarketSnapshot().markets.find(row => row.symbol === 'BTCUSDT').lastPrice, '67234.50');
});
