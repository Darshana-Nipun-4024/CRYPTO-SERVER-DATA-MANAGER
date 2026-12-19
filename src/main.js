import './styles.css';
import { $ } from './lib/dom.js';
import { mountShell, setActiveNav } from './features/navigation.js';
import { renderOverview } from './features/overview.js';
import { renderNodes, renderSync } from './features/operations.js';
import { renderClusters, disposeClusters } from './features/clusters.js';
import { renderAnalytics } from './features/analytics.js';
import { renderBackup, renderCost, renderSettings } from './features/workspace.js';
import { renderRunbooks } from './features/runbooks.js';
import { renderTopology } from './features/topology.js';
import { renderGauges, disposeGauges } from './features/gauges.js';
import { renderQuery } from './features/query.js';
import { toast } from './components/toast.js';
import { load } from './lib/storage.js';

const pages = { overview: renderOverview, gauges: renderGauges, nodes: renderNodes, sync: renderSync, analytics: renderAnalytics, clusters: renderClusters, topology: renderTopology, runbooks: renderRunbooks, cost: renderCost, backup: renderBackup, query: renderQuery, settings: renderSettings };
let disposePage = null;
let lastActivity=Date.now();
let idleLocked=false;
function lockSession(){
  if(idleLocked)return;idleLocked=true;
  const overlay=document.createElement('div');overlay.className='idle-lock-overlay';overlay.id='idle-lock-overlay';overlay.innerHTML='<div><span class="brand-mark">C</span><h2>Session locked</h2><p>Signed in as A. Chen · 24/24 nodes still streaming</p><button class="button button-primary" id="unlock-session">Sign back in</button></div>';
  document.body.append(overlay);$('#unlock-session').onclick=()=>{overlay.remove();idleLocked=false;lastActivity=Date.now();toast('Welcome back, A. Chen','success');};
}
function navigate(tab) {
  const target = pages[tab] ? tab : 'overview';
  disposePage?.();
  disposeGauges();
  disposeClusters();
  disposePage = null;
  setActiveNav(target);
  disposePage = pages[target]() || null;
  $('#sidebar').classList.remove('sidebar-open');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

mountShell();
const chromePreferences=load('workspace',{side:'compact',zen:false});
if(chromePreferences.side==='open'){$('#sidebar').classList.add('sidebar-expanded');document.body.classList.add('sidebar-expanded');}
if(chromePreferences.zen){document.body.classList.add('zen-mode');$('#zen-button').textContent='Exit zen';}
window.addEventListener('hashchange', () => navigate(location.hash.slice(1)));
document.addEventListener('click', event => {
  const link = event.target.closest('[data-tab]');
  if (link) { event.preventDefault(); location.hash = link.dataset.tab; }
  if (!event.target.closest('.health-wrap')) $('#health-pop').hidden = true;
});
$('#mobile-menu').addEventListener('click', () => $('#sidebar').classList.toggle('sidebar-open'));
$('#sidebar-toggle').addEventListener('click', () => {
  const expanded=$('#sidebar').classList.toggle('sidebar-expanded');
  document.body.classList.toggle('sidebar-expanded',expanded);
  $('#sidebar-toggle').title=expanded?'Collapse sidebar':'Expand sidebar';
});
$('#health-button').addEventListener('click',event=>{event.stopPropagation();$('#health-pop').hidden=!$('#health-pop').hidden;});
$('#zen-button').addEventListener('click',()=>{const enabled=document.body.classList.toggle('zen-mode');$('#zen-button').textContent=enabled?'Exit zen':'Zen';toast(enabled?'Zen mode enabled':'Zen mode disabled','info');});
$('#print-button').addEventListener('click',()=>window.print());
$('#signout-button').addEventListener('click',()=>toast('Session remains active in this demo','info'));
window.addEventListener('keydown', event => {
  if (['INPUT','TEXTAREA','SELECT'].includes(event.target.tagName) || event.ctrlKey || event.metaKey || event.altKey) return;
  const shortcuts = { '1':'overview','2':'gauges','3':'sync','4':'analytics','5':'clusters','6':'topology','7':'runbooks','8':'backup','9':'query','0':'settings' };
  if (shortcuts[event.key]) location.hash = shortcuts[event.key];
  if(event.key.toLowerCase()==='z')$('#zen-button').click();
  if(event.key.toLowerCase()==='p')$('#print-button').click();
});

navigate(location.hash.slice(1) || 'overview');
['mousemove','keydown','click','scroll','wheel','touchstart'].forEach(name=>window.addEventListener(name,()=>{if(!idleLocked)lastActivity=Date.now();},{passive:true}));
window.setInterval(()=>{const workspaceIdle=Number(load('workspace',{idleMin:0}).idleMin)||0;const serverTimeout=Number(load('settings',{sessionTimeout:30}).sessionTimeout)||0;const idleMin=workspaceIdle||serverTimeout;if(idleMin>0&&!idleLocked&&Date.now()-lastActivity>=idleMin*60000)lockSession();},1000);

window.setInterval(() => {
  if (location.hash && location.hash !== '#overview') return;
  const stamp = document.querySelector('#api-live-status');
  if (stamp && stamp.textContent.includes('connected')) stamp.textContent = 'API connected · live prices';
}, 12000);
