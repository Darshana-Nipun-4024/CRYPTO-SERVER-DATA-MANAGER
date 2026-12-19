import { clusters } from '../data/mockData.js';
import { $, clamp, escapeHtml, progressBar } from '../lib/dom.js';
import { toast } from '../components/toast.js';

const specs={
  'array-01':{read:412,write:188,uptime:'142d 07h',scrub:'3 days ago',smart:[['Reallocated Sectors',2,'0'],['Pending Sectors',2,'0'],['Power-On Hours',62,'31,240 h'],['Seek Error Rate',4,'0.02%']]},
  'array-02':{read:365,write:151,uptime:'142d 07h',scrub:'5 days ago',smart:[['Reallocated Sectors',2,'0'],['Pending Sectors',2,'0'],['Power-On Hours',58,'28,905 h'],['Seek Error Rate',3,'0.01%']]},
  'array-03':{read:4820,write:2910,uptime:'64d 11h',scrub:'1 day ago',smart:[['Media Errors',2,'0'],['Available Spare',96,'96%'],['Power-On Hours',27,'13,420 h'],['Wear Leveling',12,'12% used']]}
};
let selected=clusters[0].id;
let scrubTimer=null,scrubProgress=0;

function circle(percent){const c=2*Math.PI*54;return `<div class="cluster-donut"><svg viewBox="0 0 140 140"><circle cx="70" cy="70" r="54" fill="none" stroke="#303a46" stroke-width="15"/><circle cx="70" cy="70" r="54" fill="none" stroke="#3996dc" stroke-width="15" stroke-dasharray="${(c*percent/100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 70 70)"/></svg><div><strong>${percent}%</strong><small>used</small></div></div>`;}
function listCard(cluster){const percent=Math.round(cluster.used/cluster.capacity*100);return `<button type="button" class="cluster-choice ${cluster.id===selected?'selected':''}" data-cluster-select="${cluster.id}"><div class="cluster-choice-head"><span class="drive-icon">▤</span><span><strong>${escapeHtml(cluster.name)}</strong><small>${escapeHtml(cluster.type)} · ${cluster.mount} · ${cluster.filesystem}</small></span><span class="badge badge-green">Healthy</span></div><div class="cluster-capacity-line"><span>${cluster.used.toFixed(1)} / ${cluster.capacity.toFixed(1)} TB</span><strong>${percent}% · ${cluster.temperature}°C</strong></div>${progressBar(percent,cluster.id==='array-01'?'blue':'green')}</button>`;}
function detail(cluster){const data=specs[cluster.id],p=Math.round(cluster.used/cluster.capacity*100);return `<div class="cluster-detail-top">${circle(p)}<div><strong class="cluster-capacity-value">${cluster.used.toFixed(1)} / ${cluster.capacity.toFixed(1)} TB</strong><p>${(cluster.capacity-cluster.used).toFixed(1)} TB free · ${escapeHtml(cluster.type)} · ${cluster.mount}</p><div class="detail-badges"><span class="badge badge-green">Healthy</span><span class="badge badge-blue">Online</span><span class="badge badge-neutral">Last scrub: ${data.scrub}</span></div></div></div><div class="cluster-attributes"><div><small>Mount Point</small><strong>${cluster.mount}</strong></div><div><small>Filesystem</small><strong>${cluster.filesystem}</strong></div><div><small>Drives</small><strong>${cluster.drives}</strong></div><div><small>Free Space</small><strong>${(cluster.capacity-cluster.used).toFixed(1)} TB</strong></div><div><small>IOPS (R / W)</small><strong>${data.read.toLocaleString()} / ${data.write.toLocaleString()}</strong></div><div><small>Temperature</small><strong>${cluster.temperature}°C</strong></div><div><small>Uptime</small><strong>${data.uptime}</strong></div><div><small>Last Scrub</small><strong>${data.scrub}</strong></div></div><div class="section-label">SMART Health</div>${data.smart.map(([label,value,text])=>`<div class="smart-health-row"><span>${label}</span><div class="progress"><span class="progress-fill ${value>=55?'fill-orange':'fill-green'}" style="width:${value}%"></span></div><strong>${text}</strong></div>`).join('')}<div class="scrub-progress" ${scrubTimer?`data-running="true"`:''} ${scrubTimer?'':'hidden'}><div class="scrub-label"><span>Scrubbing array…</span><strong>${Math.round(scrubProgress)}%</strong></div>${progressBar(scrubProgress,'green')}</div><div class="detail-actions"><button class="button button-primary" data-cluster-action="scrub" ${scrubTimer?'disabled':''}>Run Scrub</button><button class="button button-outline" data-cluster-action="rebalance">Rebalance</button><button class="button button-quiet" data-cluster-action="export">Export Report</button></div>`;}

export function disposeClusters(){if(scrubTimer){clearInterval(scrubTimer);scrubTimer=null;scrubProgress=0;}}

export function renderClusters(){
 const current=clusters.find(c=>c.id===selected)||clusters[0];
 $('#page-content').innerHTML=`<div class="cluster-layout screenshot-cluster-layout"><article class="panel"><div class="panel-header"><h2>Storage Clusters</h2><span class="badge badge-blue">3 arrays</span></div><div class="cluster-list">${clusters.map(listCard).join('')}</div></article><article class="panel cluster-detail-panel"><div class="panel-header"><h2>Cluster Details — ${escapeHtml(current.name)} (${escapeHtml(current.type)})</h2><span class="badge badge-green">Healthy</span></div><div id="cluster-detail-content">${detail(current)}</div></article></div>`;
 $('#page-content').onclick=event=>{
   const pick=event.target.closest('[data-cluster-select]');if(pick){selected=pick.dataset.clusterSelect;renderClusters();return;}
   const action=event.target.closest('[data-cluster-action]')?.dataset.clusterAction;if(!action)return;
   const cluster=clusters.find(c=>c.id===selected);
   if(action==='scrub'){
     if(scrubTimer)return;scrubProgress=0;toast(`Scrub started on ${cluster.name}`,'info');
     scrubTimer=setInterval(()=>{scrubProgress=Math.min(100,scrubProgress+Math.random()*4+1.4);const host=$('#cluster-detail-content');if(host)host.innerHTML=detail(cluster);if(scrubProgress>=100){clearInterval(scrubTimer);scrubTimer=null;specs[cluster.id].scrub='Just now';toast(`${cluster.name} scrub completed — no errors found`,'success');if(host)host.innerHTML=detail(cluster);}},240);
   }
   if(action==='rebalance')toast(`Rebalance scheduled for ${cluster.name}`,'warning');
   if(action==='export'){const rows=[['Cluster',cluster.name],['Type',cluster.type],['Mount',cluster.mount],['Filesystem',cluster.filesystem],['Capacity TB',cluster.capacity],['Used TB',cluster.used],['Temperature C',cluster.temperature]];const csv=rows.map(row=>row.map(x=>`"${String(x).replaceAll('"','""')}"`).join(',')).join('\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download=`${cluster.id}-report.csv`;a.click();URL.revokeObjectURL(a.href);toast('Cluster report exported','success');}
 };
}
