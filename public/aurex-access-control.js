(function(){
'use strict';
const STORE='aurex-department-user-permissions-v1';
const defs=[['reports','View financial reports'],['banking','View banking and ledger'],['transactions','Record transactions'],['workingCapital','Manage working capital'],['cashForecasts','View cash-flow forecasts'],['sensitive','View sensitive financial information'],['charts','View financial graphs and charts'],['exports','Export financial reports']];
const defaults=()=>Object.fromEntries(defs.map(x=>[x[0],false]));
const role=()=>document.body.dataset.demoRole||'user';
function read(){try{return Object.assign(defaults(),JSON.parse(localStorage.getItem(STORE)||'{}'))}catch(e){return defaults()}}
function save(v){try{localStorage.setItem(STORE,JSON.stringify(v));return true}catch(e){return false}}
function styles(){if(document.getElementById('aurex-access-style'))return;const s=document.createElement('style');s.id='aurex-access-style';s.textContent=
'#aurex-user-access{margin-top:22px;padding-top:18px;border-top:1px solid var(--line)}'+
'#aurex-user-access h3{margin:0 0 6px;font-size:17px}'+
'#aurex-user-access .access-intro,.aurex-access-note{color:var(--mute);font-size:12px;line-height:1.5}'+
'.aurex-access-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:11px 0;border-bottom:1px solid var(--line)}'+
'.aurex-access-row>span{font-size:13px}'+
'.aurex-permission-toggle{border:0;border-radius:999px;width:76px;height:34px;padding:3px;display:flex;align-items:center;justify-content:flex-start;gap:5px;cursor:pointer;color:#fff;font-size:10px;font-weight:800;flex:0 0 auto;transition:background .18s ease}'+
'.aurex-permission-toggle[aria-pressed=false]{background:#d64545}'+
'.aurex-permission-toggle[aria-pressed=true]{background:#159765;justify-content:flex-end}'+
'.aurex-permission-toggle .knob{width:26px;height:26px;border-radius:50%;background:#fff;box-shadow:0 1px 3px #0002}'+
'.aurex-permission-toggle .state{min-width:22px;text-align:center}'+

'body[data-demo-role=user] #finance-workspace-container .chart-card:not([data-user-chart-access]),body[data-demo-role=user] #finance-workspace-container .finance-overview-insight,body[data-demo-role=user] #finance-workspace-container #autonomy-monitor,body[data-demo-role=user] #finance-workspace-container #autonomy-monitor-card{display:none!important}'+
'@media(prefers-reduced-motion:reduce){.aurex-permission-toggle{transition:none}}';document.head.append(s)}
function renderToggle(b,v){b.setAttribute('aria-pressed',String(!!v));const t=b.querySelector('.state');if(t)t.textContent=v?'YES':'NO'}
function buildSettings(){if(!['admin','developer'].includes(role()))return;const host=document.getElementById('settings-panel');if(!host||document.getElementById('aurex-user-access'))return;const section=document.createElement('section');section.id='aurex-user-access';const h=document.createElement('h3');h.textContent='User Access Management';const intro=document.createElement('p');intro.className='access-intro';intro.textContent='Manage additional permissions for all Users in your department. No employee selection is required; changes apply department-wide.';section.append(h,intro);
if(role()==='admin'){
 const createTitle=document.createElement('h4');createTitle.textContent='Create workspace account';createTitle.style.cssText='margin:16px 0 8px;font-size:14px';
 const createIntro=document.createElement('p');createIntro.className='access-intro';createIntro.textContent='Create the Developer and User accounts from here. The existing Admin account is already configured.';
 const form=document.createElement('form');form.id='aurex-role-account-form';form.style.cssText='display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;align-items:end;margin:10px 0 16px';
 const field=(labelText,control)=>{const label=document.createElement('label');label.textContent=labelText;label.style.cssText='display:grid;gap:5px;font-size:12px;color:var(--mute)';control.style.cssText='width:100%;min-height:40px;padding:9px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--ink)';label.append(control);return label};
 const roleSelect=document.createElement('select');roleSelect.innerHTML='<option value="developer">Developer</option><option value="admin" disabled>Admin · already configured</option><option value="user">User</option>';
 const email=document.createElement('input');email.type='email';email.required=true;email.maxLength=180;email.autocomplete='off';email.placeholder='name@company.com';
 const password=document.createElement('input');password.type='password';password.required=true;password.minLength=12;password.maxLength=128;password.autocomplete='new-password';password.placeholder='At least 12 characters';
 const submit=document.createElement('button');submit.type='submit';submit.className='btn';submit.textContent='Create account';
 const status=document.createElement('p');status.className='access-intro';status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.style.gridColumn='1 / -1';
 form.append(field('Account role',roleSelect),field('Work email',email),field('Temporary password',password),submit,status);
 form.addEventListener('submit',async event=>{event.preventDefault();submit.disabled=true;status.textContent='Creating account…';try{const headers={'Content-Type':'application/json'};if(window.aurexCsrfToken)headers['X-AUREX-CSRF']=window.aurexCsrfToken;const response=await fetch('/api/auth/create-account',{method:'POST',headers,body:JSON.stringify({role:roleSelect.value,email:email.value.trim(),password:password.value})});const data=await response.json().catch(()=>({error:'The server returned an unreadable response.'}));if(!response.ok)throw new Error(data.error||'Account creation failed.');status.textContent=data.message||roleSelect.value+' account created.';email.value='';password.value='';}catch(error){status.textContent=error.message;}finally{submit.disabled=false;}});
 section.append(createTitle,createIntro,form);
}
[['Basic invoicing access (view, create and edit invoices)','YES']].forEach(([label,value])=>{const row=document.createElement('div');row.className='aurex-access-row';const l=document.createElement('span');l.textContent=label;const v=document.createElement('strong');v.textContent=value;v.style.cssText='color:#159765;font-size:12px';row.append(l,v);section.append(row)});
const perms=read();defs.forEach(([key,label])=>{const row=document.createElement('div');row.className='aurex-access-row';const l=document.createElement('span');l.textContent=label;const b=document.createElement('button');b.type='button';b.className='aurex-permission-toggle';b.dataset.permission=key;b.setAttribute('aria-label',label);const knob=document.createElement('i');knob.className='knob';knob.setAttribute('aria-hidden','true');const state=document.createElement('b');state.className='state';b.append(knob,state);renderToggle(b,perms[key]);b.addEventListener('click',()=>{const next=read();next[key]=!next[key];save(next);renderToggle(b,next[key]);apply()});row.append(l,b);section.append(row)});
const note=document.createElement('p');note.className='aurex-access-note';note.textContent='Green / YES enables the feature for Department Users. Red / NO restricts it in this prototype. Basic invoicing remains enabled and cannot be switched off.';section.append(note);host.insertBefore(section,host.children[1]||null)}
function apply(){
 styles();
 const isUser=role()==='user',p=read();
 if(isUser){
  const allowed={overview:true,invoices:true,documents:true,banking:!!(p.banking||p.transactions),'working-capital':!!p.workingCapital,intelligence:false,activity:true};
  document.querySelectorAll('#finance-workspace-container [data-finance-tab]').forEach(button=>{
   const key=button.dataset.financeTab;
   button.hidden=!allowed[key];
   button.setAttribute('aria-hidden',String(!allowed[key]));
  });
  document.querySelectorAll('#finance-workspace-container .chart-card').forEach(x=>{x.hidden=!p.charts;x.toggleAttribute('data-user-chart-access',p.charts)});
  const report=document.getElementById('reports-open');if(report)report.hidden=true;
  const monitor=document.getElementById('autonomy-monitor');if(monitor)monitor.hidden=true;
  const health=document.getElementById('autonomy-monitor-card');if(health)health.hidden=true;
  const active=document.querySelector('#finance-workspace-container [role=tab][aria-selected=true]');
  if(active&&active.hidden)window.aurexSelectFinanceTab?.('overview',{keepScroll:true});
 }else{
  document.querySelectorAll('#finance-workspace-container [data-finance-tab],#finance-workspace-container .chart-card').forEach(x=>{x.hidden=false;x.removeAttribute('aria-hidden')});
  const report=document.getElementById('reports-open');if(report)report.hidden=false;
  const monitor=document.getElementById('autonomy-monitor');if(monitor)monitor.hidden=false;
  const health=document.getElementById('autonomy-monitor-card');if(health)health.hidden=false;
 }
}

function applyPlanningSettingsVisibility(){
 const user=role()==='user';
 ['Recurring cash-flow assumptions','Annual budgets & company targets'].forEach(title=>{
  const heading=Array.from(document.querySelectorAll('#settings-panel h2')).find(el=>(el.textContent||'').trim()===title);
  if(heading&&heading.parentElement){heading.parentElement.hidden=user;heading.parentElement.setAttribute('aria-hidden',String(user))}
 });
}
function freezeUserPlanningSettings(){
 if(role()!=='user')return;
 ['recurring-label','recurring-direction','recurring-amount','recurring-start','recurring-interval','recurring-add','budget-label','budget-metric','budget-amount','budget-start','budget-end','budget-target-form'].forEach(id=>{const el=document.getElementById(id);if(el){el.disabled=true;el.setAttribute('aria-disabled','true')}});
 ['recurring-list','budget-targets-list'].forEach(id=>{const host=document.getElementById(id);if(host)host.querySelectorAll('button,input,select,textarea').forEach(el=>{el.disabled=true;el.setAttribute('aria-disabled','true')})});
 const recurring=document.getElementById('recurring-list');if(recurring)recurring.style.opacity='.72';
 const budgets=document.getElementById('budget-targets-list');if(budgets)budgets.style.opacity='.72';
}
function init(){styles();buildSettings();apply();applyPlanningSettingsVisibility();freezeUserPlanningSettings();document.getElementById('settings-open')?.addEventListener('click',buildSettings,true);new MutationObserver(()=>{buildSettings();apply();applyPlanningSettingsVisibility();freezeUserPlanningSettings()}).observe(document.body,{attributes:true,attributeFilter:['data-demo-role'],childList:true,subtree:true});['recurring-list','budget-targets-list'].forEach(id=>{const host=document.getElementById(id);if(host)new MutationObserver(freezeUserPlanningSettings).observe(host,{childList:true,subtree:true})});}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();