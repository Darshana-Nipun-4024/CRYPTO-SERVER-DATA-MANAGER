import { $, escapeHtml } from '../lib/dom.js';
import { load, save } from '../lib/storage.js';
import { toast } from '../components/toast.js';

const templates=[
  {name:'Failover to replica',description:'Drain the primary cluster and promote the replica.',steps:['Check replica health','Approve failover window','Drain primary cluster','Promote replica','Notify #ops']},
  {name:'Rotate API keys',description:'Roll every API key and verify client access.',steps:['Approve key rotation','Rotate keys','Verify client access','Notify security']},
  {name:'Rebalance cluster',description:'Spread blocks evenly across HDD 01 and HDD 02.',steps:['Check utilization < 85%','Start rebalance','Confirm balance','Notify #storage']},
  {name:'Rolling node reboot',description:'Reboot all nodes in batches without dropping streams.',steps:['Drain nodes (rolling)','Reboot batch of 4','All nodes online','Notify #ops']}
];
const saved=load('runbooks',{items:templates.map((t,i)=>({...t,id:`runbook-${i+1}`,enabled:i<3,runs:[12,4,7,2][i],last:['3d ago','11d ago','5d ago','never'][i]})),history:[]});
if(!saved.items.some(item=>item.name==='Rolling node reboot'))saved.items.push({...templates[3],id:'runbook-4',enabled:false,runs:2,last:'never'});
const persist=()=>save('runbooks',saved);
let running=false;

