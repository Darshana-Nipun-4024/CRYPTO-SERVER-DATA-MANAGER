import { coins, clusters, nodes } from '../data/mockData.js';
import { $, escapeHtml } from '../lib/dom.js';
import { load, save } from '../lib/storage.js';

const saved = load('query-saved', [
  { name: 'Hot nodes', query: 'nodes where cpu > 80' },
  { name: 'Non-online nodes', query: 'nodes where status != online' }
]);
const history = load('query-history', []);
const presets = [
  ['Hot nodes','nodes where cpu > 80'], ['Not online','nodes where status != online'],
  ['Critical alerts','alerts where severity = critical'], ['Coins','coins'],
  ['Storage','storage.utilization(24h)'], ['Streams','streams(1h)'],
  ['Backups','backups'], ['Cost','cost']
];
const help = `nodes [where field operator value] [limit N] — fields: name, role, status, cpu, ram, net, temp, ip, region\nalerts [where field operator value] — fields: severity, source, title, ack, resolved, age\ncoins · storage.utilization(24h) · streams(1h) · backups · cost · help`;
const demoAlerts = [
  { severity:'warning', source:'Storage', title:'HDD 02 read latency spike', ack:false, resolved:false, age:'4m ago' },
  { severity:'info', source:'Sync', title:'SOL ledger snapshot is catching up', ack:true, resolved:false, age:'9m ago' },
  { severity:'critical', source:'Node', title:'node-09 heartbeat delayed', ack:false, resolved:false, age:'18m ago' }
];
const costRows = [
  { category:'Compute', detail:'24 validator / indexer nodes', usage:24, unit:'nodes', monthly:432 },
  { category:'Block storage', detail:'RAID 5 arrays', usage:5, unit:'TB', monthly:225 },
  { category:'NVMe cache', detail:'Hot ledger cache', usage:1, unit:'TB', monthly:120 },
  { category:'Network egress', detail:'Public + peer traffic', usage:9, unit:'TB', monthly:810 },
  { category:'API & indexing', detail:'RPC + archive queries', usage:1, unit:'plan', monthly:95 }
];

function datasets(kind) {
  if (kind === 'nodes') return nodes.map((n,i)=>({name:n.name,role:n.role.toLowerCase(),status:n.status.toLowerCase(),cpu:n.cpu,ram:n.memory,net:Math.round(120+((i*41)%480)),temp:n.temperature,ip:`10.24.${1+(i>>3)}.${11+i}`,region:['ap-southeast-1','eu-central-1','us-east-1','ap-south-1'][i%4]}));
  if (kind === 'alerts') return demoAlerts;
  if (kind === 'coins') return coins.map(c=>({symbol:c.symbol,share:`${c.share}%`,status:c.status.toLowerCase(),enabled:c.active}));
  if (kind === 'backups') {
    const workspace=load('workspace',{snapshots:[]});
    return (workspace.snapshots||[]).map(x=>({id:x.id,cluster:x.cluster,type:x.type,size_gb:x.size,age:x.age,verified:x.verified}));
  }
  if (kind === 'cost') return costRows;
  if (kind === 'clusters') return clusters.map(c=>({name:c.name,type:c.type,capacity_tb:c.capacity,used_tb:c.used,temperature:c.temperature,health:c.health.toLowerCase()}));
  return [];
}

