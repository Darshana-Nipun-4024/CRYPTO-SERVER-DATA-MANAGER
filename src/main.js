import './styles.css';
import { $ } from './lib/dom.js';
import { mountShell, setActiveNav } from './features/navigation.js';
import { renderOverview } from './features/overview.js';
import { renderAnalytics, renderClusters, renderNodes, renderSync } from './features/operations.js';
import { renderBackup, renderCost, renderRunbooks, renderSettings, renderTopology } from './features/workspace.js';

const pages = { overview: renderOverview, nodes: renderNodes, sync: renderSync, analytics: renderAnalytics, clusters: renderClusters, topology: renderTopology, runbooks: renderRunbooks, cost: renderCost, backup: renderBackup, settings: renderSettings };
let disposePage = null;
function navigate(tab) {
  const target = pages[tab] ? tab : 'overview';
  disposePage?.();
  disposePage = null;
  setActiveNav(target);
  $('#heading-actions').innerHTML = target === 'overview' ? '<span class="heading-date">MONDAY, DECEMBER 16</span>' : '';
  disposePage = pages[target]() || null;
  $('#sidebar').classList.remove('sidebar-open');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

mountShell();
window.addEventListener('hashchange', () => navigate(location.hash.slice(1)));
document.addEventListener('click', event => {
  const link = event.target.closest('[data-tab]');
  if (link) { event.preventDefault(); location.hash = link.dataset.tab; }
});
$('#mobile-menu').addEventListener('click', () => $('#sidebar').classList.toggle('sidebar-open'));
window.addEventListener('keydown', event => {
  if (['INPUT','TEXTAREA','SELECT'].includes(event.target.tagName) || event.ctrlKey || event.metaKey || event.altKey) return;
  const shortcuts = { '1':'overview','2':'nodes','3':'sync','4':'analytics','5':'clusters','6':'topology','7':'runbooks','8':'cost','9':'backup','0':'settings' };
  if (shortcuts[event.key]) location.hash = shortcuts[event.key];
});

navigate(location.hash.slice(1) || 'overview');

// Simulated telemetry refresh keeps the dashboard feeling live without a backend.
window.setInterval(() => {
  if (location.hash && location.hash !== '#overview') return;
  const stamp = document.querySelector('.overview-toolbar .live-label');
  if (stamp) stamp.innerHTML = '<i class="pulse-dot"></i> LIVE TELEMETRY <span>·</span> Updated just now';
}, 12000);
