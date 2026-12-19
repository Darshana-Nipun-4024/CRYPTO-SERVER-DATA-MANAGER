import { coins, clusters, nodes } from '../data/mockData.js';
import { lineChart } from '../components/chart.js';
import { $, escapeHtml, progressBar } from '../lib/dom.js';
import { toast } from '../components/toast.js';
import { apiRequest, connectMarketSocket } from '../lib/api.js';
import { load, save } from '../lib/storage.js';

const history = Array.from({ length: 17 }, (_, i) => .18 + i * .2 + Math.sin(i * .8) * .2);
const uiCoins = load('ui-coins', {});

export function renderOverview() {
  const online=nodes.filter(n=>n.status==='Online').length;
  const drives=clusters.map((c,index)=>({name:`HDD 0${index+1} (${c.type})`,used:c.used,total:c.capacity,tone:index===0?'blue':'green'}));
  const bars=[58,65,49,72,61,74,55,68,82,65,74,86,72,91,78,95,84,100,83,91,77,96,88,98];
  $('#page-content').innerHTML=`
    <div class="overview-toolbar"><div class="live-label"><i class="pulse-dot"></i>LIVE TELEMETRY <span>·</span><span id="api-live-status">Connecting to API…</span></div><button class="button button-quiet" data-action="refresh">↻ &nbsp;Refresh data</button></div>
    <div class="overview-top-grid">
      <article class="panel storage-overview-card" data-widget-id="metrics"><div class="panel-header"><h2>Total Storage Overview</h2><button class="more-button" aria-label="More options">···</button></div><div class="storage-overview-body"><div class="donut-wrap"><svg viewBox="0 0 140 140" role="img" aria-label="80 percent storage used"><circle cx="70" cy="70" r="54" fill="none" stroke="rgba(255,255,255,.06)" stroke-width="15"/><circle cx="70" cy="70" r="54" fill="none" stroke="#3996dc" stroke-width="15" stroke-dasharray="271.4 339.3" transform="rotate(-90 70 70)"/><circle cx="70" cy="70" r="54" fill="none" stroke="#d6dce3" stroke-width="15" stroke-dasharray="64 339.3" stroke-dashoffset="-274" transform="rotate(-90 70 70)"/></svg><div class="donut-center"><strong>4.8 TB</strong><small>Used / 6.0 TB</small></div></div><div class="storage-legend"><div><i class="legend-square used"></i>Used: 4.8 TB (80%)</div><div><i class="legend-square free"></i>Free: 1.2 TB (20%)</div></div></div></article>
      <article class="panel drive-panel" data-widget-id="storage-arrays"><div class="drive-list">${drives.map(d=>`<div class="drive-item"><div class="drive-top"><strong>${escapeHtml(d.name)}</strong><span>${d.used.toFixed(1)}/${d.total.toFixed(1)} TB <b>${Math.round(d.used/d.total*100)}%</b></span></div>${progressBar(d.used/d.total*100,d.tone)}</div>`).join('')}</div></article>
      <article class="panel chart-panel overview-util" data-widget-id="storage-utilization"><div class="panel-header"><h2>Storage Utilization</h2><div class="chart-legend"><i class="legend-dot blue"></i>Usage</div></div><div class="chart-host overview-chart">${lineChart({values:history,labels:history.map((_,i)=>i%2===0?String(Math.round(i/16*24)):''),color:'#48a9ed',height:170,maxValue:4})}</div></article>
    </div>
    <div class="content-grid overview-mid-grid">
      <article class="panel stream-panel" data-widget-id="streams"><div class="panel-header"><h2>Data Stream Speeds</h2><button class="more-button" aria-label="More options">···</button></div><div class="stream-stats"><div><small><i class="legend-dot blue"></i>Ingest</small><strong id="ingest-value">1.24 <em>GB/s</em></strong></div><div><small><i class="legend-dot orange"></i>Egress</small><strong id="egress-value">852 <em>MB/s</em></strong></div></div><div class="stream-chart">${lineChart({values:bars,labels:bars.map((_,i)=>i%4===0?`${i*2.5}m`:''),color:'#48a9ed',height:205,maxValue:115})}</div></article>
      <article class="panel coin-panel" data-widget-id="coins"><div class="panel-header"><h2>Coin Selection Options</h2><button class="more-button" aria-label="More options">···</button></div><div class="coins-grid">${coins.map(c=>{const on=uiCoins[c.symbol]===undefined?c.active:uiCoins[c.symbol];return `<article class="coin-card" data-symbol="${c.symbol}USDT"><div class="coin-head"><span class="coin-bubble" style="--coin:${c.color}">${c.symbol.slice(0,1)}</span><strong>${c.symbol}</strong></div><div class="coin-data">${c.share}% Data</div><div class="coin-footer"><span class="coin-state ${on?'online':c.status==='Catching up'?'syncing':'offline'}">${on?(c.status==='Catching up'?'Syncing':'Active'):'Inactive'}</span><button class="switch ${on?'on':''}" role="switch" aria-checked="${on}" aria-label="Toggle ${c.symbol}" data-coin-toggle="${c.symbol}"></button></div></article>`;}).join('')}</div></article>
    </div>
    <div class="content-grid overview-bottom-grid">
      <article class="panel network-panel"><div class="panel-header"><h2>Network Status</h2><span class="network-meta">Lat: 12ms&nbsp;&nbsp; BW: 10 Gbps</span></div><div class="network-metrics"><div><i class="pulse-dot"></i><span><small>Uplink ETH0</small><strong>9.84 Gbps</strong></span></div><div><i class="pulse-dot"></i><span><small>Packet Loss</small><strong>0.00%</strong></span></div><div><i class="pulse-dot"></i><span><small>Peers</small><strong>148 Active</strong></span></div></div></article>
      <article class="panel alerts-panel" data-widget-id="activity"><div class="panel-header"><h2>System Alerts</h2><button class="more-button" aria-label="More options">···</button></div><div class="activity-list"><div class="activity-item"><span class="activity-symbol good">✓</span><div><strong>RAID 5 array parity verification completed with zero block errors.</strong></div><time>2m ago</time><span class="event-tag success-tag">Healthy</span></div><div class="activity-item"><span class="activity-symbol info">↻</span><div><strong>SOL ledger snapshot catching up — 94.2% indexed across 24/24 nodes.</strong></div><time>9m ago</time><span class="event-tag info-tag">Sync</span></div></div></article>
    </div>`;

  const page=$('#page-content');
  const widgetState=load('workspace',{widgets:{}}).widgets||{};
  const targets=[['metrics',$('.storage-overview-card',page)],['storage-arrays',$('.drive-panel',page)],['storage-utilization',$('.overview-util',page)],['streams',$('.stream-panel',page)],['coins',$('.coin-panel',page)],['activity',$('.alerts-panel',page)]];
  targets.forEach(([id,element])=>{if(!element)return;element.hidden=!!widgetState[id]?.hidden;element.dataset.widgetId=id;});
  [$('.overview-top-grid',page),$('.overview-mid-grid',page),$('.overview-bottom-grid',page)].forEach(group=>{
    if(!group)return;
    [...group.children].sort((a,b)=>(widgetState[a.dataset.widgetId]?.order??999)-(widgetState[b.dataset.widgetId]?.order??999)).forEach(element=>group.append(element));
  });

  let mounted=true,apiConnected=false;
  const status=$('#api-live-status');
  const setStatus=text=>{if(mounted&&status)status.textContent=text;};
  const paintMarket=item=>{
    if(!mounted||!item?.symbol)return;
    const row=$(`[data-symbol="${item.symbol}"]`,page);if(!row)return;
    const priceLabel=row.querySelector('.coin-data');const price=Number(item.lastPrice??item.price);
    if(priceLabel&&Number.isFinite(price)&&price>0){const coin=coins.find(value=>`${value.symbol}USDT`===item.symbol);priceLabel.textContent=`${coin?.share||0}% Data · $${price.toLocaleString('en-US',{maximumSignificantDigits:8})}`;}
  };
  const loadMarkets=async()=>{
    try{
      const result=await apiRequest('/coins');if(!mounted)return;apiConnected=true;
      result.data.forEach(item=>{
        paintMarket(item);
      });
      setStatus('API connected · live prices');
    }catch(error){apiConnected=false;setStatus(error.status===401?'API token required':'Demo mode · API unavailable');}
  };
  void loadMarkets();
  const disconnect=connectMarketSocket({
    onStatus:value=>{if(!mounted)return;if(value==='unauthorized')setStatus('API token required');else if(value==='connected'&&apiConnected)setStatus('API connected · live stream');else if(value==='error'&&!apiConnected)setStatus('Demo mode · API unavailable');},
    onMessage:message=>{if(!mounted)return;if(message.type==='ticker')paintMarket(message.data);if(message.type==='snapshot')(message.data.markets||[]).forEach(paintMarket);}
  });
  page.onclick=event=>{
    const toggle=event.target.closest('[data-coin-toggle]');
    if(toggle){const symbol=toggle.dataset.coinToggle;const on=toggle.getAttribute('aria-checked')!=='true';uiCoins[symbol]=on;save('ui-coins',uiCoins);toggle.classList.toggle('on',on);toggle.setAttribute('aria-checked',on);toggle.closest('.coin-card').querySelector('.coin-state').textContent=on?'Active':'Inactive';toggle.closest('.coin-card').querySelector('.coin-state').classList.toggle('online',on);toggle.closest('.coin-card').querySelector('.coin-state').classList.toggle('offline',!on);return;}
    const go=event.target.closest('[data-go]');if(go)location.hash=go.dataset.go;
    if(event.target.closest('[data-action="refresh"]')){void loadMarkets();toast('Requesting latest market data','info');}
  };
  return()=>{mounted=false;disconnect();};
}