function modal(title,body,actions){
 const root=document.createElement('div');root.className='app-modal-overlay';root.innerHTML=`<section class="app-modal"><header><h2>${escapeHtml(title)}</h2><button class="modal-x" data-dismiss>×</button></header><div class="app-modal-body">${body}</div><footer>${actions}</footer></section>`;
 root.addEventListener('click',event=>{if(event.target===root||event.target.closest('[data-dismiss]'))root.remove();});document.body.append(root);return root;
}
function renderHistory(){const body=$('#runbook-history');if(!body)return;body.innerHTML=saved.history.length?saved.history.slice(0,15).map(item=>`<tr><td>${escapeHtml(item.time)}</td><td>${escapeHtml(item.name)}</td><td><span class="badge ${item.result==='ok'?'badge-green':item.result==='aborted'?'badge-amber':'badge-red'}">${item.result}</span></td><td>${item.duration}</td></tr>`).join(''):'<tr><td colspan="4"><div class="empty-state">No runs yet — press Run on any runbook.</div></td></tr>';}
function renderList(){
 const host=$('#runbook-list');if(!host)return;
 host.innerHTML=saved.items.length?saved.items.map(item=>`<div class="runbook-row"><div class="runbook-copy"><div class="runbook-title">${escapeHtml(item.name)} <span class="badge ${item.enabled?'badge-green':'badge-neutral'}">${item.enabled?'enabled':'disabled'}</span></div><p>${escapeHtml(item.description||'')}</p><small>${item.steps.length} steps · ${item.runs||0} runs · last ${escapeHtml(item.last||'never')}</small></div><div class="runbook-actions"><button class="switch ${item.enabled?'on':''}" role="switch" aria-checked="${item.enabled}" data-run-action="toggle" data-run-id="${item.id}"></button><button class="button button-small button-primary" data-run-action="run" data-run-id="${item.id}">Run</button><button class="button button-small" data-run-action="edit" data-run-id="${item.id}">Edit</button><button class="button button-small" data-run-action="duplicate" data-run-id="${item.id}">Duplicate</button><button class="button button-small button-danger" data-run-action="delete" data-run-id="${item.id}">Delete</button></div></div>`).join(''):'<div class="empty-state">No runbooks. Start with a template.</div>';
 $('#runbook-count').textContent=saved.items.length;$('#runbook-enabled').textContent=`${saved.items.filter(x=>x.enabled).length} enabled`;$('#runbook-total-runs').textContent=saved.items.reduce((sum,item)=>sum+(item.runs||0),0);const ok=saved.history.filter(item=>item.result==='ok').length;$('#runbook-success').textContent=saved.history.length?`${Math.round(ok/saved.history.length*100)}%`:'100%';$('#runbook-run-count').textContent=`last ${saved.history.length} runs`;
 renderHistory();
}
function editRunbook(item){
 const draft=item?JSON.parse(JSON.stringify(item)):{id:`runbook-${Date.now()}`,name:'',description:'',steps:[''],enabled:true,runs:0,last:'never'};
 const root=modal(item?'Edit runbook':'New runbook',`<label class="form-field"><span>Name</span><input class="text-input" id="edit-run-name" value="${escapeHtml(draft.name)}"></label><label class="form-field"><span>Description</span><input class="text-input" id="edit-run-description" value="${escapeHtml(draft.description||'')}"></label><div class="section-label">Steps</div><div class="runbook-step-editor" id="runbook-step-editor">${draft.steps.map((step,index)=>`<div class="runbook-edit-step"><input class="text-input" data-step="${index}" value="${escapeHtml(step)}" placeholder="Step name"><button class="button button-small button-danger" data-remove-step="${index}">×</button></div>`).join('')}</div><button class="button button-small" id="add-runbook-step">＋ Add step</button>`,`<button class="button" data-dismiss>Cancel</button><button class="button button-primary" id="save-runbook">Save runbook</button>`);
 const stepsHost=root.querySelector('#runbook-step-editor');
 root.addEventListener('input',event=>{if(event.target.matches('[data-step]'))draft.steps[+event.target.dataset.step]=event.target.value;});
 root.addEventListener('click',event=>{
  const remove=event.target.closest('[data-remove-step]');if(remove){draft.steps.splice(+remove.dataset.removeStep,1);stepsHost.innerHTML=draft.steps.map((step,index)=>`<div class="runbook-edit-step"><input class="text-input" data-step="${index}" value="${escapeHtml(step)}" placeholder="Step name"><button class="button button-small button-danger" data-remove-step="${index}">×</button></div>`).join('');}
  if(event.target.closest('#add-runbook-step')){draft.steps.push('');const index=draft.steps.length-1;stepsHost.insertAdjacentHTML('beforeend',`<div class="runbook-edit-step"><input class="text-input" data-step="${index}" value="" placeholder="Step name"><button class="button button-small button-danger" data-remove-step="${index}">×</button></div>`);}
  if(event.target.closest('#save-runbook')){draft.name=root.querySelector('#edit-run-name').value.trim();draft.description=root.querySelector('#edit-run-description').value.trim();draft.steps=[...stepsHost.querySelectorAll('[data-step]')].map(x=>x.value.trim()).filter(Boolean);if(!draft.name||!draft.steps.length){toast('Enter a runbook name and at least one step','warning');return;}if(item)Object.assign(item,draft);else saved.items.push(draft);persist();renderList();root.remove();toast('Runbook saved','success');}
 });
}
async function runBook(item){
 if(running){toast('Another runbook is already running','warning');return;}
 running=true;
 const root=modal(`Runbook — ${item.name}`,`<div class="run-progress-head"><span id="run-progress-label">0/${item.steps.length} steps</span><strong id="run-progress-percent">0%</strong></div><div class="progress run-progress-track"><span class="progress-fill fill-blue" id="run-progress-fill" style="width:0%"></span></div><div class="run-step-list">${item.steps.map((step,index)=>`<div class="run-step" data-step-row="${index}"><i class="step-state">•</i><div><strong>${escapeHtml(step)}</strong><small>${index===0?'health --check':'workflow step'}</small></div><span>—</span></div>`).join('')}</div>`,`<button class="button button-danger" id="abort-run">Abort</button><button class="button" data-dismiss>Close</button>`);
 let aborted=false,completed=0;
 root.querySelector('#abort-run').onclick=()=>{aborted=true;};
 for(let index=0;index<item.steps.length;index++){
  if(aborted||!root.isConnected){aborted=true;break;}
  const row=root.querySelector(`[data-step-row="${index}"]`);row?.classList.add('running');row?.querySelector('.step-state')&&(row.querySelector('.step-state').textContent='◜');
  await new Promise(resolve=>setTimeout(resolve,650+Math.random()*350));
  if(aborted||!root.isConnected){aborted=true;break;}
  row?.classList.remove('running');row?.classList.add('done');if(row){row.querySelector('.step-state').textContent='✓';row.lastElementChild.textContent='0.8s';}
  completed++;root.querySelector('#run-progress-label').textContent=`${completed}/${item.steps.length} steps`;root.querySelector('#run-progress-percent').textContent=`${Math.round(completed/item.steps.length*100)}%`;root.querySelector('#run-progress-fill').style.width=`${completed/item.steps.length*100}%`;
 }
 running=false;const result=aborted?'aborted':'ok';item.runs=(item.runs||0)+1;item.last='just now';saved.history.unshift({name:item.name,result,duration:`${completed}s`,time:new Date().toLocaleString()});saved.history.splice(40);persist();renderList();toast(aborted?'Runbook aborted':`${item.name} completed` ,aborted?'warning':'success');
}

