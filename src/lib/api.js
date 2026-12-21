const API_PREFIX = '/api';
const TOKEN_KEY = 'csdm-api-token';
const TELEMETRY_BASE_KEY = 'csdm-telemetry-api-base';

export function configureApiToken(token) {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

export function hasApiToken() {
  return Boolean(sessionStorage.getItem(TOKEN_KEY));
}

export function getApiToken() {
  return sessionStorage.getItem(TOKEN_KEY) || '';
}

export function getTelemetryBaseUrl() {
  return localStorage.getItem(TELEMETRY_BASE_KEY) || '';
}

function trimTrailingSlashes(value) {
  let base = value.trim();
  while (base.endsWith('/')) base = base.slice(0, -1);
  return base;
}

export function configureTelemetryBaseUrl(value) {
  const base = trimTrailingSlashes(value);
  if (!base) localStorage.removeItem(TELEMETRY_BASE_KEY);
  else localStorage.setItem(TELEMETRY_BASE_KEY, base);
}

function telemetryUrl(path, baseOverride) {
  const base = trimTrailingSlashes(baseOverride ?? getTelemetryBaseUrl());
  return `${base}/api/v1${path.startsWith('/') ? path : `/${path}`}`;
}

export async function telemetryRequest(path, options = {}, baseOverride) {
  const token = sessionStorage.getItem(TOKEN_KEY);
  const headers = new Headers(options.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(telemetryUrl(path, baseOverride), { ...options, headers, cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = typeof body.detail === 'string' ? body.detail : `Telemetry API request failed (${response.status})`;
    const error = new Error(detail);
    error.status = response.status;
    throw error;
  }
  return body;
}

export async function apiRequest(path, options = {}) {
  const token = sessionStorage.getItem(TOKEN_KEY);
  const headers = new Headers(options.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(`${API_PREFIX}${path}`, { ...options, headers, cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error?.message || `API request failed (${response.status})`);
    error.status = response.status;
    error.code = body.error?.code;
    throw error;
  }
  return body;
}

export function connectMarketSocket({ onMessage, onStatus } = {}) {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${scheme}//${location.host}/api/ws`);
  socket.addEventListener('open', () => onStatus?.('connected'));
  socket.addEventListener('message', event => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === 'auth_required') {
        const token = sessionStorage.getItem(TOKEN_KEY);
        if (token) socket.send(JSON.stringify({ type: 'auth', token }));
        else onStatus?.('unauthorized');
        return;
      }
      onMessage?.(message);
    } catch { onStatus?.('error'); }
  });
  socket.addEventListener('close', () => onStatus?.('disconnected'));
  socket.addEventListener('error', () => onStatus?.('error'));
  return () => socket.close(1000, 'UI disconnected');
}
