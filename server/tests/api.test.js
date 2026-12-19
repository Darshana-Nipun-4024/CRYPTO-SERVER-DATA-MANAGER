import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// This suite checks HTTP middleware without opening a database connection.
process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:5432/test';
process.env.API_TOKEN = 'unit-test-token-that-is-not-a-real-secret';
process.env.ALLOWED_ORIGINS = 'https://dashboard.example';
const { app, safeEqual } = await import('../app.js');
const server = createServer(app);
let baseUrl;

before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});

test('bearer token comparison handles equal and unequal lengths safely', () => {
  assert.equal(safeEqual('same-secret', 'same-secret'), true);
  assert.equal(safeEqual('same-secret', 'different-secret'), false);
  assert.equal(safeEqual('short', 'longer'), false);
});

test('protected API routes reject requests without a bearer token', async () => {
  const response = await fetch(`${baseUrl}/api/metrics/summary`);
  assert.equal(response.status, 401);
  assert.deepEqual((await response.json()).error.code, 'UNAUTHORIZED');
});

test('protected routes return structured API 404s for unknown endpoints', async () => {
  const response = await fetch(`${baseUrl}/api/not-a-route`, {
    headers: { Authorization: `Bearer ${process.env.API_TOKEN}` }
  });
  assert.equal(response.status, 404);
  assert.deepEqual((await response.json()).error.code, 'NOT_FOUND');
});

test('cross-origin preflight accepts only explicitly configured UI origins', async () => {
  const allowed = await fetch(`${baseUrl}/api/coins`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://dashboard.example', 'Access-Control-Request-Method': 'GET' }
  });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://dashboard.example');

  const denied = await fetch(`${baseUrl}/api/coins`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://untrusted.example', 'Access-Control-Request-Method': 'GET' }
  });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, 'ORIGIN_NOT_ALLOWED');
});
