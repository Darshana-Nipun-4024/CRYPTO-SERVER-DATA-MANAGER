import { coins, nodes as seedNodes } from '../data/mockData.js';
import { $, clamp, escapeHtml } from '../lib/dom.js';
import { toast } from '../components/toast.js';

const roles=['validator','storage','indexer','cache'];
const roleX={validator:330,storage:445,indexer:560,cache:675};
const clusterDefs=[{name:'HDD 01',sub:'RAID 5 · 84%',y:100,pct:84},{name:'HDD 02',sub:'RAID 5 · 76%',y:280,pct:76},{name:'HDD 03',sub:'NVMe cache · 80%',y:460,pct:80}];
const streamCoins={validator:['BTC','ETH','SOL'],storage:['BTC','ETH','ADA','DOGE','LTC'],indexer:['ETH','SOL','ADA'],cache:['BTC','SOL']};
const nodes=Array.from({length:24},(_,i)=>{const s=seedNodes[i%seedNodes.length],role=roles[i%4];return {...s,name:`node-${String(i+1).padStart(2,'0')}`,role,status:i===17?'maintenance':'online',ip:`10.24.${1+(i>>3)}.${11+i}`,region:['ap-southeast-1','eu-central-1','us-east-1','ap-south-1'][i%4],coins:streamCoins[role],net:Math.round(120+((i*43)%470)),y:62+Math.floor(i/4)*88,x:roleX[role]};});
const colors={online:'#33c474',maintenance:'#e2a047',draining:'#3996dc',offline:'#e05252'};
let selectedCoin='all',selectedRole='all',selectedNode=null,traffic=true,view={x:0,y:0,w:1040,h:560};
const bez=(x1,y1,x2,y2)=>{const mx=(x1+x2)/2;return `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;};

function drawMap(){
 const svg=$('#topology-svg');if(!svg)return;
 const activeCoins=coins.filter(c=>selectedCoin==='all'||c.symbol===selectedCoin);
 const activeNodes=nodes.filter(n=>(selectedRole==='all'||n.role===selectedRole)&&(selectedCoin==='all'||n.coins.includes(selectedCoin)));
 const coinPositions={};activeCoins.forEach((c,i)=>{coinPositions[c.symbol]={x:940,y:activeCoins.length>1?52+i*456/(activeCoins.length-1):280};});
 let links='';
 activeNodes.forEach(node=>{
   const idx=node.role==='cache'?2:node.role==='validator'?0:node.role==='indexer'?1:(Number(node.name.slice(-2))%2?0:1);const cluster=clusterDefs[idx];const d1=bez(204,cluster.y,node.x-15,node.y);
   links+=`<path class="topology-edge" data-a="${node.name}" data-b="cluster-${idx}" d="${d1}"/><path class="topology-flow ${node.status==='offline'?'flow-off':''}" data-a="${node.name}" data-b="cluster-${idx}" d="${d1}" stroke="#667586"/>`;
   node.coins.filter(sym=>coinPositions[sym]).forEach(sym=>{const d2=bez(node.x+15,node.y,coinPositions[sym].x-27,coinPositions[sym].y);const color=coins.find(c=>c.symbol===sym)?.color||'#64748b';links+=`<path class="topology-edge" data-a="${node.name}" data-b="${sym}" d="${d2}"/><path class="topology-flow" data-a="${node.name}" data-b="${sym}" d="${d2}" stroke="${color}"/>`;});
 });
 let objects='';
 clusterDefs.forEach((cluster,index)=>{objects+=`<g class="topology-cluster" data-cluster="cluster-${index}" transform="translate(28 ${cluster.y-46})"><rect width="176" height="92" rx="10" fill="#1b232d" stroke="rgba(255,255,255,.12)"/><text x="14" y="28" font-size="14" font-weight="600" fill="#f1f5f9">${cluster.name}</text><text x="14" y="47" font-size="11.5" fill="#9aa5b4">${cluster.sub}</text><rect x="14" y="62" width="148" height="6" rx="3" fill="#323a45"/><rect x="14" y="62" width="${148*cluster.pct/100}" height="6" rx="3" fill="#3996dc"/></g>`;});
 roles.forEach(role=>{objects+=`<text x="${roleX[role]}" y="26" text-anchor="middle" font-size="10" fill="#6c7787" letter-spacing="1">${role.toUpperCase()}</text>`;});
 activeNodes.forEach(node=>{objects+=`<g class="topology-node ${selectedNode===node.name?'selected':''}" data-node="${node.name}" transform="translate(${node.x} ${node.y})"><circle r="15" fill="#17202a" stroke="${colors[node.status]}" stroke-width="2"/><text y="3.5" text-anchor="middle" font-size="9.5" font-weight="600" fill="#cbd5e1">${node.name.slice(-2)}</text></g>`;});
 activeCoins.forEach(coin=>{const p=coinPositions[coin.symbol];objects+=`<g class="topology-coin" data-coin="${coin.symbol}" transform="translate(${p.x} ${p.y})"><circle r="26" fill="${coin.color}" stroke="${coin.color}" stroke-width="2"/><text y="4" text-anchor="middle" font-size="10" font-weight="700" fill="#fff">${coin.symbol}</text></g>`;});
 svg.innerHTML=`<g>${links}</g><g>${objects}</g>`;svg.setAttribute('viewBox',`${view.x} ${view.y} ${view.w} ${view.h}`);
 const shown=activeNodes.filter(n=>n.status!=='offline');const throughput=shown.reduce((sum,n)=>sum+n.net,0);const avg=shown.length?Math.round(shown.reduce((sum,n)=>sum+n.cpu,0)/shown.length):0;
 $('#topology-kpis').innerHTML=`<div class="metric-card"><div class="metric-label">Active links</div><div class="metric-value">${shown.reduce((sum,n)=>sum+n.coins.length+1,0)}</div><div class="metric-foot">node ↔ cluster ↔ stream</div></div><div class="metric-card"><div class="metric-label">Aggregate throughput</div><div class="metric-value">${(throughput/1000).toFixed(2)}<small>GB/s</small></div><div class="metric-foot trend positive">Live</div></div><div class="metric-card"><div class="metric-label">Average CPU</div><div class="metric-value">${avg}<small>%</small></div><div class="progress"><span class="progress-fill fill-blue" style="width:${avg}%"></span></div></div><div class="metric-card"><div class="metric-label">Not serving</div><div class="metric-value">${nodes.filter(n=>n.status==='offline').length}</div><div class="metric-foot trend positive">of 24 nodes</div></div>`;
 bindMapEvents();
}

function sidePanel(){
 const host=$('#topology-side');if(!host)return;
 const node=nodes.find(item=>item.name===selectedNode);
 if(!node){const top=[...nodes].sort((a,b)=>b.net-a.net).slice(0,5);host.innerHTML=`<article class="topology-side-card"><h3>Top talkers</h3>${top.map(n=>`<button class="talker-row" data-select-node="${n.name}"><span>${n.name} <small>${n.role}</small></span><strong>${n.net} MB/s</strong></button>`).join('')}</article><article class="topology-side-card"><h3>How to read</h3><p>Line colour = coin stream. Dashed motion = live traffic. Dimmed lines are filtered out. Click a node for details.</p></article>`;return;}
 const trend=Array.from({length:18},(_,i)=>({x:i*10,y:38+Math.sin(i*.8)*14+Math.sin(i*.3)*7}));const path=trend.map((p,i)=>`${i?'L':'M'} ${p.x} ${p.y}`).join(' ');
 host.innerHTML=`<article class="topology-side-card"><div class="node-detail-heading"><strong>${node.name}</strong><span class="badge ${node.status==='online'?'badge-green':'badge-amber'}">${node.status}</span></div><p>${node.role} · ${node.region} · ${node.ip}</p><div class="node-kv"><span>CPU</span><strong>${node.cpu}%</strong><span>Memory</span><strong>${node.memory}%</strong><span>Network</span><strong>${node.net} MB/s</strong><span>Temp</span><strong>${node.temperature}°C</strong></div><div class="section-label">CPU trend</div><svg class="node-spark" viewBox="0 0 180 56"><path d="${path}" fill="none" stroke="#42a1ea" stroke-width="2"/></svg><div class="section-label">Streams</div><div class="node-streams">${node.coins.map(sym=>{const c=coins.find(x=>x.symbol===sym);return `<span style="--coin:${c.color}">${sym}</span>`;}).join('')}</div><div class="detail-actions"><button class="button button-small button-primary" data-node-action="ping">Ping</button><button class="button button-small" data-node-action="copy">Copy IP</button><button class="button button-small" data-node-action="open">Open in Nodes</button></div></article>`;
}

function bindMapEvents(){
 const svg=$('#topology-svg');if(!svg||svg.dataset.bound)return;svg.dataset.bound='1';
 svg.addEventListener('mouseover',event=>{const node=event.target.closest('.topology-node');if(node)highlight(node.dataset.node);const coin=event.target.closest('.topology-coin');if(coin)highlight(coin.dataset.coin);});
 svg.addEventListener('mouseout',event=>{if(event.target.closest('.topology-node,.topology-coin'))svg.classList.remove('dimmed');});
 svg.addEventListener('click',event=>{const node=event.target.closest('.topology-node');if(node){selectedNode=node.dataset.node;drawMap();sidePanel();}});
}
function highlight(id){const svg=$('#topology-svg');if(!svg)return;svg.classList.add('dimmed');svg.querySelectorAll('.topology-edge,.topology-flow,.topology-node,.topology-coin').forEach(el=>{if(el.dataset.a===id||el.dataset.b===id||el.dataset.node===id||el.dataset.coin===id)el.classList.add('topology-highlight');else el.classList.remove('topology-highlight');});}

export function renderTopology(){
 selectedCoin='all';selectedRole='all';selectedNode=null;traffic=true;document.body.classList.remove('traffic-paused');view={x:0,y:0,w:1040,h:560};
 $('#page-content').innerHTML=`<div class="metric-grid compact-metrics topology-kpis" id="topology-kpis"></div><article class="panel topology-panel"><div class="panel-header panel-header-wrap"><div><h2>Live Network Topology</h2></div><div class="topology-tools"><div class="filter-tabs" id="topology-coins"><button class="filter-tab active" data-coin-filter="all">All streams</button>${coins.map(c=>`<button class="filter-tab" data-coin-filter="${c.symbol}">${c.symbol}</button>`).join('')}</div><select class="select-input role-select" id="topology-role"><option value="all">All roles</option>${roles.map(r=>`<option value="${r}">${r}</option>`).join('')}</select><button class="button button-small" id="traffic-toggle">Pause traffic</button></div></div><div class="topology-layout"><div class="topology-canvas" id="topology-canvas"><svg id="topology-svg" viewBox="0 0 1040 560" role="img" aria-label="Interactive network topology"></svg><div class="topology-zoom"><button class="button button-small" data-zoom="in">+</button><button class="button button-small" data-zoom="out">−</button><button class="button button-small" data-zoom="reset">Reset</button></div><div class="topology-legend"><span><i class="legend-dot green"></i>online</span><span><i class="legend-dot orange"></i>maintenance</span><span><i class="legend-dot blue"></i>draining</span><span><i class="legend-dot red"></i>offline</span></div></div><aside class="topology-side" id="topology-side"></aside></div><p class="topology-hint">Hover a node or stream to isolate its links · click a node for details · drag to pan · Ctrl + scroll to zoom</p></article>`;
 drawMap();sidePanel();
 $('#topology-coins').onclick=event=>{const button=event.target.closest('[data-coin-filter]');if(!button)return;selectedCoin=button.dataset.coinFilter;$('#topology-coins').querySelectorAll('button').forEach(item=>item.classList.toggle('active',item===button));drawMap();sidePanel();};
 $('#topology-role').onchange=event=>{selectedRole=event.target.value;drawMap();sidePanel();};
 $('#traffic-toggle').onclick=event=>{traffic=!traffic;document.body.classList.toggle('traffic-paused',!traffic);event.currentTarget.textContent=traffic?'Pause traffic':'Resume traffic';};
 $('#page-content').onclick=event=>{
   const z=event.target.closest('[data-zoom]')?.dataset.zoom;if(z){const factor=z==='in'?.8:z==='out'?1.25:1;if(z==='reset')view={x:0,y:0,w:1040,h:560};else{const nw=clamp(view.w*factor,260,1040),nh=nw*560/1040;view.x=clamp(view.x+(view.w-nw)/2,0,1040-nw);view.y=clamp(view.y+(view.h-nh)/2,0,560-nh);view.w=nw;view.h=nh;}$('#topology-svg').setAttribute('viewBox',`${view.x} ${view.y} ${view.w} ${view.h}`);return;}
   const talker=event.target.closest('[data-select-node]');if(talker){selectedNode=talker.dataset.selectNode;sidePanel();return;}
   const action=event.target.closest('[data-node-action]')?.dataset.nodeAction;if(action){const node=nodes.find(n=>n.name===selectedNode);if(action==='ping')toast(`${node.name} responded in 8 ms`,'success');if(action==='copy'){navigator.clipboard?.writeText(node.ip);toast(`Copied ${node.ip}`,'success');}if(action==='open')toast('Node inventory is available in Performance Gauges','info');}
 };
 let drag=null;
 const svg=$('#topology-svg');svg.onpointerdown=event=>{if(event.target.closest('.topology-node,.topology-coin'))return;drag={x:event.clientX,y:event.clientY,vx:view.x,vy:view.y};svg.setPointerCapture(event.pointerId);};
 svg.onpointermove=event=>{if(!drag)return;const rect=svg.getBoundingClientRect();view.x=clamp(drag.vx-(event.clientX-drag.x)*(view.w/rect.width),0,1040-view.w);view.y=clamp(drag.vy-(event.clientY-drag.y)*(view.h/rect.height),0,560-view.h);svg.setAttribute('viewBox',`${view.x} ${view.y} ${view.w} ${view.h}`);};
 svg.onpointerup=()=>{drag=null;};
 svg.onwheel=event=>{if(!event.ctrlKey&&!event.metaKey)return;event.preventDefault();const factor=event.deltaY<0?.85:1.18,nw=clamp(view.w*factor,260,1040),nh=nw*560/1040;view.x=clamp(view.x+(view.w-nw)/2,0,1040-nw);view.y=clamp(view.y+(view.h-nh)/2,0,560-nh);view.w=nw;view.h=nh;svg.setAttribute('viewBox',`${view.x} ${view.y} ${view.w} ${view.h}`);};
}
