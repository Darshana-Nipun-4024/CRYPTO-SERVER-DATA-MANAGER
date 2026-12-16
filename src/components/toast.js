import { $ } from '../lib/dom.js';

export function toast(message, tone = 'info') {
  const region = $('#toast-region');
  const item = document.createElement('div');
  item.className = `toast toast-${tone}`;
  const mark = document.createElement('span');
  mark.className = 'toast-mark';
  mark.textContent = tone === 'success' ? '✓' : tone === 'warning' ? '!' : 'i';
  const text = document.createElement('span');
  text.textContent = message;
  item.append(mark, text);
  region.append(item);
  window.setTimeout(() => item.remove(), 3400);
}
