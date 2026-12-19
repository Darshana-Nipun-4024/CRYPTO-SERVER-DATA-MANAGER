import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { api } from './routes/api.js';
import { config } from './config.js';
import { recordEgress } from './services/bandwidth.js';

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-site' } }));
app.use(express.json({ limit: config.maxRequestBytes, strict: true }));
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Request-Id', randomUUID());
  res.on('finish', () => recordEgress(Number(res.getHeader('content-length')) || 0));
  next();
});
app.use('/api', (req, res, next) => {
  const origin = req.get('origin');
  if (!origin) return next();
  let sameOrigin = false;
  try {
    const parsed = new URL(origin);
    // The UI reverse proxy preserves the public Host header even when its hop to this API is plain HTTP.
    sameOrigin = parsed.host === req.get('host');
  } catch {}
  if (!sameOrigin && !config.allowedOrigins.includes(origin)) {
    return res.status(403).json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'Request origin is not allowed.' } });
  }
  if (!sameOrigin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

function safeEqual(left, right) {
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

app.use('/api', (req, res, next) => {
  if (!config.apiToken || req.path === '/health') return next();
  const authorization = req.get('authorization') || '';
  const [scheme, token] = authorization.split(' ');
  if (scheme !== 'Bearer' || !token || !safeEqual(token, config.apiToken)) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'A valid bearer token is required.' } });
  }
  next();
});

app.use('/api', rateLimit({
  windowMs: Number(process.env.API_RATE_WINDOW_MS || 60000),
  limit: Number(process.env.API_RATE_LIMIT || 120),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many API requests. Retry after the rate-limit window.' } })
}));

app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API endpoint not found.' } }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.too.large') return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds the allowed size.' } });
  if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } });
  const requestId = res.getHeader('X-Request-Id') || 'unknown';
  console.error(`[api:${requestId}]`, error.message);
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  res.status(status).json({ error: { code: status === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR', message: status === 500 ? 'Request failed due to an internal service error.' : error.message } });
});

export function isAllowedWebSocketOrigin(origin, host) {
  if (!origin) return true;
  if (config.allowedOrigins.includes(origin)) return true;
  try { return new URL(origin).host === host; } catch { return false; }
}

export { safeEqual };
