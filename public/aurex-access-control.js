(function(){
'use strict';
const featureDefs=[
 ['reports','View financial reports','finance.reports'],
 ['banking','View banking and ledger','finance.banking'],
 ['transactions','Record transactions','finance.activity'],
 ['workingCapital','Manage working capital','finance.working_capital'],
 ['cashForecasts','View cash-flow forecasts','finance.intelligence'],
 ['sensitive','View sensitive financial documents','finance.documents'],
 ['charts','View financial graphs and charts','finance.charts'],
 ['clients','View client records','finance.clients'],
 ['settings','Manage Finance settings','finance.settings']
];
const featureKeys=['finance.overview','finance.invoices','finance.documents','finance.banking','finance.working_capital','finance.intelligence','finance.charts','finance.activity','finance.reports','finance.clients','finance.settings'];
const role=()=>document.body.dataset.demoRole||'user';
const defaults=()=>Object.fromEntries(featureKeys.map(k=>[k,['finance.overview','finance.invoices','finance.documents','finance.clients'].includes(k)]));
let permissionState=defaults(),departmentUsers=[],loading=false,userPermissionLoad=null;
function csrf(){return window.aurexCsrfToken||''}
function headers(){const h={'Content-Type':'application/json'};if(csrf())h['X-AUREX-CSRF']=csrf();return h}
async function api(path,options={}){const r=await fetch('/api'+path,{credentials:'same-origin',...options,headers:{...headers(),...(options.headers||{})}});const d=await r.json().catch(()=>({error:'Unreadable server response'}));if(!r.ok)throw new Error(d.error||('Request failed ('+r.status+')'));return d}
function styles(){if(document.getElementById('aurex-access-style'))return;const s=document.createElement('style');s.id='aurex-access-style';s.textContent=
'#aurex-user-access{margin-top:22px;padding-top:18px;border-top:1px solid var(--line)}'+
'#aurex-user-access h3{margin:0 0 6px;font-size:17px}'+
'#aurex-user-access .access-intro,#aurex-user-access .aurex-access-note{color:var(--mute);font-size:12px;line-height:1.5}'+
'.aurex-access-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:11px 0;border-bottom:1px solid var(--line)}'+
'.aurex-access-row>span{font-size:13px}'+
'.aurex-permission-toggle{position:relative;z-index:2;pointer-events:auto;touch-action:manipulation;border:0;border-radius:999px;width:76px;height:34px;padding:3px;display:flex;align-items:center;justify-content:flex-start;gap:5px;cursor:pointer;color:#fff;font-size:10px;font-weight:800;flex:0 0 auto;transition:background .18s ease}'+
'.aurex-permission-toggle[aria-pressed=false]{background:#d64545}'+
'.aurex-permission-toggle[aria-pressed=true]{background:#159765;justify-content:flex-end}'+
'.aurex-permission-toggle .knob{width:26px;height:26px;border-radius:50%;background:#fff;box-shadow:0 1px 3px #0002}'+
'.aurex-permission-toggle .state{min-width:22px;text-align:center}'+
'body[data-demo-role=user] #finance-workspace-container .chart-card:not([data-user-chart-access]),body[data-demo-role=user] #finance-workspace-container .finance-overview-insight,body[data-demo-role=user] #finance-workspace-container #autonomy-monitor,body[data-demo-role=user] #finance-workspace-container #autonomy-monitor-card{display:none!important}'+
'@media(prefers-reduced-motion:reduce){.aurex-permission-toggle{transition:none}}';document.head.append(s)}
function renderToggle(button,value){button.setAttribute('aria-pressed',String(!!value));const state=button.querySelector('.state');if(state)state.textContent=value?'YES':'NO'}
function renderPermissionRows(section,status){
 const old=section.querySelector('.aurex-permission-list');if(old)old.remove();
 const list=document.createElement('div');list.className='aurex-permission-list';
 for(const [key,label,feature] of featureDefs){
  const row=document.createElement('div');row.className='aurex-access-row';
  const text=document.createElement('span');text.textContent=label;
  const button=document.createElement('button');button.type='button';button.className='aurex-permission-toggle';button.dataset.feature=feature;button.setAttribute('aria-label',label);
  const knob=document.createElement('i');knob.className='knob';knob.setAttribute('aria-hidden','true');
  const state=document.createElement('b');state.className='state';button.append(knob,state);
  renderToggle(button,permissionState[feature]);
  button.disabled=loading||departmentUsers.length===0;
  button.addEventListener('click',async()=>{
   const next={...permissionState,[feature]:!permissionState[feature]};
   button.disabled=true;status.textContent='Saving department permissions…';
   try{
    const payload={...next,'finance.invoices':true};
    const results=await Promise.all(departmentUsers.map(user=>api('/account/users/'+encodeURIComponent(user.id)+'/feature-permissions',{method:'PUT',body:JSON.stringify({permissions:payload})})));
    permissionState=next;renderToggle(button,next[feature]);button.disabled=false;status.textContent='Saved for '+results.length+' Finance User account(s). Existing sessions were revoked; users must sign in again.';
   }catch(error){status.textContent='Could not save permissions: '+error.message;button.disabled=false;}
  });
  row.append(text,button);list.append(row);
 }
 section.append(list);
}
async function loadDepartmentPermissions(section,status){
 loading=true;status.textContent='Loading saved department permissions…';
 try{
  const accountData=await api('/account/users');
  departmentUsers=(accountData.users||[]).filter(u=>u.active&&u.role==='user'&&(u.departments||[]).includes('finance'));
  if(departmentUsers.length){
   const all=await Promise.all(departmentUsers.map(u=>api('/account/users/'+encodeURIComponent(u.id)+'/feature-permissions')));
   permissionState=defaults();
   for(const feature of featureKeys)permissionState[feature]=all.every(x=>x.permissions?.[feature]===true);
  }else permissionState=defaults();
  status.textContent=departmentUsers.length?('Applies to all '+departmentUsers.length+' active Finance User account(s).'):'No active Finance User accounts yet. New Users receive basic invoicing/document access; restricted features stay disabled by default.';
 }catch(error){status.textContent='Could not load saved permissions: '+error.message;departmentUsers=[];}
 finally{loading=false;renderPermissionRows(section,status);}
}
function buildSettings(){
 if(!['admin','developer'].includes(role()))return;
 const host=document.getElementById('settings-panel');if(!host||document.getElementById('aurex-user-access'))return;
 const section=document.createElement('section');section.id='aurex-user-access';
 const h=document.createElement('h3');h.textContent='User Access Management';
 const intro=document.createElement('p');intro.className='access-intro';intro.textContent='Manage Finance feature access for every active User in this department. Changes are saved to the server and apply to all existing Finance Users; no employee selection is required.';
 section.append(h,intro);
 if(role()==='admin'){
  const title=document.createElement('h4');title.textContent='Create workspace account';title.style.cssText='margin:16px 0 8px;font-size:14px';
  const description=document.createElement('p');description.className='access-intro';description.textContent='Create User accounts or provision the protected Developer account with the platform bootstrap secret configured in Render. The existing Admin account cannot be duplicated.';
  const form=document.createElement('form');form.id='aurex-role-account-form';form.style.cssText='display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;align-items:end;margin:10px 0 16px';
  const field=(labelText,control)=>{const label=document.createElement('label');label.textContent=labelText;label.style.cssText='display:grid;gap:5px;font-size:12px;color:var(--mute)';control.style.cssText='width:100%;min-height:40px;padding:9px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink)';label.append(control);return label};
  const roleSelect=document.createElement('select');roleSelect.innerHTML='<option value="developer">Developer · protected bootstrap</option><option value="admin" disabled>Admin · already configured</option><option value="user">User</option>';
  const email=document.createElement('input');email.type='email';email.required=true;email.maxLength=180;email.autocomplete='off';email.placeholder='name@company.com';
  const password=document.createElement('input');password.type='password';password.required=true;password.minLength=12;password.maxLength=128;password.autocomplete='new-password';password.placeholder='At least 12 characters';
  const bootstrapSecret=document.createElement('input');bootstrapSecret.type='password';bootstrapSecret.minLength=32;bootstrapSecret.maxLength=512;bootstrapSecret.autocomplete='off';bootstrapSecret.placeholder='AUREX_PLATFORM_BOOTSTRAP_SECRET from Render';
  const bootstrapSecretField=field('Platform bootstrap secret',bootstrapSecret);bootstrapSecretField.hidden=roleSelect.value!=='developer'||role()!=='admin';bootstrapSecret.required=!bootstrapSecretField.hidden;
  roleSelect.addEventListener('change',()=>{bootstrapSecretField.hidden=roleSelect.value!=='developer'||role()!=='admin';bootstrapSecret.required=!bootstrapSecretField.hidden;});
  const submit=document.createElement('button');submit.type='submit';submit.className='btn';submit.textContent='Create account';
  const createStatus=document.createElement('p');createStatus.className='access-intro';createStatus.setAttribute('role','status');createStatus.setAttribute('aria-live','polite');createStatus.style.gridColumn='1 / -1';
  form.append(field('Account role',roleSelect),field('Work email',email),field('Temporary password',password),bootstrapSecretField,submit,createStatus);
  form.addEventListener('submit',async event=>{event.preventDefault();submit.disabled=true;createStatus.textContent='Creating account…';try{const payload={email:email.value.trim(),password:password.value};let data;if(roleSelect.value==='developer'&&role()==='admin'){data=await api('/auth/bootstrap-developer',{method:'POST',headers:{'X-AUREX-PLATFORM-BOOTSTRAP':bootstrapSecret.value},body:JSON.stringify(payload)});}else{data=await api('/account/users',{method:'POST',body:JSON.stringify({...payload,role:roleSelect.value})});}createStatus.textContent=data.message||roleSelect.value+' account created.';email.value='';password.value='';bootstrapSecret.value='';await loadDepartmentPermissions(section,status);}catch(error){createStatus.textContent=error.message;}finally{submit.disabled=false;}});
  section.append(title,description,form);
 }
 const basic=document.createElement('div');basic.className='aurex-access-row';const basicLabel=document.createElement('span');basicLabel.textContent='Basic invoicing access (view, create and edit invoices)';const basicValue=document.createElement('strong');basicValue.textContent='YES';basicValue.style.cssText='color:#159765;font-size:12px';basic.append(basicLabel,basicValue);section.append(basic);
 const status=document.createElement('p');status.className='aurex-access-note';status.setAttribute('role','status');status.setAttribute('aria-live','polite');section.append(status);
 host.insertBefore(section,host.children[1]||null);
 loadDepartmentPermissions(section,status);
}
async function applyUserPermissions(){
 try{
  const data=await api('/permissions/me'),p=data.permissions||{};
  const allowed={overview:!!p['finance.overview'],invoices:!!p['finance.invoices'],documents:!!p['finance.documents'],banking:!!p['finance.banking'],'working-capital':!!p['finance.working_capital'],intelligence:!!p['finance.intelligence'],activity:!!p['finance.activity']};
  document.querySelectorAll('#finance-workspace-container [data-finance-tab]').forEach(button=>{const key=button.dataset.financeTab;button.hidden=!allowed[key];button.setAttribute('aria-hidden',String(!allowed[key]));});
  document.querySelectorAll('#finance-workspace-container .chart-card').forEach(card=>{card.hidden=!p['finance.charts'];card.toggleAttribute('data-user-chart-access',!!p['finance.charts']);});
  const report=document.getElementById('reports-open');if(!p['finance.reports']){if(report)report.hidden=true;}else if(report)report.hidden=false;
  const clients=document.getElementById('clients-open');if(clients)clients.hidden=!p['finance.clients'];
  const cashKpis=document.getElementById('kpis');if(cashKpis)cashKpis.hidden=!p['finance.intelligence'];
  const ledgerSummary=document.getElementById('ledger-live-summary');if(ledgerSummary)ledgerSummary.hidden=!p['finance.intelligence'];
  const aiInsights=document.getElementById('ins');if(aiInsights?.closest('.card'))aiInsights.closest('.card').hidden=!p['finance.intelligence'];
  const monitor=document.getElementById('autonomy-monitor');if(monitor)monitor.hidden=!p['finance.intelligence'];
  const health=document.getElementById('autonomy-monitor-card');if(health)health.hidden=!p['finance.intelligence'];
  const active=document.querySelector('#finance-workspace-container [role=tab][aria-selected=true]');if(active&&active.hidden)window.aurexSelectFinanceTab?.('overview',{keepScroll:true});
  return p;
 }catch(error){
  window.__aurexPermissionLoadError=String(error&&error.message||error);
  document.querySelectorAll('#finance-workspace-container [data-finance-tab]').forEach(button=>{button.hidden=!['overview','invoices','documents'].includes(button.dataset.financeTab);});
  document.querySelectorAll('#finance-workspace-container .chart-card').forEach(card=>{card.hidden=true;card.removeAttribute('data-user-chart-access')});
  const cashKpis=document.getElementById('kpis');if(cashKpis)cashKpis.hidden=true;
  const ledgerSummary=document.getElementById('ledger-live-summary');if(ledgerSummary)ledgerSummary.hidden=true;
  const aiInsights=document.getElementById('ins');if(aiInsights?.closest('.card'))aiInsights.closest('.card').hidden=true;
  const report=document.getElementById('reports-open');if(report)report.hidden=true;
  const clients=document.getElementById('clients-open');if(clients)clients.hidden=false;
  return {'finance.overview':true,'finance.invoices':true,'finance.documents':true,'finance.clients':true,'finance.banking':false,'finance.working_capital':false,'finance.intelligence':false,'finance.activity':false,'finance.reports':false,'finance.charts':false,'finance.settings':false};
 }
}
window.aurexApplyUserPermissions=()=>{if(!userPermissionLoad)userPermissionLoad=applyUserPermissions().finally(()=>{userPermissionLoad=null;});return userPermissionLoad;};
function apply(){
 styles();const isUser=role()==='user';
 if(isUser){const report=document.getElementById('reports-open');if(report)report.hidden=true;window.aurexApplyUserPermissions();}
 else{
  document.querySelectorAll('#finance-workspace-container [data-finance-tab],#finance-workspace-container .chart-card').forEach(x=>{x.hidden=false;x.removeAttribute('aria-hidden')});
  const report=document.getElementById('reports-open');if(report)report.hidden=false;
  const clients=document.getElementById('clients-open');if(clients)clients.hidden=false;
  const monitor=document.getElementById('autonomy-monitor');if(monitor)monitor.hidden=false;
  const health=document.getElementById('autonomy-monitor-card');if(health)health.hidden=false;
  const cashKpis=document.getElementById('kpis');if(cashKpis)cashKpis.hidden=false;
  const ledgerSummary=document.getElementById('ledger-live-summary');if(ledgerSummary)ledgerSummary.hidden=false;
  const aiInsights=document.getElementById('ins');if(aiInsights?.closest('.card'))aiInsights.closest('.card').hidden=false;
 }
}
function applyPlanningSettingsVisibility(){const user=role()==='user';['Recurring cash-flow assumptions','Annual budgets & company targets'].forEach(title=>{const heading=Array.from(document.querySelectorAll('#settings-panel h2')).find(el=>(el.textContent||'').trim()===title);if(heading&&heading.parentElement){heading.parentElement.hidden=user;heading.parentElement.setAttribute('aria-hidden',String(user));}})}
function freezeUserPlanningSettings(){if(role()!=='user')return;['recurring-label','recurring-direction','recurring-amount','recurring-start','recurring-interval','recurring-add','budget-label','budget-metric','budget-amount','budget-start','budget-end','budget-target-form'].forEach(id=>{const el=document.getElementById(id);if(el){el.disabled=true;el.setAttribute('aria-disabled','true');}});['recurring-list','budget-targets-list'].forEach(id=>{const host=document.getElementById(id);if(host)host.querySelectorAll('button,input,select,textarea').forEach(el=>{el.disabled=true;el.setAttribute('aria-disabled','true');});});}
function init(){styles();buildSettings();apply();applyPlanningSettingsVisibility();freezeUserPlanningSettings();document.getElementById('settings-open')?.addEventListener('click',buildSettings,true);new MutationObserver(()=>{buildSettings();apply();applyPlanningSettingsVisibility();freezeUserPlanningSettings();}).observe(document.body,{attributes:true,attributeFilter:['data-demo-role'],childList:true,subtree:true});}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();