export function renderRunbooks(){
 $('#page-content').innerHTML=`<div class="metric-grid compact-metrics"><div class="metric-card"><div class="metric-label">Runbooks</div><div class="metric-value" id="runbook-count">0</div><div class="metric-foot" id="runbook-enabled">0 enabled</div></div><div class="metric-card"><div class="metric-label">Total runs</div><div class="metric-value" id="runbook-total-runs">0</div><div class="metric-foot">All time</div></div><div class="metric-card"><div class="metric-label">Success rate</div><div class="metric-value" id="runbook-success">100%</div><div class="metric-foot" id="runbook-run-count">last 0 runs</div></div><div class="metric-card"><div class="metric-label">Awaiting approval</div><div class="metric-value">0</div><div class="metric-foot">Gated steps</div></div></div><article class="panel"><div class="panel-header panel-header-wrap"><h2>Runbooks</h2><div class="runbook-tools"><span>Templates:</span><div class="template-list">${templates.map((item,index)=>`<button class="chip" data-template="${index}">${escapeHtml(item.name)}</button>`).join('')}</div><button class="button button-primary button-small" id="new-runbook">＋ New runbook</button></div></div><div class="runbook-list" id="runbook-list"></div></article><article class="panel run-history-panel"><div class="panel-header"><h2>Run history</h2><button class="button button-small" id="clear-run-history">Clear</button></div><div class="table-scroll"><table class="data-table"><thead><tr><th>Time</th><th>Runbook</th><th>Result</th><th>Duration</th></tr></thead><tbody id="runbook-history"></tbody></table></div></article>`;
 renderList();
 $('#page-content').onclick=event=>{
  const template=event.target.closest('[data-template]');if(template){const t=templates[+template.dataset.template];saved.items.push({...JSON.parse(JSON.stringify(t)),id:`runbook-${Date.now()}`,name:`${t.name} (copy)`,enabled:true,runs:0,last:'never'});persist();renderList();toast('Template added','success');return;}
  const action=event.target.closest('[data-run-action]');if(action){const item=saved.items.find(x=>x.id===action.dataset.runId);if(!item)return;switch(action.dataset.runAction){case'toggle':item.enabled=!item.enabled;persist();renderList();break;case'run':void runBook(item);break;case'edit':editRunbook(item);break;case'duplicate':saved.items.push({...JSON.parse(JSON.stringify(item)),id:`runbook-${Date.now()}`,name:`${item.name} (copy)`,runs:0,last:'never'});persist();renderList();break;case'delete':saved.items=saved.items.filter(x=>x!==item);persist();renderList();toast('Runbook deleted','warning');break;}return;}
  if(event.target.closest('#new-runbook'))editRunbook(null);
  if(event.target.closest('#clear-run-history')){saved.history.splice(0);persist();renderHistory();}
 };
}
