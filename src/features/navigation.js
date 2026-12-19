import { navItems } from '../data/mockData.js';
import { $, escapeHtml } from '../lib/dom.js';

const icon = path => `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const icons = {
  overview: '<rect x="3" y="3" width="7" height="8" rx="1.4"/><rect x="14" y="3" width="7" height="5" rx="1.4"/><rect x="14" y="11" width="7" height="10" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/>',
  gauges: '<path d="M4 19a8 8 0 1 1 16 0"/><path d="m12 15 4-5"/><circle cx="12" cy="15" r="1"/>',
  nodes: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2"/>',
  sync: '<path d="M5 5h14M5 19h14M7 5v3a5 5 0 0 0 5 5 5 5 0 0 0 5-5V5M7 19v-3a5 5 0 0 1 5-5 5 5 0 0 1 5 5v3"/>',
  analytics: '<path d="M4 19V9h4v10zM10 19V5h4v14zM16 19v-7h4v7z"/>',
  clusters: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7"/>',
  topology: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="m8 7.5 2.7 8m5.3-8-2.7 8M8.5 6h7"/>',
  runbooks: '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="12" r="2.2"/><path d="M6 7.5v9M8.5 5H13a3 3 0 0 1 3 3v1.5M8.5 19H13a3 3 0 0 0 3-3v-1.5"/>',
  cost: '<path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
  backup: '<path d="M20 11a8 8 0 1 1-2.3-5.7"/><path d="M20 4v6h-6"/>',
  query: '<path d="m5 7 5 5-5 5M13 17h6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a2 2 0 1 1-4 0V19a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 12a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 1a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 8a2 2 0 1 1 0 4 1.7 1.7 0 0 0-1.6 3z"/>',
  expand: '<path d="m9 6 6 6-6 6"/>',
  logout: '<path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5M16 17l5-5-5-5M21 12H9"/>'
};

export function mountShell() {
  $('#app').innerHTML = `
    <aside class="sidebar" id="sidebar">
      <a class="brand" href="#overview" aria-label="Crypto Server home"><span class="brand-mark">C</span><span class="brand-copy"><strong>CHAIN<span>OPS</span></strong><small>INFRASTRUCTURE</small></span></a>
      <nav class="nav" aria-label="Main navigation">${['Monitor','Manage','System'].map((group,index)=>`<div class="nav-group"><div class="nav-caption">${group}</div>${index===2?'<div class="nav-divider"></div>':''}${navItems.filter(item=>item.group===group).map(item=>`<a class="nav-link" href="#${item.id}" data-tab="${item.id}" title="${escapeHtml(item.label)}"><span class="nav-icon">${icon(icons[item.id]||'')}</span><span class="nav-link-label">${escapeHtml(item.label)}</span>${['overview','gauges','sync','analytics','clusters','topology','runbooks','backup','query','settings'].includes(item.id)?`<kbd>${item.id==='overview'?'1':item.id==='gauges'?'2':item.id==='sync'?'3':item.id==='analytics'?'4':item.id==='clusters'?'5':item.id==='topology'?'6':item.id==='runbooks'?'7':item.id==='backup'?'8':item.id==='query'?'9':'0'}</kbd>`:''}${item.id==='sync'?'<span class="nav-count">3</span>':''}</a>`).join('')}</div>`).join('')}</nav>
      <div class="sidebar-bottom"><button class="side-action" id="sidebar-toggle" title="Expand sidebar"><span class="nav-icon">${icon(icons.expand)}</span><span class="nav-link-label">Expand sidebar</span></button><button class="side-action" id="signout-button" title="Sign out"><span class="nav-icon">${icon(icons.logout)}</span><span class="nav-link-label">Sign out</span></button></div>
    </aside>
    <main class="main-area">
      <header class="topbar">
        <button class="mobile-menu" id="mobile-menu" aria-label="Toggle navigation">☰</button>
        <div class="header-brand"><a class="header-title" href="#overview">CRYPTO SERVER DATA MANAGER</a><span class="tab-crumb" id="current-section">Dashboard Overview</span></div>
        <div class="pro-tools"><div class="health-wrap"><button class="pro-chip health-chip" id="health-button"><span class="health-ring"><i></i></span><span>Health <strong id="health-score">90</strong></span></button><div class="health-pop" id="health-pop" hidden><strong>System health <b>90/100</b></strong><div>Nodes online <span>24 / 24</span></div><div>Open alerts <span class="healthy-text">0 critical</span></div><div>Storage utilization <span>80%</span></div><div>Security <span class="healthy-text">2FA on</span></div></div></div><button class="pro-chip" id="zen-button">Zen</button><button class="pro-chip" id="print-button">Print</button></div>
        <div class="status-pill"><div class="status-segment"><div class="top-avatar">AC</div><div class="meta-col"><span class="meta-label">User:</span><span class="meta-value">A. Chen</span></div></div><div class="status-segment"><div class="meta-col"><span class="meta-label">Nodes:</span><span class="meta-value green">24/24 Online</span></div></div><div class="status-segment"><div class="meta-col"><span class="meta-label">Status:</span><span class="meta-value green"><i class="status-dot"></i>Optimal</span></div></div></div>
      </header>
      <section class="page-wrap"><div id="page-content"></div></section>
    </main>`;
}

export function setActiveNav(tab) {
  document.querySelectorAll('.nav-link').forEach(link => link.classList.toggle('active', link.dataset.tab === tab));
  const item = navItems.find(entry => entry.id === tab);
  $('#current-section').textContent = item?.label || 'Dashboard Overview';
  $('#current-section').title = item?.label || 'Dashboard Overview';
  document.title = `${item?.label || 'Dashboard Overview'} — Crypto Server Data Manager`;
}