function queryData(query) {
  const source=query.trim().replace(/;$/,'');
  const lower=source.toLowerCase();
  if (!source) throw new Error('Enter a query or choose a preset.');
  if (lower==='help') return {text:help};
  const match=lower.match(/^(nodes|alerts|coins|backups|cost|clusters)(?:\s+where\s+(\w+)\s*(>=|<=|!=|>|<|=)\s*"?([^\"]+?)"?)?(?:\s+limit\s+(\d+))?$/);
  if (match) {
    const [,kind,field,operator,rawValue,limitText]=match;
    let rows=datasets(kind);
    if (field) {
      if (!rows.length || !(field in rows[0])) throw new Error(`Unknown field “${field}” for ${kind}.`);
      const numeric=rawValue!=='' && Number.isFinite(Number(rawValue));
      const expected=numeric?Number(rawValue):rawValue.replace(/^"|"$/g,'').toLowerCase();
      rows=rows.filter(row=>{
        const value=row[field];
        if(numeric){const n=Number(value);return operator==='>'?n>expected:operator==='<'?n<expected:operator==='>='?n>=expected:operator==='<='?n<=expected:operator==='='?n===expected:n!==expected;}
        const actual=String(value).toLowerCase();return operator==='='?actual===expected:operator==='!='?actual!==expected:false;
      });
    }
    if(limitText) rows=rows.slice(0,Math.min(1000,Number(limitText)));
    return {rows};
  }
  const interval=lower.match(/^(storage\.utilization|streams)\((\d+)(h|d)\)$/);
  if(interval){
    const [,type,amount,unit]=interval;const total=Math.max(2,Math.min(720,Number(amount)*(unit==='d'?24:1)));const points=Array.from({length:total},(_,i)=>{
      const wave=Math.sin(i*.47)*.12+Math.sin(i*.19)*.08;
      return type==='streams'?{time:`${i}${unit}`,ingest:Math.round(850+((i*71)%410)+wave*100),egress:Math.round(550+((i*43)%270)+wave*70)}:{time:`${i}${unit}`,used:Number((2.1+i/(total-1)*2.7+wave).toFixed(2))};
    });
    return {rows:points,chart:type==='streams'?'streams':'storage',unit:type==='streams'?'MB/s':'TB'};
  }
  throw new Error(`Unknown query “${source}”. Type help to see supported queries.`);
}

function formatCell(value){
  if(typeof value==='boolean')return `<span class="badge ${value?'badge-green':'badge-neutral'}">${value?'yes':'no'}</span>`;
  const text=String(value??'');const lower=text.toLowerCase();
  if(['online','healthy','true'].includes(lower))return `<span class="badge badge-green">${escapeHtml(text)}</span>`;
  if(['offline','critical','failed'].includes(lower))return `<span class="badge badge-red">${escapeHtml(text)}</span>`;
  if(['warning','maintenance'].includes(lower))return `<span class="badge badge-amber">${escapeHtml(text)}</span>`;
  return escapeHtml(text);
}

