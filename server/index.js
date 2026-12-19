import { createServer } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { app, isAllowedWebSocketOrigin, safeEqual } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { checkDatabase, pool } from './db/pool.js';
import { recordEgress, startBandwidthLogger, stopBandwidthLogger } from './services/bandwidth.js';
import { startBinance, stopBinance } from './services/binance.js';
import { getMarketSnapshot, setWebSocketClientCount, subscribeMarket, startMarketStore, stopMarketStore } from './services/market-store.js';
import { startPriceCache, stopPriceCache } from './services/price-cache.js';

const server = createServer(app);
const websocketServer = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false });
const clients = new Set();

async function waitForDatabase() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await checkDatabase();
      return;
    } catch (error) {
      const delay = Math.min(30000, 1000 * 2 ** attempt);
      console.error(`[postgres] connection attempt ${attempt + 1}/8 failed; retrying in ${delay}ms: ${error.message}`);
      if (attempt === 7) throw new Error('PostgreSQL is unavailable after retries; check DATABASE_URL and database health.');
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

function sendJson(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) {
    const body = JSON.stringify(payload);
    socket.send(body);
    recordEgress(Buffer.byteLength(body));
  }
}

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url || '/', 'http://localhost');
  if (url.pathname !== '/api/ws' || !isAllowedWebSocketOrigin(request.headers.origin, request.headers.host || '')) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  websocketServer.handleUpgrade(request, socket, head, ws => websocketServer.emit('connection', ws, request));
});

websocketServer.on('connection', socket => {
  const client = { socket, authenticated: !config.apiToken, closed: false, authTimeout: null };
  clients.add(client);
  setWebSocketClientCount(clients.size);
  if (client.authenticated) {
    sendJson(socket, { type: 'ready', data: { timestamp: new Date().toISOString() } });
    sendJson(socket, { type: 'snapshot', data: getMarketSnapshot() });
  } else {
    sendJson(socket, { type: 'auth_required' });
    client.authTimeout = setTimeout(() => socket.close(4401, 'Authentication required'), 5000);
    client.authTimeout.unref?.();
  }
  socket.on('message', raw => {
    if (client.authenticated) return;
    try {
      const message = JSON.parse(raw.toString());
      if (message.type !== 'auth' || typeof message.token !== 'string' || !safeEqual(message.token, config.apiToken)) {
        socket.close(4401, 'Invalid credentials');
        return;
      }
      client.authenticated = true;
      clearTimeout(client.authTimeout);
      sendJson(socket, { type: 'ready', data: { timestamp: new Date().toISOString() } });
      sendJson(socket, { type: 'snapshot', data: getMarketSnapshot() });
    } catch {
      socket.close(4400, 'Invalid message');
    }
  });
  socket.on('close', () => {
    client.closed = true;
    clearTimeout(client.authTimeout);
    clients.delete(client);
    setWebSocketClientCount(clients.size);
  });
  socket.on('error', error => console.warn('[ws] client socket error:', error.message));
});

const unsubscribe = subscribeMarket(message => {
  const payload = JSON.stringify(message);
  const bytes = Buffer.byteLength(payload);
  for (const client of clients) {
    if (client.authenticated && client.socket.readyState === WebSocket.OPEN) {
      client.socket.send(payload);
      recordEgress(bytes);
    }
  }
});

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.info(`[server] ${signal} received; shutting down`);
  server.close();
  for (const client of clients) client.socket.close(1001, 'Server shutting down');
  unsubscribe();
  await stopBinance();
  await stopMarketStore();
  await stopBandwidthLogger();
  await stopPriceCache();
  await pool.end();
  websocketServer.close();
}
process.on('SIGINT', () => void shutdown('SIGINT').finally(() => process.exit(0)));
process.on('SIGTERM', () => void shutdown('SIGTERM').finally(() => process.exit(0)));

try {
  if (process.env.NODE_ENV === 'production' && !config.apiToken) console.warn('[security] API_TOKEN is unset; configure it before exposing this service publicly');
  await waitForDatabase();
  await migrate();
  await startPriceCache();
  await startMarketStore();
  startBandwidthLogger();
  server.listen(config.port, '0.0.0.0', () => console.info(`[server] Crypto Server Data Manager API listening on 0.0.0.0:${config.port}`));
  void startBinance().catch(error => console.error('[binance] startup failed; API remains available:', error.message));
} catch (error) {
  console.error('[server] startup failed:', error.message);
  await pool.end().catch(() => {});
  process.exit(1);
}
