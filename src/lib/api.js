const API_PREFIX = '/api';
const TOKEN_KEY = 'csdm-api-token';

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