function tableMarkup(rows){
  if(!rows.length)return '<div class="empty-state">No rows returned.</div>';
  const columns=Object.keys(rows[0]);
  return `<div class="table-scroll"><table class="data-table query-table"><thead><tr>${columns.map(c=>`<th>${escapeHtml(c.replaceAll('_',' '))}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${columns.map(c=>`<td>${formatCell(row[c])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function chartMarkup(rows, type){
  const width=640,height=208,left=45,right=12,top=14,bottom=28,max=Math.max(...rows.flatMap(r=>type==='streams'?[r.ingest,r.egress]:[r.used]))*1.1;
  const x=i=>left+i/Math.max(1,rows.length-1)*(width-left-right),y=v=>top+(height-top-bottom)*(1-v/max);
  const grid=Array.from({length:5},(_,i)=>{const yy=top+(height-top-bottom)*i/4;return `<line x1="${left}" y1="${yy}" x2="${width-right}" y2="${yy}" stroke="rgba(255,255,255,.08)"/><text x="${left-7}" y="${yy+4}" text-anchor="end" fill="#8f9bad" font-size="10">${(max*(4-i)/4).toFixed(type==='storage'?1:0)}</text>`}).join('');
  const series=type==='streams'?[['ingest','#3996dc'],['egress','#e6893e']]:[['used','#3996dc']];
  const paths=series.map(([key,color])=>{const d=rows.map((r,i)=>`${i?'L':'M'} ${x(i).toFixed(1)} ${y(r[key]).toFixed(1)}`).join(' ');return `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`}).join('');
  const labels=rows.map((r,i)=>i%Math.max(1,Math.round(rows.length/8))===0?`<text x="${x(i)}" y="${height-6}" text-anchor="middle" fill="#8492a1" font-size="9">${escapeHtml(r.time)}</text>`:'').join('');
  return `<div class="query-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Query chart">${grid}${paths}${labels}</svg></div><div class="chart-legend">${series.map(([key,color])=>`<span><i class="legend-dot" style="background:${color}"></i>${key}</span>`).join('')}</div>`;
}

function renderSaved(){
  const host=$('#saved-query-list'),historyHost=$('#query-history');if(!host||!historyHost)return;
  host.innerHTML=saved.length?saved.map((item,index)=>`<div class="saved-query"><div><strong>${escapeHtml(item.name)}</strong><code>${escapeHtml(item.query)}</code></div><div class="saved-actions"><button class="button button-small" data-saved-run="${index}">Run</button><button class="button button-small button-danger" data-saved-delete="${index}" aria-label="Delete saved query">×</button></div></div>`).join(''):'<div class="empty-state">No saved queries.</div>';
  historyHost.innerHTML=history.length?history.slice(0,12).map((item,index)=>`<button class="query-history-item" data-history="${index}"><code>${escapeHtml(item.query)}</code><span>${item.rows} rows · ${item.elapsed} ms · ${escapeHtml(item.time)}</span></button>`).join(''):'<div class="empty-state">No queries run yet.</div>';
}

export function renderQuery(){
  $('#page-content').innerHTML=`<article class="panel query-editor-panel"><div class="panel-header panel-header-wrap"><div><h2>Query Console</h2></div><div class="query-actions"><span class="hint">Ctrl/⌘ + Enter to run</span><button class="button button-small" id="save-query">Save</button><button class="button button-primary button-small" id="run-query">Run</button></div></div><div class="query-presets" id="query-presets">${presets.map(([label,query])=>`<button class="chip" data-query="${escapeHtml(query)}">${escapeHtml(label)}</button>`).join('')}</div><textarea class="query-input" id="query-input" spellcheck="false" placeholder="nodes where cpu > 80"></textarea><div class="query-result" id="query-result"><div class="empty-state">Run a query or pick a preset above.</div></div></article><div class="content-grid query-lower"><article class="panel"><div class="panel-header"><div><h2>Saved queries</h2></div></div><div class="query-list" id="saved-query-list"></div></article><article class="panel"><div class="panel-header"><div><h2>History</h2></div><button class="button button-small" id="clear-query-history">Clear</button></div><div class="query-list" id="query-history"></div></article></div>`;
  const input=$('#query-input'),result=$('#query-result');
  const run=()=>{
    const start=performance.now();
    try{
      const data=queryData(input.value);const elapsed=Math.max(1,Math.round(performance.now()-start));
      if(data.text)result.innerHTML=`<pre class="query-output">${escapeHtml(data.text)}</pre>`;
      else if(data.chart)result.innerHTML=`${chartMarkup(data.rows,data.chart)}<div class="query-meta">${data.rows.length} data points · unit ${data.unit}</div>`;
      else result.innerHTML=`${tableMarkup(data.rows)}<div class="query-meta">${data.rows.length} row(s) · ${elapsed} ms</div>`;
      history.unshift({query:input.value.trim(),rows:data.rows?.length??0,elapsed,time:new Date().toLocaleTimeString()});history.splice(25);save('query-history',history);renderSaved();
    }catch(error){result.innerHTML=`<div class="query-error">${escapeHtml(error.message)}</div>`;}
  };
  $('#run-query').onclick=run;
  input.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();run();}});
  $('#query-presets').onclick=event=>{const button=event.target.closest('[data-query]');if(!button)return;input.value=button.dataset.query;run();};
  $('#save-query').onclick=()=>{if(!input.value.trim())return;const name=prompt('Name this query:');if(!name?.trim())return;saved.push({name:name.trim(),query:input.value.trim()});save('query-saved',saved);renderSaved();};
  $('#saved-query-list').onclick=event=>{const runButton=event.target.closest('[data-saved-run]');const deleteButton=event.target.closest('[data-saved-delete]');if(runButton){input.value=saved[+runButton.dataset.savedRun].query;run();}if(deleteButton){saved.splice(+deleteButton.dataset.savedDelete,1);save('query-saved',saved);renderSaved();}};
  $('#query-history').onclick=event=>{const button=event.target.closest('[data-history]');if(button){input.value=history[+button.dataset.history].query;run();}};
  $('#clear-query-history').onclick=()=>{history.splice(0);save('query-history',history);renderSaved();};
  renderSaved();
}
