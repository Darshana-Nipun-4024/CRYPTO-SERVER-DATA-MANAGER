import 'dotenv/config';

const symbols = (process.env.BINANCE_SYMBOLS || 'BTCUSDT,ETHUSDT,SOLUSDT,ADAUSDT,DOGEUSDT,LTCUSDT')
  .split(',').map(symbol => symbol.trim().toUpperCase()).filter(Boolean);

export const config = {
  port: Number(process.env.API_PORT || 3001),
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL || '',
  marketCacheTtlSeconds: Number(process.env.MARKET_CACHE_TTL_SECONDS || 60),
  pgSsl: process.env.PGSSL === 'require',
  pgSslRejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== 'false',
  apiToken: process.env.API_TOKEN || '',
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean),
  storageLimitBytes: Number(process.env.DATABASE_STORAGE_LIMIT_BYTES || 0),
  binanceRestUrl: (process.env.BINANCE_REST_URL || 'https://api.binance.com').replace(/\/$/, ''),
  binanceWsUrl: (process.env.BINANCE_WS_URL || 'wss://stream.binance.com:9443/stream').replace(/\/$/, ''),
  symbols: [...new Set(symbols)],
  maxSymbols: 80,
  maxWsQueue: 10000,
  batchSize: 500,
  flushIntervalMs: 1000,
  bandwidthIntervalMs: 10000,
  maxRequestBytes: '32kb'
};

if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
  throw new Error('API_PORT must be an integer between 1 and 65535');
}
if (!config.symbols.length || config.symbols.length > config.maxSymbols) {
  throw new Error(`BINANCE_SYMBOLS must contain between 1 and ${config.maxSymbols} symbols`);
}
if (!Number.isInteger(config.marketCacheTtlSeconds) || config.marketCacheTtlSeconds < 5 || config.marketCacheTtlSeconds > 86400) {
  throw new Error('MARKET_CACHE_TTL_SECONDS must be an integer between 5 and 86400');
}
