import test from 'node:test';
import assert from 'node:assert/strict';

process.env.REDIS_URL = '';
process.env.MARKET_CACHE_TTL_SECONDS = '60';
const { cacheMarketFields, getCachedMarketSnapshots, getPriceCacheHealth } = await import('../services/price-cache.js');

test('market price cache degrades cleanly when Redis is not configured', async () => {
  assert.equal(await cacheMarketFields('BTCUSDT', { lastPrice: '65000' }), false);
  assert.deepEqual(await getCachedMarketSnapshots(['BTCUSDT']), new Map());
  assert.deepEqual(getPriceCacheHealth(), {
    enabled: false,
    connection: 'disabled',
    ttlSeconds: 60,
    lastError: null
  });
});
