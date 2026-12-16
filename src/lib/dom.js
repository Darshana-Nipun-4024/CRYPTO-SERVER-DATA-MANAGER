export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const escapeHtml = (value = '') => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const formatNumber = value => new Intl.NumberFormat('en-US').format(value);
export const formatBytes = value => value >= 1000 ? `${(value / 1000).toFixed(2)} GB/s` : `${Math.round(value)} MB/s`;
export const badge = (label, tone = 'neutral') => `<span class="badge badge-${tone}">${escapeHtml(label)}</span>`;
export const progressBar = (value, tone = 'blue') => `<div class="progress"><span class="progress-fill fill-${tone}" style="width:${clamp(value, 0, 100)}%"></span></div>`;
