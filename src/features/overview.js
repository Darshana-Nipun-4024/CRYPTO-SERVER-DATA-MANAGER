import { coins, clusters, nodes } from '../data/mockData.js';
import { lineChart } from '../components/chart.js';
import { $, badge, progressBar, escapeHtml } from '../lib/dom.js';
import { toast } from '../components/toast.js';
import { apiRequest, connectMarketSocket } from '../lib/api.js';

const history = Array.from({ length: 24 }, (_, i) => 2.3 + Math.sin(i * .55) * .18 + i * .055 + (i % 4) * .03);
const labels = ['00', '', '', '03', '', '', '06', '', '', '09', '', '', '12', '', '', '15', '', '', '18', '', '', '21', '', '24'];

export function renderOverview() {
  const online = nodes.filter(n => n.status === 'Online').length;
  $('#page-content').innerHTML = `
    <div class="overview-toolbar"><div class="live-label"><i class="pulse-dot"></i> LIVE TELEMETRY <span>·</span> <span id="api-live-status">Connecting to API…</span></div><button class="button button-quiet" data-action="refresh">↻ &nbsp;Refresh data</button></div>
    <div class="metric-grid">
      <article class="metric-card metric-blue"><div class="metric-top"><span class="metric-icon">⌁</span><span class="trend positive">↗ 8.4%</span></div><div class="metric-label">Total data processed</div><div class="metric-value">4.82 <small>PB</small></div><div class="metric-foot"><span>vs. previous 30 days</span><div class="tiny-bars">${[33,52,39,68,47,82,63,95,75,88,60,100].map(x=>`<i style="height:${x}%"></i>`).join('')}</div></div></article>
      <article class="metric-card"><div class="metric-top"><span class="metric-icon icon-green">⇄</span><span class="trend positive">↗ 3.2%</span></div><div class="metric-label">Ingest throughput</div><div class="metric-value">1.24 <small>GB/s</small></div><div class="metric-foot"><span>Peak 1.46 GB/s</span><span class="status-inline"><i class="pulse-dot"></i> Within range</span></div></article>
      <article class="metric-card"><div class="metric-top"><span class="metric-icon icon-purple">◉</span><span class="trend neutral">24 / 24</span></div><div class="metric-label">Nodes online</div><div class="metric-value">${online} <small>/ 24</small></div><div class="metric-foot"><span>All regions operational</span><span class="health-dots">${Array.from({length:12},(_,i)=>`<i class="${i===9?'warn':''}"></i>`).join('')}</span></div></article>
      <article class="metric-card"><div class="metric-top"><span class="metric-icon icon-orange">▤</span><span class="trend warning">78% used</span></div><div class="metric-label">Storage capacity</div><div class="metric-value">4.8 <small>/ 6.0 TB</small></div><div class="metric-foot storage-foot">${progressBar(80, 'orange')}<span>1.2 TB available</span></div></article>
    </div>
    <div class="content-grid overview-grid"><article class="panel chart-panel"><div class="panel-header"><div><h2>Storage utilization</h2><p>Capacity growth across all arrays</p></div><div class="select-wrap"><select id="overview-period"><option>Last 24 hours</option><option>Last 7 days</option><option>Last 30 days</option></select><span>⌄</span></div></div><div class="chart-summary"><strong>4.82 <small>TB</small></strong><span class="trend positive">↗ 2.6% <em>this week</em></span></div><div class="chart-host">${lineChart({ values: history, labels, color: '#48a9ed', maxValue: 6 })}</div><div class="chart-legend"><span><i class="legend-dot blue"></i>Used capacity</span><span><i class="legend-dot gray"></i>Available capacity</span></div></article>
      <article class="panel"><div class="panel-header"><div><h2>Storage arrays</h2><p>Capacity and health by cluster</p></div><button class="text-button" data-go="clusters">View all ↗</button></div><div class="array-list">${clusters.map(c=>`<div class="array-row"><div class="array-title"><span class="drive-icon">▤</span><div><strong>${escapeHtml(c.name)}</strong><small>${escapeHtml(c.type)} · ${c.drives}</small></div><span class="array-health">●</span></div><div class="array-capacity"><span>${c.used.toFixed(1)} TB <i>/ ${c.capacity.toFixed(1)} TB</i></span><strong>${Math.round(c.used/c.capacity*100)}%</strong></div>${progressBar(c.used/c.capacity*100, c.used/c.capacity>.8?'orange':'blue')}</div>`).join('')}</div></article></div>
    <div class="content-grid lower-grid"><article class="panel"><div class="panel-header"><div><h2>Data streams</h2><p>Live ingest and egress throughput</p></div><span class="live-chip"><i class="pulse-dot"></i> Live</span></div><div class="stream-stats"><div><small><i class="legend-dot blue"></i>Ingest</small><strong>1.24 <em>GB/s</em></strong></div><div><small><i class="legend-dot orange"></i>Egress</small><strong>852 <em>MB/s</em></strong></div></div><div class="stream-chart">${lineChart({ values: [58,62,49,65,61,70,54,68,73,61,80,72,78,67,74,87,74,84,69,80,92,83,89,78], color:'#48a9ed', height:128, maxValue:110 })}</div></article>
      <article class="panel coin-panel"><div class="panel-header"><div><h2>Blockchain streams</h2><p>Active data pipelines</p></div><button class="text-button" data-go="analytics">Details ↗</button></div><div class="coin-list">${coins.slice(0,4).map(c=>`<div class="coin-row" data-symbol="${c.symbol}USDT"><span class="coin-bubble" style="--coin:${c.color}">${c.symbol.slice(0,1)}</span><strong>${c.symbol}</strong><span class="coin-name">${c.name}</span><span class="coin-share">${c.share}%</span><span class="coin-status ${c.active?'online':''}"><i></i>${c.status}</span></div>`).join('')}</div><button class="button button-outline full-button" data-go="sync">Manage streams <span>→</span></button></article>
    </div>
    <article class="panel alerts-panel"><div class="panel-header"><div><h2>Recent system activity</h2><p>Latest events from your infrastructure</p></div><button class="text-button" data-action="alerts">View activity ↗</button></div><div class="activity-list"><div class="activity-item"><span class="activity-symbol good">✓</span><div><strong>RAID parity verification completed</strong><small>Primary array · no block errors detected</small></div><time>2 min ago</time><span class="event-tag success-tag">Healthy</span></div><div class="activity-item"><span class="activity-symbol info">↻</span><div><strong>SOL ledger snapshot is catching up</strong><small>94.2% indexed across 24 nodes</small></div><time>9 min ago</time><span class="event-tag info-tag">Sync</span></div></div></article>`;
  let mounted = true;
  let apiConnected = false;
  const status = $('#api-live-status');
  const setStatus = text => { if (mounted && status) status.textContent = text; };
  const paintMarket = item => {
    if (!mounted || !item?.symbol) return;
    const row = $(`[data-symbol="${item.symbol}"]`, $('#page-content'));
    if (!row) return;
    const name = row.querySelector('.coin-name');
    const price = Number(item.lastPrice);
    if (name && Number.isFinite(price) && price > 0) {
      const coin = coins.find(value => `${value.symbol}USDT` === item.symbol);
      name.textContent = `${coin?.name || item.symbol} · $${price.toLocaleString('en-US', { maximumSignificantDigits: 8 })}`;
    }
  };
  const loadMarkets = async () => {
    try {
      const result = await apiRequest('/coins');
      if (!mounted) return;
      apiConnected = true;
      setStatus('API connected · loading prices');
      result.data.forEach(paintMarket);
      setStatus('API connected · live prices');
    } catch (error) {
      apiConnected = false;
      setStatus(error.status === 401 ? 'API token required' : 'Demo mode · API unavailable');
    }
  };
  void loadMarkets();
  const disconnect = connectMarketSocket({
    onStatus: value => {
      if (!mounted) return;
      if (value === 'unauthorized') setStatus('API token required');
      else if (value === 'connected' && apiConnected) setStatus('API connected · live stream');
      else if (value === 'error' && !apiConnected) setStatus('Demo mode · API unavailable');
    },
    onMessage: message => {
      if (!mounted) return;
      if (message.type === 'ticker') paintMarket(message.data);
      if (message.type === 'snapshot') (message.data.markets || []).forEach(paintMarket);
    }
  });
  $('#page-content').onclick = event => {
    const go = event.target.closest('[data-go]');
    if (go) location.hash = go.dataset.go;
    if (event.target.closest('[data-action="refresh"]')) {
      void loadMarkets();
      toast('Requesting latest market data', 'info');
    }
    if (event.target.closest('[data-action="alerts"]')) toast('You are viewing the latest activity', 'info');
  };
  return () => { mounted = false; disconnect(); };
}
