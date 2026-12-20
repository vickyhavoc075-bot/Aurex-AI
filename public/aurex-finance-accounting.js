(function(){
'use strict';
const money=(minor,currency='INR')=>new Intl.NumberFormat('en-IN',{style:'currency',currency}).format(Number(minor||0)/100);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const request=async(path,options={})=>{const response=await fetch('/api'+path,{...options,headers:{'Content-Type':'application/json',...(options.headers||{})}});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Finance request failed.');return data};
function init(){
 const tabs=document.getElementById('finance-workspace-tabs'),panels=document.getElementById('finance-workspace-panels');
 if(!tabs||!panels||document.getElementById('finance-tab-accounting'))return;
 const tab=document.createElement('button');tab.type='button';tab.id='finance-tab-accounting';tab.dataset.financeTab='accounting';tab.setAttribute('role','tab');tab.setAttribute('aria-controls','finance-panel-accounting');tab.setAttribute('aria-selected','false');tab.tabIndex=-1;tab.textContent='Accounting';tabs.append(tab);
 const panel=document.createElement('section');panel.className='finance-view-panel';panel.id='finance-panel-accounting';panel.dataset.financePanel='accounting';panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',tab.id);panel.hidden=true;panels.append(panel);
 tab.addEventListener('click',()=>select());
 function select(){panels.querySelectorAll('[data-finance-panel]').forEach(x=>x.hidden=x!==panel);tabs.querySelectorAll('[data-finance-tab]').forEach(x=>{const active=x===tab;x.setAttribute('aria-selected',String(active));x.tabIndex=active?0:-1});tab.focus({preventScroll:true});loadAll()}
 const style=document.createElement('style');style.textContent=`
 #finance-panel-accounting .acct-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
 #finance-panel-accounting .acct-card{border:1px solid var(--line);border-radius:12px;padding:14px;background:var(--surface);min-width:0}
 #finance-panel-accounting h3{font:600 16px Georgia,serif;margin:0 0 8px;color:var(--ink)}
 #finance-panel-accounting p{font-size:12px;color:var(--mute);line-height:1.5}
 #finance-panel-accounting label{display:block;font-size:11px;color:var(--mute);margin:8px 0 4px}
 #finance-panel-accounting input,#finance-panel-accounting select,#finance-panel-accounting textarea{width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:7px;padding:8px;background:var(--bg);color:var(--ink);font:12px inherit}
 #finance-panel-accounting button.acct-action{border:1px solid var(--line);border-radius:7px;background:var(--accent);color:white;padding:8px 12px;font:600 12px inherit;cursor:pointer;margin-top:10px}
 #finance-panel-accounting button:disabled{opacity:.5;cursor:wait}
 #finance-panel-accounting .acct-list{font-size:12px;display:grid;gap:7px;margin-top:10px}
 #finance-panel-accounting .acct-row{border-top:1px solid var(--line);padding:8px 0;display:flex;justify-content:space-between;gap:8px;align-items:center}
 #finance-panel-accounting .acct-status{font-size:10px;color:var(--mute)}
 #finance-panel-accounting .acct-message{min-height:18px;font-size:11px;color:var(--accent);margin-top:8px}
 @media(max-width:700px){#finance-panel-accounting .acct-grid{grid-template-columns:1fr}}
 `;document.head.append(style);
 panel.innerHTML=`
 <div class="finance-view-intro"><div><h2>Accounting operations</h2><p>Payroll, recurring documents, credit/debit notes, FX valuation and financial-period controls. Posting actions are restricted by the server to Finance administrators.</p></div></div>
 <div class="acct-grid">
 <section class="acct-card"><h3>Payroll runs</h3><p>Create a monthly India payroll run from registered employee IDs. Amounts are integer paise. Statutory rates and employee-specific TDS inputs must be checked before approval.</p>
 <label>Payroll JSON payload</label><textarea id="acct-payroll-json" rows="7" spellcheck="false" placeholder='{"periodStart":"2026-12-01","periodEnd":"2026-12-31","paymentDate":"2027-01-05","statutoryDueDates":{"EPFO":"2027-01-15","ESIC":"2027-01-15","KARNATAKA_COMMERCIAL_TAXES":"2027-01-20","INCOME_TAX":"2027-01-07"},"employees":[{"employeeId":"...","earnings":[{"code":"basic","amountMinor":3000000}],"pfWagesMinor":2000000,"esiWagesMinor":2000000,"pfCovered":true,"esiCovered":true,"stateCode":"KA","incomeTaxTdsMinor":10000}]}'></textarea>
 <button class="acct-action" id="acct-payroll-create">Create payroll draft</button><div class="acct-message" id="acct-payroll-msg" aria-live="polite"></div><div class="acct-list" id="acct-payroll-list">Loading payroll…</div></section>
 <section class="acct-card"><h3>Recurring invoices and bills</h3><form id="acct-recurring-form">
 <label>Document type</label><select name="documentType"><option value="customer_invoice">Customer invoice</option><option value="supplier_bill">Supplier bill</option></select>
 <label>Customer / supplier key</label><input name="partyKey" required maxlength="160">
 <label>Amount (₹)</label><input name="amount" type="number" min="0.01" step="0.01" required>
 <label>GST / tax amount (₹)</label><input name="tax" type="number" min="0" step="0.01" value="0">
 <label>Frequency</label><select name="frequency"><option>monthly</option><option>weekly</option><option>quarterly</option><option>yearly</option></select>
 <label>Next generation date</label><input name="nextRunDate" type="date" required>
 <label>Due date offset (days)</label><input name="dueDateOffsetDays" type="number" min="0" max="365" value="30">
 <button class="acct-action" type="submit">Create recurring schedule</button></form><div class="acct-message" id="acct-recurring-msg" aria-live="polite"></div><div class="acct-list" id="acct-recurring-list">Loading schedules…</div></section>
 <section class="acct-card"><h3>Accounting periods</h3><form id="acct-period-form">
 <label>Period name</label><input name="periodName" required placeholder="FY 2026–27">
 <label>Start date</label><input name="startDate" type="date" required>
 <label>End date</label><input name="endDate" type="date" required>
 <button class="acct-action" type="submit">Create period</button></form><div class="acct-message" id="acct-period-msg" aria-live="polite"></div><div class="acct-list" id="acct-period-list">Loading periods…</div></section>
 <section class="acct-card"><h3>Credit / debit notes</h3><form id="acct-note-form">
 <label>Note type</label><select name="noteType"><option value="credit">Credit note</option><option value="debit">Debit note</option></select>
 <label>Party type</label><select name="direction"><option value="customer">Customer</option><option value="supplier">Supplier</option></select>
 <label>Party key</label><input name="partyKey" required>
 <label>Original posted journal ID</label><input name="originalJournalId" required>
 <label>Note number</label><input name="noteNumber" required>
 <label>Gross amount (₹)</label><input name="amount" type="number" min="0.01" step="0.01" required>
 <label>Tax amount (₹)</label><input name="tax" type="number" min="0" step="0.01" value="0">
 <label>Reason</label><input name="reason" required maxlength="500">
 <button class="acct-action" type="submit">Post linked note</button></form><div class="acct-message" id="acct-note-msg" aria-live="polite"></div><div class="acct-list" id="acct-note-list">Loading notes…</div></section>
 <section class="acct-card"><h3>FX revaluation</h3><p>Uses dated Frankfurter / ECB reference rates. Supply the foreign balance and its statement or subledger evidence reference; the system will reject stale or unsupported rates.</p><form id="acct-fx-form">
 <label>Foreign currency</label><input name="foreignCurrency" required maxlength="3" placeholder="USD">
 <label>Monetary ledger account code</label><input name="accountCode" required placeholder="1100">
 <label>Foreign balance (in minor units)</label><input name="foreignBalanceMinor" type="number" min="1" step="1" required>
 <label>Prior valuation date</label><input name="priorDate" type="date" required>
 <label>Closing valuation date</label><input name="valuationDate" type="date" required>
 <label>Balance evidence source</label><select name="balanceSource"><option value="bank_statement">Bank statement</option><option value="customer_subledger">Customer subledger</option><option value="supplier_subledger">Supplier subledger</option><option value="loan_register">Loan register</option><option value="manual_reconciled">Manually reconciled</option></select>
 <label>Evidence reference</label><input name="evidenceReference" required maxlength="240">
 <button class="acct-action" type="submit">Calculate and post revaluation</button></form><div class="acct-message" id="acct-fx-msg" aria-live="polite"></div></section>
 <section class="acct-card"><h3>Loan register</h3><p>Loan schedules can be created only when a matching loan receipt has already been posted to the ledger.</p><div class="acct-list" id="acct-loan-list">Loading loans…</div></section>
 </div>`;
 const fmt=(value,currency='INR')=>money(value,currency);
 const show=(id,message)=>{const el=document.getElementById(id);if(el)el.textContent=message};
 const list=(id,items,render)=>{const el=document.getElementById(id);if(!el)return;el.replaceChildren();if(!items.length){el.textContent='No records yet.';return}items.forEach(item=>{const row=document.createElement('div');row.className='acct-row';const left=document.createElement('div'),right=document.createElement('div');left.innerHTML=render(item);right.className='acct-status';right.textContent=item.status||'';row.append(left,right);el.append(row)})};
 async function loadAll(){
  try{const d=await request('/finance/payroll/runs');list('acct-payroll-list',d.runs||[],x=>'<b>'+esc(x.period_start)+' · '+esc(x.status)+'</b><div>'+fmt(x.net_pay_minor,x.currency)+' net payable</div><div>'+esc(x.id)+'</div>')}
  catch(e){show('acct-payroll-list',e.message)}
  try{const d=await request('/finance/recurring');list('acct-recurring-list',d.schedules||[],x=>'<b>'+esc(x.document_type)+' · '+esc(x.party_key)+'</b><div>Next '+esc(x.next_run_date)+' · '+esc(x.frequency)+'</div>')}
  catch(e){show('acct-recurring-list',e.message)}
  try{const d=await request('/finance/periods');list('acct-period-list',d.periods||[],x=>'<b>'+esc(x.period_name)+'</b><div>'+esc(x.start_date)+' → '+esc(x.end_date)+'</div><div>'+esc(x.closing_journal_id||'')+'</div>')}
  catch(e){show('acct-period-list',e.message)}
  try{const d=await request('/finance/notes');list('acct-note-list',d.notes||[],x=>'<b>'+esc(x.note_number)+' · '+esc(x.direction)+' '+esc(x.note_type)+'</b><div>'+fmt(x.amount_minor,x.currency)+' · '+esc(x.party_key)+'</div>')}
  catch(e){show('acct-note-list',e.message)}
  try{const d=await request('/finance/loans');list('acct-loan-list',d.loans||[],x=>'<b>'+esc(x.lender_name)+' · '+esc(x.reference)+'</b><div>'+fmt(x.outstanding_principal_minor,x.currency)+' outstanding · '+esc(x.maturity_date)+'</div>')}
  catch(e){show('acct-loan-list',e.message)}
 }
 document.getElementById('acct-payroll-create').addEventListener('click',async e=>{const button=e.currentTarget;button.disabled=true;try{const payload=JSON.parse(document.getElementById('acct-payroll-json').value);const d=await request('/finance/payroll/runs',{method:'POST',body:JSON.stringify(payload)});show('acct-payroll-msg','Draft created: '+d.id+' · Net '+fmt(d.netPayMinor));await loadAll()}catch(err){show('acct-payroll-msg',err.message)}finally{button.disabled=false}});
 document.getElementById('acct-recurring-form').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,button=form.querySelector('button');button.disabled=true;try{const v=Object.fromEntries(new FormData(form));const toMinor=x=>Math.round(Number(x||0)*100);const d=await request('/finance/recurring',{method:'POST',body:JSON.stringify({documentType:v.documentType,partyKey:v.partyKey,frequency:v.frequency,intervalCount:1,nextRunDate:v.nextRunDate,currency:'INR',template:{amountMinor:toMinor(v.amount),taxMinor:toMinor(v.tax),dueDateOffsetDays:Number(v.dueDateOffsetDays),expectedDateOffsetDays:Number(v.dueDateOffsetDays),purchaseAccountCode:'5100',taxTreatment:'nonrecoverable'}})});show('acct-recurring-msg','Schedule created: '+d.id);form.reset();await loadAll()}catch(err){show('acct-recurring-msg',err.message)}finally{button.disabled=false}});
 document.getElementById('acct-period-form').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,button=form.querySelector('button');button.disabled=true;try{const v=Object.fromEntries(new FormData(form));const d=await request('/finance/periods',{method:'POST',body:JSON.stringify(v)});show('acct-period-msg','Period created: '+d.periodName);form.reset();await loadAll()}catch(err){show('acct-period-msg',err.message)}finally{button.disabled=false}});
 document.getElementById('acct-note-form').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,button=form.querySelector('button');button.disabled=true;try{const v=Object.fromEntries(new FormData(form));const toMinor=x=>Math.round(Number(x||0)*100);const d=await request('/finance/notes',{method:'POST',body:JSON.stringify({...v,amountMinor:toMinor(v.amount),taxMinor:toMinor(v.tax)})});show('acct-note-msg','Note posted: '+d.noteId+' · Journal '+d.journalId);form.reset();await loadAll()}catch(err){show('acct-note-msg',err.message)}finally{button.disabled=false}});
 document.getElementById('acct-fx-form').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,button=form.querySelector('button');button.disabled=true;try{const v=Object.fromEntries(new FormData(form));v.foreignCurrency=v.foreignCurrency.toUpperCase();v.foreignBalanceMinor=Number(v.foreignBalanceMinor);const d=await request('/finance/fx/revalue',{method:'POST',body:JSON.stringify(v)});show('acct-fx-msg','Posted '+d.journalId+' · FX difference '+fmt(d.differenceBaseMinor));}catch(err){show('acct-fx-msg',err.message)}finally{button.disabled=false}});
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();