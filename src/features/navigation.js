import { navItems } from '../data/mockData.js';
import { $, escapeHtml } from '../lib/dom.js';

export function mountShell() {
  $('#app').innerHTML = `
    <aside class="sidebar" id="sidebar">
      <a class="brand" href="#overview" aria-label="Crypto Server home"><span class="brand-mark">C</span><span class="brand-copy"><strong>CHAIN<span>OPS</span></strong><small>INFRASTRUCTURE</small></span></a>
      <div class="workspace"><span class="workspace-icon">⌂</span><span><small>WORKSPACE</small><strong>Production · SG-01</strong></span><span class="chevron">⌄</span></div>
      <nav class="nav" aria-label="Main navigation">${['Monitor', 'Manage', 'System'].map(group => `<div class="nav-group"><div class="nav-caption">${group}</div>${navItems.filter(item => item.group === group).map(item => `<a class="nav-link" href="#${item.id}" data-tab="${item.id}"><span class="nav-icon">${item.icon}</span><span>${escapeHtml(item.label)}</span>${item.id === 'sync' ? '<i class="nav-count">3</i>' : ''}</a>`).join('')}</div>`).join('')}</nav>
      <div class="sidebar-bottom"><div class="help-card"><span class="help-icon">?</span><div><strong>Need a hand?</strong><small>Visit the operations guide</small></div><span>↗</span></div><button class="profile"><span class="avatar">AC</span><span class="profile-meta"><strong>Alex Chen</strong><small>Administrator</small></span><span class="profile-more">···</span></button></div>
    </aside>
    <main class="main-area">
      <header class="topbar"><button class="mobile-menu" id="mobile-menu" aria-label="Toggle navigation">☰</button><div class="breadcrumbs"><span>Workspace</span><b>/</b><strong id="current-section">Overview</strong></div><div class="top-actions"><span class="region"><i class="pulse-dot"></i> SG · AP-SOUTHEAST-1</span><button class="icon-button" aria-label="Search">⌕</button><button class="icon-button notification" aria-label="Notifications">♧<i></i></button><div class="top-avatar">AC</div></div></header>
      <section class="page-wrap"><div class="page-heading"><div><p class="eyebrow" id="page-eyebrow">INFRASTRUCTURE / MONITOR</p><h1 id="page-title">Server overview</h1><p class="page-subtitle" id="page-subtitle">A live look at your blockchain data infrastructure.</p></div><div class="heading-actions" id="heading-actions"></div></div><div id="page-content"></div></section>
    </main>`;
}

export function setActiveNav(tab) {
  document.querySelectorAll('.nav-link').forEach(link => link.classList.toggle('active', link.dataset.tab === tab));
  const item = navItems.find(x => x.id === tab);
  $('#current-section').textContent = item?.label || 'Overview';
  const page = document.querySelector('#page-title');
  if (page) page.textContent = ({ overview: 'Server overview', nodes: 'Node telemetry', sync: 'Sync queues', analytics: 'Analytics', clusters: 'Storage clusters', topology: 'Network topology', runbooks: 'Runbooks & flows', cost: 'Cost & budget', backup: 'Backup & disaster recovery', settings: 'Server settings' })[tab] || 'Server overview';
  $('#page-eyebrow').textContent = `INFRASTRUCTURE / ${(item?.group || 'Monitor').toUpperCase()}`;
  $('#page-subtitle').textContent = ({ overview: 'A live look at your blockchain data infrastructure.', nodes: 'Health and utilization across your validator fleet.', sync: 'Track chain snapshots, archives, and data pipelines.', analytics: 'Understand throughput, capacity, and infrastructure trends.', clusters: 'Manage capacity, health, and maintenance for storage arrays.', topology: 'Explore the relationships between nodes, clusters, and streams.', runbooks: 'Automate common operational workflows with reusable runbooks.', backup: 'Protect data and test your recovery readiness.', settings: 'Configure server behavior and security preferences.' })[tab];
}
