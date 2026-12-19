import { coins } from '../data/mockData.js';
import { barChart } from '../components/chart.js';
import { $ } from '../lib/dom.js';

const topNodes=[['node-01',612,11,'142d 07h'],['node-07',588,12,'142d 07h'],['node-03',540,13,'118d 02h'],['node-11',497,14,'96d 19h'],['node-05',452,16,'142d 07h']];
const seeded=(index,seed)=>{const x=Math.sin(index*12.9898+seed*78.233)*43758.5453;return x-Math.floor(x);};
function rangeSeries(range){
  const n=range==='24h'?24:range==='7d'?7:30;
  const labels=Array.from({length:n},(_,i)=>range==='24h'?`${String(i).padStart(2,'0')}:00`:range==='7d'?['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][i]:`D${i+1}`);
  return {labels,ingest:Array.from({length:n},(_,i)=>range==='24h'?75+seeded(i,1)*90:range==='7d'?9+seeded(i,3)*6:9+seeded(i,5)*7),egress:Array.from({length:n},(_,i)=>range==='24h'?45+seeded(i,2)*60:range==='7d'?6+seeded(i,4)*4.5:6+seeded(i,6)*5)};
}
function donutMarkup(){
  const circumference=2*Math.PI*54;let offset=0;
  const slices=coins.map(coin=>{const length=coin.share/100*circumference;const markup=`<circle cx="70" cy="70" r="54" fill="none" stroke="${coin.color}" stroke-width="15" stroke-dasharray="${Math.max(0,length-2)} ${circumference}" stroke-dashoffset="${-offset}" transform="rotate(-90 70 70)"/>`;offset+=length;return markup;}).join('');
  return `<div class="donut-wrap analytics-donut"><svg viewBox="0 0 140 140" role="img" aria-label="Data distribution by coin"><circle cx="70" cy="70" r="54" fill="none" stroke="#28323d" stroke-width="15"/>${slices}</svg><div class="donut-center"><strong>6.0 TB</strong><small>Total</small></div></div>`;
}
function renderBars(range){const data=rangeSeries(range);$('#analytics-bars').innerHTML=barChart({first:data.ingest,second:data.egress,labels:data.labels});}

export function renderAnalytics(){
  $('#page-content').innerHTML=`<div class="metric-grid compact-metrics analytics-kpis"><div class="metric-card"><div class="metric-label">Data Ingested</div><div class="metric-value">104.6<small>TB</small></div><div class="metric-foot trend positive">▲ +6.2% vs prev. period</div></div><div class="metric-card"><div class="metric-label">Data Egressed</div><div class="metric-value">71.3<small>TB</small></div><div class="metric-foot trend positive">▲ +3.1% vs prev. period</div></div><div class="metric-card"><div class="metric-label">Avg Ingest Speed</div><div class="metric-value">1.21<small>GB/s</small></div><div class="metric-foot trend positive">▲ +0.04 vs prev. period</div></div><div class="metric-card"><div class="metric-label">Cache Hit Ratio</div><div class="metric-value">94.2<small>%</small></div><div class="metric-foot trend positive">▲ +1.1% vs prev. period</div></div></div>
    <div class="content-grid analytics-grid"><article class="panel analytics-chart-panel"><div class="panel-header panel-header-wrap"><h2>Ingest vs Egress</h2><div class="analytics-tools"><span><i class="legend-dot blue"></i>Ingest</span><span><i class="legend-dot orange"></i>Egress</span><div class="range-segment" id="analytics-range"><button class="active" data-range="24h">24H</button><button data-range="7d">7D</button><button data-range="30d">30D</button></div></div></div><div id="analytics-bars"></div></article><article class="panel"><div class="panel-header"><h2>Data by Coin</h2></div><div class="coin-distribution">${donutMarkup()}<div class="distribution-legend">${coins.map(c=>`<div><i style="--coin-color:${c.color}"></i><strong>${c.symbol}</strong><span>${c.share}%</span><small>${(c.share*.06).toFixed(2)} TB</small></div>`).join('')}</div></div></article></div>
    <article class="panel"><div class="panel-header"><h2>Top Nodes by Throughput</h2></div><div class="table-scroll"><table class="data-table"><thead><tr><th>Node</th><th>Throughput</th><th>Latency</th><th>Uptime</th></tr></thead><tbody>${topNodes.map(([name,tp,lat,uptime])=>`<tr><td><strong>${name}</strong></td><td><div class="table-meter"><div class="progress"><span class="progress-fill fill-blue" style="width:${(tp/7).toFixed(1)}%"></span></div><span>${tp} MB/s</span></div></td><td>${lat} ms</td><td>${uptime}</td></tr>`).join('')}</tbody></table></div></article>`;
  $('#analytics-range').onclick=event=>{const button=event.target.closest('[data-range]');if(!button)return;$('#analytics-range').querySelectorAll('button').forEach(x=>x.classList.toggle('active',x===button));renderBars(button.dataset.range);};
  renderBars('24h');
}
