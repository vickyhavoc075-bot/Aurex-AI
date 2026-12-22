(function(){
  'use strict';
  const byId=id=>document.getElementById(id);
  // Keep the account panel inside its own menu; native hidden state controls visibility.
  const accountMenu=document.querySelector('.account-menu');
  if(accountMenu){
    const accountTrigger=accountMenu.querySelector('.account-trigger');
    const accountDropdown=accountMenu.querySelector('.account-dropdown');
    const closeAccountMenu=()=>{
      accountMenu.classList.remove('is-open');
      if(accountDropdown){accountDropdown.hidden=true;accountDropdown.classList.remove('is-open');}
      accountTrigger?.setAttribute('aria-expanded','false');
    };
    const openAccountMenu=()=>{
      if(!accountDropdown||!accountTrigger)return;
      accountDropdown.hidden=false;
      accountMenu.classList.add('is-open');
      accountDropdown.classList.add('is-open');
      accountTrigger.setAttribute('aria-expanded','true');
    };
    closeAccountMenu();
    accountTrigger?.addEventListener('click',event=>{
      event.preventDefault();event.stopPropagation();
      if(accountMenu.classList.contains('is-open'))closeAccountMenu();else openAccountMenu();
    });
    document.addEventListener('click',event=>{
      if(!accountMenu.contains(event.target))closeAccountMenu();
    });
    document.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&accountMenu.classList.contains('is-open')){closeAccountMenu();accountTrigger?.focus();}
    });
    accountDropdown?.querySelectorAll('button.account-menu-item').forEach(item=>item.addEventListener('click',closeAccountMenu));
  }
  const department=byId('department-overlay'),command=byId('command-overlay'),search=byId('command-search'),results=byId('command-results');
  if(!department||!command||!search||!results)return;

  const routes=[
    {name:'Today dashboard',keywords:'home dashboard overview cash forecast',target:'today'},
    {name:'Department selector',keywords:'departments teams workspaces',target:'departments'},
    {name:'Finance overview',keywords:'finance dashboard cash position forecast',target:'finance'},
    {name:'Invoicing',keywords:'invoice invoices sales bills supplier billing',target:'invoices'},
    {name:'Documents',keywords:'documents upload OCR files extraction',target:'documents'},
    {name:'Banking & ledger',keywords:'banking transactions reconciliation ledger accounts',target:'banking'},
    {name:'Working capital',keywords:'working capital receivables payables collections',target:'working-capital'},
    {name:'Intelligence',keywords:'intelligence AI insights analysis recommendations finance',target:'intelligence'},
    {name:'Clients & suppliers',keywords:'clients customers suppliers directory company profiles',target:'clients'},
    {name:'Activity & audit trail',keywords:'activity history audit log recorded actions',target:'activity'},
    {name:'Reports & exports',keywords:'reports export profit loss cashflow',target:'reports'},
    {name:'Help & support',keywords:'help support ticket contact issue',target:'support'},
    {name:'User management',keywords:'users employees access permissions accounts',target:'users'},
    {name:'Change password',keywords:'password account security credentials',target:'password'},
    {name:'Settings',keywords:'settings preferences company currency appearance',target:'settings'}
  ];
  let lastFocus=null;
  let departmentOpenedFromLogin=false;
  const viewportMeta=document.querySelector('meta[name="viewport"]');
  const defaultViewportContent=viewportMeta?.getAttribute('content')||'width=1280, initial-scale=0.3, viewport-fit=cover';
  let departmentViewportActive=false;
  function setDepartmentViewport(active){
    if(!viewportMeta||departmentViewportActive===active)return;
    departmentViewportActive=active;
    viewportMeta.setAttribute('content',active
      ?'width=1280, initial-scale=0.3, minimum-scale=0.1, maximum-scale=5, user-scalable=yes, viewport-fit=cover'
      :defaultViewportContent);
  }

  // Never restore a stale deep scroll position when BUSINEST is opened or reloaded.
  try{if('scrollRestoration' in history)history.scrollRestoration='manual';}catch(error){}
  function resetInitialScroll(){
    if(location.hash)return;
    window.scrollTo({top:0,left:0,behavior:'auto'});
    window.requestAnimationFrame(()=>window.scrollTo({top:0,left:0,behavior:'auto'}));
  }
  window.addEventListener('pageshow',resetInitialScroll);
  window.addEventListener('load',resetInitialScroll,{once:true});
  function setActive(target){
    document.querySelectorAll('.sidebar-nav [data-view]').forEach(button=>{
      const active=button.dataset.view===target;
      button.classList.toggle('active',active);
      if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
    });
  }
  function closeCommand(){
    const wasOpen=command.classList.contains('open');
    command.classList.remove('open');
    if(wasOpen&&lastFocus&&lastFocus.isConnected&&!lastFocus.closest('[hidden]')&&typeof lastFocus.focus==='function')lastFocus.focus();
  }
  function openCommand(){
    lastFocus=document.activeElement;
    command.classList.add('open');
    search.value='';
    renderResults('');
    window.setTimeout(()=>search.focus(),30);
  }
  function renderResults(query){
    const term=String(query||'').trim().toLowerCase();
    const matches=routes.filter(route=>(route.name+' '+route.keywords).toLowerCase().includes(term));
    results.replaceChildren();
    if(!matches.length){
      const empty=document.createElement('div');
      empty.className='command-hint';
      empty.textContent='No matching page found. Try Finance, Clients, Documents or Settings.';
      results.append(empty);
      return;
    }
    matches.forEach(route=>{
      const button=document.createElement('button');
      button.type='button';
      button.dataset.target=route.target;
      button.textContent='⌁  '+route.name;
      button.addEventListener('click',()=>navigate(route.target));
      results.append(button);
    });
  }
  function navigate(target){
    const employee=window.aurexEmployee,canFinance=employee&&(employee.role==='developer'||(employee.departments||[]).includes('finance'));
    const financeTargets=['today','finance','invoices','documents','banking','working-capital','intelligence','activity','clients','reports'];
    if(employee&&!canFinance&&financeTargets.includes(target)){return;}
    if(employee&&target==='settings'&&!canFinance&&!['admin','developer'].includes(employee.role)){return;}
    if(employee&&target==='users'&&!['admin','developer'].includes(employee.role)){return;}
    if(target!=='reports'&&byId('reports-panel')&&!byId('reports-panel').hidden)byId('reports-back')?.click();
    if(target!=='settings'&&byId('settings-panel')&&!byId('settings-panel').hidden)byId('settings-back')?.click();
    closeCommand();
    const homeTargets=['today','finance','departments','invoices','documents','banking','working-capital','intelligence','clients','activity','support','users','password'];
    if(homeTargets.includes(target))window.returnToBusinestHome?.();
    const activeTarget=target==='finance'||target==='departments'?'departments':['invoices','documents','banking','working-capital','clients','support','users','password'].includes(target)?'today':target;
    setActive(activeTarget);
    if(target==='departments'){
      setDepartmentViewport(true);
      lastFocus=document.activeElement;
      department.classList.add('open');
      department.querySelector('[data-department]')?.focus();
      return;
    }
    if(target==='command'){openCommand();return;}
    if(target==='finance'){const openFinance=()=>{if(typeof window.aurexSelectFinanceTab!=='function')return;window.aurexSelectFinanceTab('overview');window.scrollTo({top:0,left:0,behavior:'auto'});};if(typeof window.aurexSelectFinanceTab==='function')openFinance();else window.addEventListener('aurex:finance-ready',openFinance,{once:true});return;}
    if(target==='today'){window.scrollTo({top:0,left:0,behavior:'auto'});return;}
    if(target==='settings'){byId('settings-open')?.click();return;}
    if(target==='reports'){byId('reports-open')?.click();return;}
    if(target==='clients'){byId('clients-open')?.click();return;}
    if(target==='support'){byId('account-support')?.click();return;}
    if(target==='users'){byId('account-users-open')?.click();return;}
    if(target==='password'){byId('account-password-open')?.click();return;}
    if(['invoices','documents','banking','working-capital','intelligence','activity'].includes(target)){window.aurexSelectFinanceTab?.(target==='activity'?'activity':target);return;}
  }
  function closeDepartment(){
    department.classList.remove('open');
    setDepartmentViewport(false);
    if(departmentOpenedFromLogin){
      departmentOpenedFromLogin=false;
      try{sessionStorage.removeItem('aurex-demo-employee-entry');}catch(error){}
      fetch('/api/auth/logout',{method:'POST'}).catch(()=>{});
      window.aurexEmployee=null;window.aurexCsrfToken=null;document.body.dataset.demoRole='';
      document.body.classList.add('demo-locked');
      const login=byId('demo-login');
      if(login)login.hidden=false;
      window.scrollTo({top:0,left:0,behavior:'auto'});
      byId('demo-continue')?.focus();
      return;
    }
    if(lastFocus&&lastFocus.isConnected&&!lastFocus.closest('[hidden]')&&typeof lastFocus.focus==='function')lastFocus.focus();
  }
  document.querySelectorAll('.sidebar-nav [data-view]').forEach(button=>{
    button.addEventListener('click',()=>navigate(button.dataset.view));
  });
  byId('sidebar-settings')?.addEventListener('click',()=>navigate('settings'));
  byId('account-logout')?.addEventListener('click',async()=>{try{await fetch('/api/auth/logout',{method:'POST'})}catch(error){}try{sessionStorage.removeItem('aurex-demo-employee-entry');sessionStorage.removeItem('aurex-demo-user-email');sessionStorage.removeItem('aurex-demo-access-type')}catch(error){}window.aurexEmployee=null;window.aurexCsrfToken=null;document.body.dataset.demoRole='';location.reload();});
  byId('department-close')?.addEventListener('click',closeDepartment);
  byId('command-close')?.addEventListener('click',closeCommand);
  const departmentProfiles={
    sales:{name:'Sales & Revenue',summary:'Turn pipeline activity, customer demand and commercial performance into a shared revenue picture.',features:[['01','Pipeline intelligence','Opportunity stages, velocity and forecast confidence'],['02','Revenue performance','Bookings, recurring revenue and target progress'],['03','Growth signals','Conversion, retention and emerging revenue risk']]},
    inventory:{name:'Inventory',summary:'Connect stock movement, demand and working capital to understand what the business has, needs and risks holding.',features:[['01','Stock health','Availability, ageing and movement visibility'],['02','Demand signals','Replenishment needs and demand patterns'],['03','Working capital','Slow-moving stock and inventory exposure']]},
    workforce:{name:'Workforce',summary:'Bring people capacity, workforce planning and employee operations into the wider business context.',features:[['01','People operations','Employee lifecycle and workforce records'],['02','Capacity planning','Attendance, leave and team availability'],['03','Workforce signals','Performance cycles and people risks']]},
    procurement:{name:'Procurement',summary:'Understand supplier performance, purchasing commitments and cost exposure as connected business signals.',features:[['01','Supplier intelligence','Supplier records and performance signals'],['02','Purchase control','Requests, orders and approval pathways'],['03','Cost visibility','Price variance and supplier exposure']]},
    customer:{name:'Customer',summary:'Connect customer experience, service activity and retention signals to the revenue and operations picture.',features:[['01','Customer health','Account context and relationship signals'],['02','Service intelligence','Cases, response and resolution patterns'],['03','Retention signals','Renewal risk and customer sentiment']]},
    operations:{name:'Operations',summary:'See how work moves through the business, where delivery slows and which processes need attention.',features:[['01','Execution visibility','Operational activity and throughput'],['02','Process intelligence','Bottlenecks, delays and hand-off signals'],['03','Delivery performance','Service levels and operational reliability']]},
    risk:{name:'Risk & Compliance',summary:'Bring obligations, internal controls and emerging business exposure into an explainable review environment.',features:[['01','Control posture','Control ownership and evidence status'],['02','Obligation calendar','Upcoming reviews and compliance milestones'],['03','Risk signals','Exceptions, exposure and review priorities']]},
    strategy:{name:'Projects & Strategy',summary:'Connect strategic priorities to initiatives, ownership and measurable business outcomes.',features:[['01','Strategic priorities','Company goals and key outcomes'],['02','Initiative health','Milestones, dependencies and ownership'],['03','Outcome tracking','Progress, impact and decision history']]}
  };
  async function departmentApi(url,options){
    const request=Object.assign({},options||{}),headers=Object.assign({'Content-Type':'application/json'},request.headers||{});
    if(window.aurexCsrfToken)headers['X-AUREX-CSRF']=window.aurexCsrfToken;
    request.headers=headers;
    const response=await fetch(url,request),data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'The department request could not be completed.');
    return data;
  }
  function mountDepartmentEventInbox(key,view){
    const apiDepartment=key==='customer'?'customer_success':key;
    const section=document.createElement('section');section.className='department-module-form';section.style.marginTop='22px';
    const heading=document.createElement('h2');heading.textContent='Business impact inbox';
    const note=document.createElement('p');note.className='sub';note.textContent='Verified Finance events routed to this department. Acknowledging confirms review only; it does not create or change departmental records.';
    const list=document.createElement('div');list.className='company-empty';list.textContent='Loading routed events…';section.append(heading,note,list);
    const host=view.querySelector('.department-preview-content');if(host)host.append(section);else view.append(section);
    const operationalDepartments=['inventory','procurement','customer_success','operations','risk','strategy'];
    let recordList=null;
    if(operationalDepartments.includes(apiDepartment)){
      const recordsSection=document.createElement('section');recordsSection.className='department-module-form';recordsSection.style.marginTop='18px';
      const recordsHeading=document.createElement('h2');recordsHeading.textContent='Operational records';
      const recordsNote=document.createElement('p');recordsNote.className='sub';recordsNote.textContent='Company-scoped records appear here after an authorised user approves a BUSINEST proposal. Amounts and statuses reflect saved records.';
      recordList=document.createElement('div');recordList.className='company-empty';recordList.textContent='Loading operational records…';
      recordsSection.append(recordsHeading,recordsNote,recordList);
      if(host)host.append(recordsSection);else view.append(recordsSection);
    }
    async function load(){
      try{
        const data=await departmentApi('/api/departments/'+encodeURIComponent(apiDepartment)+'/business-events?limit=100');
        if(recordList){
          try{
            const recordsData=await departmentApi('/api/departments/'+encodeURIComponent(apiDepartment)+'/operational-records');
            recordList.replaceChildren();
            const records=recordsData.records||[];
            if(!records.length)recordList.textContent='No operational records yet. Use the Intelligence approval queue to propose a record; it appears here after approval.';
            records.forEach(record=>{
              const card=document.createElement('article');card.className='department-preview-card';card.style.margin='8px 0';
              const title=document.createElement('b');title.textContent=String(record.record_type||'record').replace(/_/g,' ')+' · '+record.title;
              const detail=document.createElement('p');detail.className='sub';
              detail.textContent=[record.status,record.owner_reference||'',record.due_date?'Due '+String(record.due_date).slice(0,10):'',record.amount_minor!==null&&record.amount_minor!==undefined?String(record.amount_minor)+' minor units '+(record.currency||''):'' ].filter(Boolean).join(' · ');
              const controls=document.createElement('div');controls.style.display='grid';controls.style.gap='6px';
              const statusSelect=document.createElement('select');['open','in_progress','blocked','at_risk','completed','cancelled'].forEach(status=>statusSelect.add(new Option(status.replace(/_/g,' '),status)));statusSelect.value=record.status;
              const rationale=document.createElement('input');rationale.maxLength=1200;rationale.placeholder='Reason for the proposed status change';rationale.required=true;
              const propose=document.createElement('button');propose.type='button';propose.className='btn ghost';propose.textContent='Propose status change';
              const statusNote=document.createElement('span');statusNote.className='sub';
              propose.addEventListener('click',async()=>{
                if(statusSelect.value===record.status){statusNote.textContent='Choose a different status.';return}
                if(!rationale.value.trim()){statusNote.textContent='Add a reason before submitting.';return}
                propose.disabled=true;
                try{
                  await departmentApi('/api/ai/actions',{method:'POST',body:JSON.stringify({actionType:'department.update_record',payload:{department:apiDepartment,recordId:record.id,status:statusSelect.value},rationale:rationale.value.trim(),evidenceIds:['department_records']})});
                  statusNote.textContent='Status change submitted for approval. No record changed yet.';
                }catch(error){statusNote.textContent=error.message;propose.disabled=false;}
              });
              controls.append(statusSelect,rationale,propose,statusNote);card.append(title,detail,controls);recordList.append(card);
            });
          }catch(error){recordList.textContent='Operational records unavailable: '+error.message;}
        }
        list.replaceChildren();
        const events=data.events||[];
        if(!events.length){list.textContent='No pending Finance events for this department.';return}
        events.forEach(event=>{
          const payload=event.payload_json&&typeof event.payload_json==='object'?event.payload_json:(()=>{try{return JSON.parse(event.payload_json||'{}')}catch{return {}}})();
          const card=document.createElement('article');card.className='department-preview-card';card.style.margin='8px 0';
          const title=document.createElement('b');title.textContent=String(event.event_type||'Finance event').replace(/^finance\./,'').replace(/_/g,' ');
          const detail=document.createElement('p');detail.className='sub';
          const currency=String(payload.currency||'INR');
          const digits=new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;
          const amount=Number(payload.amountMinor||0)/Math.pow(10,digits);
          const money=Number.isFinite(amount)?new Intl.NumberFormat('en-IN',{style:'currency',currency,maximumFractionDigits:digits}).format(amount):'Amount unavailable';
          detail.textContent=[payload.party||'Counterparty not specified',money,payload.date||'',payload.reference||'',event.journal_id?'Journal '+event.journal_id:''].filter(Boolean).join(' · ');
          const action=document.createElement('button');action.type='button';action.className='btn ghost';action.textContent='Acknowledge review';
          action.addEventListener('click',async()=>{action.disabled=true;try{await departmentApi('/api/departments/'+encodeURIComponent(apiDepartment)+'/business-events/'+encodeURIComponent(event.id)+'/acknowledge',{method:'POST',body:'{}'});await load()}catch(error){alert(error.message);action.disabled=false}});
          card.append(title,detail,action);list.append(card);
        });
      }catch(error){list.textContent='Business impact inbox unavailable: '+error.message}
    }
    load();
  }
  function openDepartmentWorkspace(key){
    const profile=departmentProfiles[key];if(!profile)return;
    document.querySelector('.department-workspace-preview')?.remove();
    const view=document.createElement('section');view.className='department-workspace-preview';view.setAttribute('role','dialog');view.setAttribute('aria-modal','true');view.setAttribute('aria-labelledby','department-preview-title');
    // Mount immediately: the live Sales and Workforce branches return early.
    // Without this, the selector closes and the Finance page underneath remains visible.
    document.body.append(view);
    const back='<div class="department-preview-top"><div class="department-preview-brand">BUSINEST<small>THE INTELLIGENCE THAT RUNS BUSINESS</small></div><button class="department-preview-back" type="button">← ALL DEPARTMENTS</button></div>';
    const content=viewContent=>{view.innerHTML=back+viewContent;view.querySelector('.department-preview-back').addEventListener('click',()=>{view.remove();department.classList.add('open');department.querySelector('[data-department="'+key+'"]')?.focus();});};
    if(key==='sales'){
      content('<div class="department-preview-content"><div class="department-preview-kicker">LIVE DEPARTMENT · SALES & REVENUE</div><h1 id="department-preview-title">Sales pipeline</h1><p class="department-preview-summary">Track opportunities, stages, expected revenue and next actions. Records are stored in your company workspace.</p><div class="department-preview-grid" id="sales-summary"></div><form id="sales-opportunity-form" class="department-module-form"><h2>Create opportunity</h2><div class="settings-grid"><label>Opportunity name<input name="name" maxlength="180" required></label><label>Customer<input name="customerName" maxlength="180" required></label><label>Stage<select name="stage"><option value="lead">Lead</option><option value="qualified">Qualified</option><option value="proposal">Proposal</option><option value="negotiation">Negotiation</option><option value="won">Won</option><option value="lost">Lost</option></select></label><label>Amount (INR)<input name="amount" type="number" min="0" step="0.01" value="0" required></label><label>Probability (%)<input name="probability" type="number" min="0" max="100" value="10" required></label><label>Expected close date<input name="expectedCloseDate" type="date"></label><label>Owner email<input name="ownerEmail" type="email"></label><label>Next action<input name="nextAction" maxlength="240"></label></div><label>Notes<textarea name="notes" rows="2" maxlength="2000"></textarea></label><div class="company-action-row"><button class="btn" type="submit">Save opportunity</button><button class="btn ghost" id="sales-opportunity-cancel" type="button" hidden>Cancel edit</button><small id="sales-form-status" role="status"></small></div></form><h2>Pipeline</h2><div id="sales-opportunity-list" class="company-empty">Loading opportunities…</div></div>');
      const salesSuite=document.createElement('section');salesSuite.className='department-module-form';salesSuite.innerHTML='<h2>Sales operating workspace</h2><div class="department-preview-grid"><article class="department-preview-card"><h3>Lead capture</h3><form data-sales-lead><label>Contact name<input name="fullName" required maxlength="160"></label><label>Company<input name="companyName" required maxlength="180"></label><label>Email<input name="email" type="email"></label><label>Phone<input name="phone"></label><label>Source<input name="source" value="website"></label><button class="btn" type="submit">Add lead</button><small role="status"></small></form><div data-sales-leads></div></article><article class="department-preview-card"><h3>Accounts</h3><form data-sales-account><label>Account name<input name="name" required></label><label>Industry<input name="industry"></label><label>Website<input name="website"></label><label>Billing email<input name="billingEmail" type="email"></label><label>Phone<input name="phone"></label><button class="btn" type="submit">Add account</button><small role="status"></small></form><form data-sales-contact><label>Account<select name="accountId" required></select></label><label>Contact name<input name="fullName" required></label><label>Email<input name="email" type="email"></label><label>Phone<input name="phone"></label><label>Job title<input name="jobTitle"></label><button class="btn ghost" type="submit">Add contact</button><small role="status"></small></form><div data-sales-accounts></div><div data-sales-contacts></div></article><article class="department-preview-card"><h3>Activities & follow-ups</h3><form data-sales-activity><label>Type<select name="activityType"><option value="call">Call</option><option value="email">Email</option><option value="meeting">Meeting</option><option value="demo">Demo</option><option value="task">Task</option><option value="note">Note</option></select></label><label>Subject<input name="subject" required></label><label>Details<textarea name="details"></textarea></label><label>Due date/time<input name="dueAt" type="datetime-local"></label><button class="btn" type="submit">Add activity</button><small role="status"></small></form><div data-sales-activities></div></article><article class="department-preview-card"><h3>Quotes & proposals</h3><form data-sales-quote><label>Opportunity<select name="opportunityId" required></select></label><label>Quote number<input name="quoteNumber" required></label><label>Subtotal (minor units)<input name="subtotalMinor" type="number" min="0" required></label><label>Tax (minor units)<input name="taxMinor" type="number" min="0" value="0"></label><label>Total (minor units)<input name="totalMinor" type="number" min="0" required></label><label>Valid until<input name="validUntil" type="date"></label><button class="btn" type="submit">Save draft quote</button><small role="status"></small></form><div data-sales-quotes></div></article><article class="department-preview-card"><h3>Sales targets</h3><form data-sales-target><label>Owner email<input name="ownerEmail" type="email"></label><label>Period start<input name="periodStart" type="date" required></label><label>Period end<input name="periodEnd" type="date" required></label><label>Target (minor units)<input name="targetMinor" type="number" min="0" required></label><button class="btn" type="submit">Set target</button><small role="status"></small></form><div data-sales-targets></div></article></div>';
      view.querySelector('#sales-opportunity-form').after(salesSuite);
      const suiteForm=(selector)=>salesSuite.querySelector(selector);
      async function submitSuiteForm(selector,url){const form=suiteForm(selector);form.addEventListener('submit',async event=>{event.preventDefault();const status=form.querySelector('[role="status"]');const payload=Object.fromEntries(new FormData(form).entries());if(payload.dueAt)payload.dueAt=new Date(payload.dueAt).toISOString();if(payload.subtotalMinor!==undefined){payload.subtotalMinor=Number(payload.subtotalMinor);payload.taxMinor=Number(payload.taxMinor||0);payload.totalMinor=Number(payload.totalMinor);payload.currency='INR';}if(payload.targetMinor!==undefined){payload.targetMinor=Number(payload.targetMinor);payload.currency='INR';}const button=form.querySelector('button[type="submit"]');button.disabled=true;status.textContent='Saving…';try{await departmentApi(url,{method:'POST',body:JSON.stringify(payload)});form.reset();status.textContent='Saved.';await loadSalesSuite()}catch(error){status.textContent=error.message}finally{button.disabled=false}})}
      async function loadSalesSuite(){try{const [leads,accounts,contacts,activities,quotes,targets]=await Promise.all(['leads','accounts','contacts','activities','quotes','targets'].map(name=>departmentApi('/api/departments/sales/'+name)));const render=(selector,items,fields)=>{const root=suiteForm(selector);root.innerHTML='';if(!items?.length){root.textContent='No records yet.';return}items.slice(0,8).forEach(item=>{const row=document.createElement('p');row.className='sub';row.textContent=fields.map(key=>item[key]??'').filter(Boolean).join(' · ');root.append(row)})};const leadsRoot=suiteForm('[data-sales-leads]');leadsRoot.innerHTML='';if(!leads.leads?.length)leadsRoot.textContent='No leads yet.';else leads.leads.slice(0,8).forEach(item=>{const row=document.createElement('div');row.className='sales-lead-row';const label=document.createElement('span');label.textContent=item.full_name+' · '+item.company_name;const stage=document.createElement('select');['new','contacted','qualified','disqualified'].forEach(value=>{const option=document.createElement('option');option.value=value;option.textContent=value;stage.append(option)});stage.value=item.status;stage.disabled=item.status==='converted';stage.addEventListener('change',async()=>{try{await departmentApi('/api/departments/sales/leads/'+encodeURIComponent(item.id),{method:'PATCH',body:JSON.stringify({status:stage.value})});await loadSalesSuite()}catch(error){stage.value=item.status;alert(error.message)}});row.append(label,stage);if(item.status==='qualified'){const convert=document.createElement('button');convert.type='button';convert.className='btn ghost';convert.textContent='Convert to opportunity';convert.addEventListener('click',async()=>{const raw=window.prompt('Estimated opportunity value in INR','0');if(raw===null)return;const amount=Number(raw);if(!Number.isFinite(amount)||amount<0){alert('Enter a valid amount.');return}convert.disabled=true;try{await departmentApi('/api/departments/sales/leads/'+encodeURIComponent(item.id)+'/convert',{method:'POST',body:JSON.stringify({amountMinor:Math.round(amount*100),currency:'INR',probability:25})});await loadSales();await loadSalesSuite()}catch(error){alert(error.message);convert.disabled=false}});row.append(convert)}leadsRoot.append(row)});render('[data-sales-accounts]',accounts.accounts,['name','industry','status']);render('[data-sales-contacts]',contacts.contacts,['full_name','email','phone','job_title']);const accountSelect=suiteForm('[data-sales-contact]').elements.accountId,selectedAccount=accountSelect.value;accountSelect.innerHTML='';accounts.accounts.forEach(item=>{const option=document.createElement('option');option.value=item.id;option.textContent=item.name;accountSelect.append(option)});if(selectedAccount)accountSelect.value=selectedAccount;render('[data-sales-activities]',activities.activities,['activity_type','subject','status']);const quoteRoot=suiteForm('[data-sales-quotes]');quoteRoot.innerHTML='';if(!quotes.quotes?.length)quoteRoot.textContent='No quotes yet.';else quotes.quotes.slice(0,10).forEach(item=>{const row=document.createElement('div');row.className='sales-quote-row';const label=document.createElement('span');label.textContent=item.quote_number+' · '+item.opportunity_name+' · '+item.status+' · '+money(item.total_minor);row.append(label);const next=item.status==='draft'?'pending_approval':item.status==='pending_approval'&&['admin','developer'].includes(window.aurexEmployee?.role)?'approved':item.status==='approved'?'sent':item.status==='sent'?'accepted':null;if(next){const action=document.createElement('button');action.type='button';action.className='btn ghost';action.textContent=next==='pending_approval'?'Request approval':next==='approved'?'Approve quote':next==='sent'?'Mark sent':'Mark accepted';action.addEventListener('click',async()=>{action.disabled=true;try{await departmentApi('/api/departments/sales/quotes/'+encodeURIComponent(item.id),{method:'PATCH',body:JSON.stringify({status:next})});await loadSalesSuite()}catch(error){alert(error.message);action.disabled=false}});row.append(action)}quoteRoot.append(row)});render('[data-sales-targets]',targets.targets,['owner_email','period_start','period_end','target_minor','actual_minor','attainment_percent']);const opportunity=suiteForm('[data-sales-quote]').elements.opportunityId;const selected=opportunity.value;opportunity.innerHTML='';opportunities.forEach(item=>{const option=document.createElement('option');option.value=item.id;option.textContent=item.name+' · '+item.customer_name;opportunity.append(option)});if(selected)opportunity.value=selected;}catch(error){salesSuite.querySelectorAll('[data-sales-leads],[data-sales-accounts],[data-sales-activities],[data-sales-quotes],[data-sales-targets]').forEach(node=>node.textContent=error.message)}}
      submitSuiteForm('[data-sales-lead]','/api/departments/sales/leads');submitSuiteForm('[data-sales-account]','/api/departments/sales/accounts');submitSuiteForm('[data-sales-contact]','/api/departments/sales/contacts');submitSuiteForm('[data-sales-activity]','/api/departments/sales/activities');submitSuiteForm('[data-sales-quote]','/api/departments/sales/quotes');submitSuiteForm('[data-sales-target]','/api/departments/sales/targets');
      const form=view.querySelector('#sales-opportunity-form'),list=view.querySelector('#sales-opportunity-list'),summary=view.querySelector('#sales-summary'),status=view.querySelector('#sales-form-status'),formTitle=form.querySelector('h2'),cancel=form.querySelector('#sales-opportunity-cancel'),submit=form.querySelector('button[type="submit"]');
      const money=value=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:0}).format(Number(value||0)/100);
      let opportunities=[],editingOpportunityId=null;cancel.addEventListener('click',()=>{editingOpportunityId=null;form.reset();submit.textContent='Save opportunity';formTitle.textContent='Create opportunity';cancel.hidden=true;status.textContent='Edit cancelled.';});
      async function loadSales(){
        const data=await departmentApi('/api/departments/sales/opportunities');opportunities=data.opportunities||[];
        const open=opportunities.filter(x=>!['won','lost'].includes(x.stage)),total=open.reduce((n,x)=>n+Number(x.amount_minor||0),0),weighted=open.reduce((n,x)=>n+Number(x.amount_minor||0)*Number(x.probability||0)/100,0);
        summary.innerHTML='';[['Open opportunities',String(open.length)],['Open pipeline',money(total)],['Weighted forecast',money(weighted)]].forEach(([label,value])=>{const card=document.createElement('article');card.className='department-preview-card';const a=document.createElement('small');a.textContent=label;const b=document.createElement('b');b.textContent=value;card.append(a,b);summary.append(card);});
        list.innerHTML='';
        if(!opportunities.length){list.textContent='No opportunities yet. Add the first opportunity above.';return}
        const table=document.createElement('table');table.className='company-data-table';const head=document.createElement('thead');head.innerHTML='<tr><th>Opportunity</th><th>Customer</th><th>Stage</th><th>Amount</th><th>Probability</th><th>Expected close</th><th>Actions</th></tr>';table.append(head);
        const body=document.createElement('tbody');
        opportunities.forEach(item=>{
          const tr=document.createElement('tr');
          const cell=(value)=>{const td=document.createElement('td');td.textContent=value??'—';return td};
          tr.append(cell(item.name),cell(item.customer_name));
          const stageCell=document.createElement('td'),stage=document.createElement('select');['lead','qualified','proposal','negotiation','won','lost'].forEach(v=>{const option=document.createElement('option');option.value=v;option.textContent=v[0].toUpperCase()+v.slice(1);stage.append(option)});stage.value=item.stage;stageCell.append(stage);tr.append(stageCell);
          tr.append(cell(money(item.amount_minor)),cell(String(item.probability)+'%'),cell(item.expected_close_date?String(item.expected_close_date).slice(0,10):'—'));
          const actions=document.createElement('td'),edit=document.createElement('button'),save=document.createElement('button'),remove=document.createElement('button');edit.type=save.type=remove.type='button';edit.className='btn ghost';save.className='btn ghost';remove.className='btn ghost';edit.textContent='Edit opportunity';save.textContent='Update stage';remove.textContent='Delete';edit.addEventListener('click',()=>{editingOpportunityId=item.id;const values={name:item.name,customerName:item.customer_name,stage:item.stage,amount:(Number(item.amount_minor||0)/100).toFixed(2),probability:String(item.probability??10),expectedCloseDate:item.expected_close_date?String(item.expected_close_date).slice(0,10):'',ownerEmail:item.owner_email||'',nextAction:item.next_action||'',notes:item.notes||''};Object.entries(values).forEach(([key,value])=>{const field=form.elements.namedItem(key);if(field)field.value=value});submit.textContent='Update opportunity';formTitle.textContent='Edit opportunity';cancel.hidden=false;status.textContent='Editing '+item.name+'. Save to apply the changes.';form.scrollIntoView({block:'start'});});
          save.addEventListener('click',async()=>{save.disabled=true;try{await departmentApi('/api/departments/sales/opportunities/'+encodeURIComponent(item.id),{method:'PUT',body:JSON.stringify({name:item.name,customerName:item.customer_name,stage:stage.value,amountMinor:Number(item.amount_minor),currency:item.currency||'INR',probability:Number(item.probability),expectedCloseDate:item.expected_close_date?String(item.expected_close_date).slice(0,10):null,ownerEmail:item.owner_email,nextAction:item.next_action,notes:item.notes})});await loadSales();await loadSalesSuite()}catch(error){alert(error.message);save.disabled=false}});
          remove.addEventListener('click',async()=>{if(!confirm('Delete this opportunity?'))return;try{await departmentApi('/api/departments/sales/opportunities/'+encodeURIComponent(item.id),{method:'DELETE'});await loadSales();await loadSalesSuite()}catch(error){alert(error.message)}});
          actions.append(edit,save,remove);tr.append(actions);body.append(tr);
        });
        table.append(body);list.append(table);
      }
      form.addEventListener('submit',async event=>{event.preventDefault();const data=new FormData(form),updating=Boolean(editingOpportunityId),path=updating?'/api/departments/sales/opportunities/'+encodeURIComponent(editingOpportunityId):'/api/departments/sales/opportunities';status.textContent=updating?'Updating…':'Saving…';const payload={name:data.get('name'),customerName:data.get('customerName'),stage:data.get('stage'),amountMinor:Math.round(Number(data.get('amount')||0)*100),probability:Number(data.get('probability')||0),expectedCloseDate:data.get('expectedCloseDate')||null,ownerEmail:data.get('ownerEmail'),nextAction:data.get('nextAction'),notes:data.get('notes'),currency:'INR'};submit.disabled=true;try{await departmentApi(path,{method:updating?'PUT':'POST',body:JSON.stringify(payload)});editingOpportunityId=null;form.reset();submit.textContent='Save opportunity';formTitle.textContent='Create opportunity';cancel.hidden=true;status.textContent=updating?'Opportunity updated.':'Opportunity saved.';await loadSales();await loadSalesSuite()}catch(error){status.textContent=error.message}finally{submit.disabled=false}});
      loadSales().then(()=>loadSalesSuite()).catch(error=>{list.textContent=error.message});
      mountDepartmentEventInbox(key,view);
      return;
    }
    if(key==='workforce'){
      content('<div class="department-preview-content"><div class="department-preview-kicker">LIVE DEPARTMENT · WORKFORCE / HR</div><h1 id="department-preview-title">People operations</h1><p class="department-preview-summary">Maintain the employee directory and manage leave requests. Payroll and compensation are not included in this first operational release.</p><div class="department-preview-grid" id="hr-summary"></div><form id="hr-employee-form" class="department-module-form"><h2>Add employee</h2><div class="settings-grid"><label>Full name<input name="fullName" maxlength="160" required></label><label>Work email<input name="workEmail" type="email" required></label><label>Job title<input name="jobTitle" maxlength="160" required></label><label>Department<input name="department" maxlength="120" required></label><label>Manager email<input name="managerEmail" type="email"></label><label>Employment type<select name="employmentType"><option value="full_time">Full time</option><option value="part_time">Part time</option><option value="contract">Contract</option></select></label><label>Employment status<select name="status"><option value="active">Active</option><option value="on_leave">On leave</option><option value="inactive">Inactive</option></select></label><label>Start date<input name="startDate" type="date"></label></div><div class="company-action-row"><button class="btn" type="submit">Save employee</button><button class="btn ghost" id="hr-employee-cancel" type="button" hidden>Cancel edit</button><small id="hr-form-status" role="status"></small></div></form><h2>Employee directory</h2><div id="hr-employee-list" class="company-empty">Loading employees…</div><form id="hr-leave-form" class="department-module-form"><h2>Record leave request</h2><div class="settings-grid"><label>Employee<select name="employeeId" id="hr-leave-employee" required></select></label><label>Leave type<select name="leaveType"><option value="annual">Annual</option><option value="sick">Sick</option><option value="personal">Personal</option><option value="unpaid">Unpaid</option><option value="other">Other</option></select></label><label>Start date<input name="startDate" type="date" required></label><label>End date<input name="endDate" type="date" required></label></div><label>Reason<textarea name="reason" rows="2" maxlength="1000"></textarea></label><button class="btn" type="submit">Save leave request</button><small id="hr-leave-status" role="status"></small></form><h2>Leave requests</h2><div id="hr-leave-list" class="company-empty">Loading leave requests…</div></div>');
      const hrSuite=document.createElement('section');hrSuite.className='department-module-form';hrSuite.innerHTML='<h2>People operations workspace</h2><div class="department-preview-grid"><article class="department-preview-card"><h3>Leave entitlement</h3><form data-hr-leave-balance><label>Employee<select name="employeeId" required></select></label><label>Leave year<input name="leaveYear" type="number" min="2000" max="2200" required></label><label>Leave type<select name="leaveType"><option value="annual">Annual</option><option value="sick">Sick</option><option value="personal">Personal</option><option value="unpaid">Unpaid</option><option value="other">Other</option></select></label><label>Entitled days<input name="entitledDays" type="number" min="0" step=".5" required></label><label>Carry-forward days<input name="carriedDays" type="number" min="0" step=".5" value="0"></label><label>Adjustment days<input name="adjustmentDays" type="number" step=".5" value="0"></label><button class="btn" type="submit">Save entitlement</button><small role="status"></small></form><div data-hr-leave-balances></div></article><article class="department-preview-card"><h3>Attendance</h3><form data-hr-attendance><label>Employee<select name="employeeId" required></select></label><label>Date<input name="attendanceDate" type="date" required></label><label>Status<select name="status"><option value="present">Present</option><option value="remote">Remote</option><option value="half_day">Half day</option><option value="absent">Absent</option><option value="holiday">Holiday</option><option value="leave">Leave</option></select></label><label>Hours<input name="hours" type="number" min="0" max="24" step=".25"></label><label>Notes<input name="notes" maxlength="500"></label><button class="btn" type="submit">Save attendance</button><small role="status"></small></form><div data-hr-attendance-list></div></article><article class="department-preview-card"><h3>Hiring requisitions</h3><form data-hr-requisition><label>Role title<input name="title" required></label><label>Department<input name="department" required></label><label>Employment type<select name="employmentType"><option value="full_time">Full time</option><option value="part_time">Part time</option><option value="contract">Contract</option></select></label><label>Headcount<input name="headcount" type="number" min="1" max="100" value="1"></label><label>Location<input name="location"></label><label>Hiring manager email<input name="hiringManagerEmail" type="email"></label><label>Target start date<input name="targetStartDate" type="date"></label><label>Description<textarea name="description"></textarea></label><button class="btn" type="submit">Create requisition</button><small role="status"></small></form><div data-hr-requisitions></div></article><article class="department-preview-card"><h3>Candidate pipeline</h3><form data-hr-candidate><label>Requisition<select name="requisitionId" required></select></label><label>Candidate name<input name="fullName" required></label><label>Email<input name="email" type="email"></label><label>Phone<input name="phone"></label><label>Source<input name="source"></label><button class="btn" type="submit">Add candidate</button><small role="status"></small></form><div data-hr-candidates></div></article><article class="department-preview-card"><h3>Onboarding checklist</h3><form data-hr-onboarding><label>Employee<select name="employeeId" required></select></label><label>Task<input name="title" required></label><label>Owner email<input name="ownerEmail" type="email"></label><label>Due date<input name="dueDate" type="date"></label><button class="btn" type="submit">Add onboarding task</button><small role="status"></small></form><div data-hr-onboarding-list></div></article><article class="department-preview-card"><h3>Performance reviews</h3><form data-hr-review><label>Employee<select name="employeeId" required></select></label><label>Period start<input name="periodStart" type="date" required></label><label>Period end<input name="periodEnd" type="date" required></label><label>Rating<select name="rating"><option value="5">5 · Excellent</option><option value="4">4 · Strong</option><option value="3">3 · Meets expectations</option><option value="2">2 · Needs improvement</option><option value="1">1 · Unsatisfactory</option></select></label><label>Goals (one per line)<textarea name="goals"></textarea></label><label>Strengths<textarea name="strengths"></textarea></label><label>Development areas<textarea name="developmentAreas"></textarea></label><label>Manager comments<textarea name="managerComments"></textarea></label><button class="btn" type="submit">Save review</button><small role="status"></small></form><div data-hr-reviews></div></article></div>';
      view.querySelector('#hr-leave-form').after(hrSuite);
      const hrForm=selector=>hrSuite.querySelector(selector);
      async function submitHrForm(selector,resource){const form=hrForm(selector);form.addEventListener('submit',async event=>{event.preventDefault();const payload=Object.fromEntries(new FormData(form).entries());if(payload.hours==='')delete payload.hours;else if(payload.hours!==undefined)payload.hours=Number(payload.hours);if(payload.headcount!==undefined)payload.headcount=Number(payload.headcount);if(payload.rating!==undefined)payload.rating=Number(payload.rating);if(payload.leaveYear!==undefined)payload.leaveYear=Number(payload.leaveYear);['entitledDays','carriedDays','adjustmentDays'].forEach(key=>{if(payload[key]!==undefined)payload[key]=Number(payload[key])});if(payload.goals!==undefined)payload.goals=payload.goals.split('\n').map(x=>x.trim()).filter(Boolean);const status=form.querySelector('[role="status"]'),button=form.querySelector('button[type="submit"]');button.disabled=true;status.textContent='Saving…';try{await departmentApi('/api/departments/workforce/'+resource,{method:'POST',body:JSON.stringify(payload)});form.reset();status.textContent='Saved.';await loadHrSuite()}catch(error){status.textContent=error.message}finally{button.disabled=false}})}
      let hrSuiteLoadSequence=0;
      async function loadHrSuite(){const loadSequence=++hrSuiteLoadSequence;try{const [attendance,requisitions,candidates,onboarding,reviews,leaveBalances]=await Promise.all(['attendance','requisitions','candidates','onboarding','reviews','leaveBalances'].map(name=>departmentApi('/api/departments/workforce/'+name)));if(loadSequence!==hrSuiteLoadSequence)return;const rowsFor=(value,key,legacy)=>Array.isArray(value?.[key])?value[key]:Array.isArray(value?.[legacy])?value[legacy]:Array.isArray(value)?value:[];const attendanceRows=rowsFor(attendance,'attendance','records'),requisitionRows=rowsFor(requisitions,'requisitions','records'),candidateRows=rowsFor(candidates,'candidates','records'),onboardingRows=rowsFor(onboarding,'onboarding','tasks'),reviewRows=rowsFor(reviews,'reviews','records'),leaveBalanceRows=rowsFor(leaveBalances,'leaveBalances','records');const render=(selector,items,fields)=>{const root=hrForm(selector);root.innerHTML='';if(!items?.length){root.textContent='No records yet.';return}items.slice(0,8).forEach(item=>{const row=document.createElement('p');row.className='sub';row.textContent=fields.map(key=>item[key]??'').filter(Boolean).join(' · ');root.append(row)})};render('[data-hr-attendance-list]',attendanceRows,['attendance_date','full_name','status','hours']);render('[data-hr-requisitions]',requisitionRows,['title','department','status','candidate_count']);const candidateRoot=hrForm('[data-hr-candidates]');candidateRoot.innerHTML='';if(!candidateRows.length)candidateRoot.textContent='No candidates yet.';else candidateRows.slice(0,12).forEach(item=>{const row=document.createElement('div');row.className='hr-pipeline-row';const name=document.createElement('span');name.textContent=item.full_name+' · '+item.role_title;const stage=document.createElement('select');['applied','screening','interview','offer','hired','rejected','withdrawn'].forEach(value=>{const option=document.createElement('option');option.value=value;option.textContent=value;stage.append(option)});stage.value=item.stage;stage.addEventListener('change',async()=>{try{await departmentApi('/api/departments/workforce/candidates/'+encodeURIComponent(item.id),{method:'PATCH',body:JSON.stringify({status:stage.value})});await loadHrSuite()}catch(error){alert(error.message)}});row.append(name,stage);candidateRoot.append(row)});const onboardingRoot=hrForm('[data-hr-onboarding-list]');onboardingRoot.innerHTML='';if(!onboardingRows.length)onboardingRoot.textContent='No onboarding tasks yet.';else onboardingRows.slice(0,12).forEach(item=>{const row=document.createElement('div');row.className='hr-pipeline-row';const name=document.createElement('span');name.textContent=item.full_name+' · '+item.title;const stage=document.createElement('select');['open','in_progress','completed','blocked'].forEach(value=>{const option=document.createElement('option');option.value=value;option.textContent=value;stage.append(option)});stage.value=item.status;stage.addEventListener('change',async()=>{try{await departmentApi('/api/departments/workforce/onboarding/'+encodeURIComponent(item.id),{method:'PATCH',body:JSON.stringify({status:stage.value})});await loadHrSuite()}catch(error){alert(error.message)}});row.append(name,stage);onboardingRoot.append(row)});render('[data-hr-reviews]',reviewRows,['full_name','review_period_end','rating','status']);render('[data-hr-leave-balances]',leaveBalanceRows,['full_name','leave_year','leave_type','entitled_days','used_days','available_days']);const employeeOptions=employees.map(item=>({value:item.id,label:item.full_name+' · '+item.work_email}));['[data-hr-attendance]','[data-hr-onboarding]','[data-hr-review]','[data-hr-leave-balance]'].forEach(selector=>{const select=hrForm(selector).elements.employeeId;const chosen=select.value;select.innerHTML='';employeeOptions.forEach(item=>{const option=document.createElement('option');option.value=item.value;option.textContent=item.label;select.append(option)});if(chosen)select.value=chosen});const requisitionSelect=hrForm('[data-hr-candidate]').elements.requisitionId,chosen=requisitionSelect.value;requisitionSelect.innerHTML='';requisitions.requisitions.filter(x=>['open','draft'].includes(x.status)).forEach(item=>{const option=document.createElement('option');option.value=item.id;option.textContent=item.title+' · '+item.status;requisitionSelect.append(option)});if(chosen)requisitionSelect.value=chosen;}catch(error){hrSuite.querySelectorAll('[data-hr-attendance-list],[data-hr-requisitions],[data-hr-candidates],[data-hr-onboarding-list],[data-hr-reviews]').forEach(node=>node.textContent=error.message)}}
      submitHrForm('[data-hr-attendance]','attendance');submitHrForm('[data-hr-requisition]','requisitions');submitHrForm('[data-hr-candidate]','candidates');submitHrForm('[data-hr-onboarding]','onboarding');submitHrForm('[data-hr-review]','reviews');submitHrForm('[data-hr-leave-balance]','leaveBalances');
      const employeeForm=view.querySelector('#hr-employee-form'),employeeList=view.querySelector('#hr-employee-list'),employeeSelect=view.querySelector('#hr-leave-employee'),hrSummary=view.querySelector('#hr-summary'),employeeStatus=view.querySelector('#hr-form-status'),employeeFormTitle=employeeForm.querySelector('h2'),employeeCancel=employeeForm.querySelector('#hr-employee-cancel'),leaveForm=view.querySelector('#hr-leave-form'),leaveList=view.querySelector('#hr-leave-list'),leaveStatus=view.querySelector('#hr-leave-status');
      let employees=[],leaveRequests=[];
      async function loadWorkforce(){
        const [employeeData,leaveData]=await Promise.all([departmentApi('/api/departments/workforce/employees'),departmentApi('/api/departments/workforce/leave-requests')]);employees=employeeData.employees||[];leaveRequests=leaveData.leaveRequests||[];
        hrSummary.innerHTML='';[['Employees',String(employees.filter(x=>x.status==='active').length)],['On leave',String(employees.filter(x=>x.status==='on_leave').length)],['Pending leave requests',String(leaveRequests.filter(x=>x.status==='pending').length)]].forEach(([label,value])=>{const card=document.createElement('article');card.className='department-preview-card';const a=document.createElement('small');a.textContent=label;const b=document.createElement('b');b.textContent=value;card.append(a,b);hrSummary.append(card);});
        employeeList.innerHTML='';if(!employees.length)employeeList.textContent='No employee records yet. Add the first employee above.';else{const table=document.createElement('table');table.className='company-data-table';table.innerHTML='<thead><tr><th>Name</th><th>Work email</th><th>Role</th><th>Department</th><th>Status</th><th>Start date</th><th>Actions</th></tr></thead>';const body=document.createElement('tbody');employees.forEach(item=>{const tr=document.createElement('tr');[item.full_name,item.work_email,item.job_title,item.department,item.status,item.start_date?String(item.start_date).slice(0,10):'—'].forEach(value=>{const td=document.createElement('td');td.textContent=value||'—';tr.append(td)});const actions=document.createElement('td'),edit=document.createElement('button');edit.type='button';edit.className='btn ghost';edit.textContent='Edit employee';edit.addEventListener('click',()=>{editingEmployeeId=item.id;const values={fullName:item.full_name,workEmail:item.work_email,jobTitle:item.job_title,department:item.department,managerEmail:item.manager_email||'',employmentType:item.employment_type||'full_time',status:item.status||'active',startDate:item.start_date?String(item.start_date).slice(0,10):''};Object.entries(values).forEach(([key,value])=>{const field=employeeForm.elements.namedItem(key);if(field)field.value=value});employeeForm.querySelector('button[type="submit"]').textContent='Update employee';employeeFormTitle.textContent='Edit employee';employeeCancel.hidden=false;employeeStatus.textContent='Editing '+item.full_name+'. Save to apply the changes.';employeeForm.scrollIntoView({block:'start'});});actions.append(edit);tr.append(actions);body.append(tr)});table.append(body);employeeList.append(table)}
        employeeSelect.innerHTML='';employees.filter(x=>x.status!=='inactive').forEach(item=>{const option=document.createElement('option');option.value=item.id;option.textContent=item.full_name+' · '+item.work_email;employeeSelect.append(option)});
        leaveList.innerHTML='';if(!leaveRequests.length)leaveList.textContent='No leave requests recorded.';else{const table=document.createElement('table');table.className='company-data-table';table.innerHTML='<thead><tr><th>Employee</th><th>Leave</th><th>Dates</th><th>Status</th><th>Review</th></tr></thead>';const body=document.createElement('tbody');leaveRequests.forEach(item=>{const tr=document.createElement('tr');[item.full_name,item.leave_type,String(item.start_date).slice(0,10)+' – '+String(item.end_date).slice(0,10),item.status].forEach(value=>{const td=document.createElement('td');td.textContent=value||'—';tr.append(td)});const actions=document.createElement('td');if(item.status==='pending'){['approved','rejected'].forEach(next=>{const button=document.createElement('button');button.type='button';button.className='btn ghost';button.textContent=next==='approved'?'Approve':'Reject';button.addEventListener('click',async()=>{try{await departmentApi('/api/departments/workforce/leave-requests/'+encodeURIComponent(item.id),{method:'PATCH',body:JSON.stringify({status:next})});await loadWorkforce();await loadHrSuite()}catch(error){alert(error.message)}});actions.append(button)})}else actions.textContent='Reviewed';tr.append(actions);body.append(tr)});table.append(body);leaveList.append(table)}
      }
      let editingEmployeeId=null;const employeeSubmit=employeeForm.querySelector('button[type="submit"]');employeeCancel.addEventListener('click',()=>{editingEmployeeId=null;employeeForm.reset();employeeSubmit.textContent='Save employee';employeeFormTitle.textContent='Add employee';employeeCancel.hidden=true;employeeStatus.textContent='Edit cancelled.';});employeeForm.addEventListener('submit',async event=>{event.preventDefault();const data=new FormData(employeeForm),payload=Object.fromEntries(data.entries()),updating=Boolean(editingEmployeeId),path=updating?'/api/departments/workforce/employees/'+encodeURIComponent(editingEmployeeId):'/api/departments/workforce/employees';employeeSubmit.disabled=true;employeeStatus.textContent=updating?'Updating employee…':'Saving…';try{await departmentApi(path,{method:updating?'PUT':'POST',body:JSON.stringify(payload)});editingEmployeeId=null;employeeForm.reset();employeeSubmit.textContent='Save employee';employeeFormTitle.textContent='Add employee';employeeCancel.hidden=true;employeeStatus.textContent=updating?'Employee updated.':'Employee saved.';await loadWorkforce();await loadHrSuite()}catch(error){employeeStatus.textContent=error.message}finally{employeeSubmit.disabled=false}});
      leaveForm.addEventListener('submit',async event=>{event.preventDefault();const data=new FormData(leaveForm),payload=Object.fromEntries(data.entries());leaveStatus.textContent='Saving…';try{await departmentApi('/api/departments/workforce/leave-requests',{method:'POST',body:JSON.stringify(payload)});leaveForm.reset();leaveStatus.textContent='Leave request saved.';await loadWorkforce();await loadHrSuite()}catch(error){leaveStatus.textContent=error.message}});
      loadWorkforce().then(()=>loadHrSuite()).catch(error=>{employeeList.textContent=error.message;leaveList.textContent=error.message});
      mountDepartmentEventInbox(key,view);
      return;
    }
    const workflowSteps={
      inventory:['Capture stock movement','Understand demand','Review replenishment','Improve stock health'],
      procurement:['Raise a purchase need','Compare supplier options','Approve commitments','Track cost and delivery'],
      customer:['Unify customer context','Monitor service activity','Spot retention signals','Coordinate a response'],
      operations:['Map the work','Monitor throughput','Resolve bottlenecks','Improve delivery'],
      risk:['Register obligations','Collect control evidence','Review exceptions','Approve remediation'],
      strategy:['Set strategic outcomes','Create initiatives','Track milestones','Review business impact']
    }[key]||['Capture business activity','Connect relevant signals','Review recommendations','Approve next actions'];
    view.innerHTML=back+'<div class="department-preview-content department-blueprint"><div class="department-preview-kicker">DEPARTMENT SYSTEM / FOUNDATION PREVIEW</div><div class="department-blueprint-hero"><div class="department-blueprint-copy"><span class="department-blueprint-status"><i></i> FOUNDATION IN PROGRESS</span><h1 id="department-preview-title"></h1><p class="department-preview-summary"></p><div class="department-blueprint-tags"><span>CONNECTED CONTEXT</span><span>CONTROLLED WORKFLOWS</span><span>APPROVAL-LED ACTIONS</span></div></div><div class="department-signal-panel" aria-label="Planned department capability map"><div class="department-signal-head"><span>BUSINESS SIGNAL MAP</span><b>01 — 03</b></div><div class="department-signal-core"><span class="department-signal-orbit"></span><b>BUSINEST</b><small>SHARED INTELLIGENCE</small></div><div class="department-signal-list"><span><i>01</i> ${profile.features[0][1]} <em>PLANNED</em></span><span><i>02</i> ${profile.features[1][1]} <em>PLANNED</em></span><span><i>03</i> ${profile.features[2][1]} <em>PLANNED</em></span></div></div></div><div class="department-blueprint-section"><div class="department-blueprint-heading"><div><span>01 / CAPABILITY MAP</span><h2>What this department will bring together</h2></div><small>Designed for shared business context</small></div><div class="department-preview-grid"></div></div><div class="department-blueprint-section department-flow-section"><div class="department-blueprint-heading"><div><span>02 / OPERATING RHYTHM</span><h2>From signal to action</h2></div><small>Human approval stays in control</small></div><div class="department-flow-grid"></div></div><div class="department-connected-strip"><div><span>03 / CONNECTED BUSINESS</span><b>One decision. The full company context.</b><small>When this department becomes operational, its approved signals can inform the wider Businest workspace.</small></div><div class="department-connected-nodes"><span>FINANCE</span><i>↔</i><span>${profile.name.toUpperCase()}</span><i>↔</i><span>OPERATIONS</span></div></div><div class="department-preview-note"><b>Foundation preview</b> — this page shows the planned operating model and capabilities. Live records, metrics and automated actions will appear only when the the department workflows are implemented and connected.</div></div>';
    const snapshot=document.createElement('section');snapshot.className='department-blueprint-section department-snapshot-section';
    const snapshotHeading=document.createElement('div');snapshotHeading.className='department-blueprint-heading';
    const snapshotTitle=document.createElement('div');snapshotTitle.innerHTML='<span>00 / WORKSPACE OVERVIEW</span><h2>At a glance</h2>';
    const snapshotHint=document.createElement('small');snapshotHint.textContent='Starter layout · live data will be connected later';
    snapshotHeading.append(snapshotTitle,snapshotHint);
    const snapshotGrid=document.createElement('div');snapshotGrid.className='department-preview-grid';
    [['RECORDS','No records yet','Company data will appear here.'],['WORKFLOWS','Ready to configure','Core processes will be added in the next build phase.'],['APPROVALS','Not configured','Review and approval steps will be set up later.']].forEach(([label,value,detail])=>{const card=document.createElement('article');card.className='department-preview-card';const a=document.createElement('small');a.textContent=label;const b=document.createElement('b');b.textContent=value;const c=document.createElement('span');c.textContent=detail;card.append(a,b,c);snapshotGrid.append(card);});
    snapshot.append(snapshotHeading,snapshotGrid);
    const capabilitySection=view.querySelector('.department-blueprint-section');
    capabilitySection?.before(snapshot);
    const queue=document.createElement('section');queue.className='department-blueprint-section department-queue-section';
    const queueHeading=document.createElement('div');queueHeading.className='department-blueprint-heading';
    const queueTitle=document.createElement('div');queueTitle.innerHTML='<span>04 / DAILY WORK</span><h2>Work queue</h2>';
    const queueHint=document.createElement('small');queueHint.textContent='Tasks and reviews for this department';
    queueHeading.append(queueTitle,queueHint);
    const queueEmpty=document.createElement('div');queueEmpty.className='department-preview-note';queueEmpty.innerHTML='<b>Nothing queued yet.</b> Department tasks, requests and items needing review will appear here after this workspace is configured.';
    queue.append(queueHeading,queueEmpty);
    view.querySelector('.department-connected-strip')?.after(queue);
    view.querySelector('#department-preview-title').textContent=profile.name;
    view.querySelector('.department-preview-summary').textContent=profile.summary;
    const flow=view.querySelector('.department-flow-grid');
    workflowSteps.forEach((step,index)=>{const item=document.createElement('article');item.className='department-flow-step';const number=document.createElement('small');number.textContent='STEP 0'+(index+1);const title=document.createElement('b');title.textContent=step;const detail=document.createElement('span');detail.textContent=['Bring the right records into one place.','Make patterns and dependencies easier to understand.','Keep decisions reviewable and approval-led.','Feed verified outcomes back into the business.'][index];item.append(number,title,detail);flow.append(item);});
    const grid=view.querySelector('.department-preview-grid');
    profile.features.forEach(item=>{const card=document.createElement('article');card.className='department-preview-card';const number=document.createElement('small');number.textContent=item[0]+' / CAPABILITY';const heading=document.createElement('b');heading.textContent=item[1];const detail=document.createElement('span');detail.textContent=item[2];card.append(number,heading,detail);grid.append(card);});
    mountDepartmentEventInbox(key,view);
    view.querySelector('.department-preview-back').addEventListener('click',()=>{view.remove();department.classList.add('open');department.querySelector('[data-department="'+key+'"]')?.focus();});
  }
  department.querySelectorAll('[data-department]').forEach(button=>button.addEventListener('click',()=>{
    const key=button.dataset.department;department.classList.remove('open');
    if(key==='finance'){departmentOpenedFromLogin=false;lastFocus=null;setDepartmentViewport(false);navigate('finance');return;}
    openDepartmentWorkspace(key);
  }));
  window.aurexOpenAuthorizedDepartments=function(){
    departmentOpenedFromLogin=true;
    setDepartmentViewport(true);
    lastFocus=document.activeElement;
    department.classList.add('open');
    department.querySelector('[data-department]:not([hidden])')?.focus();
  };
  if(window.aurexEmployee&&!document.body.classList.contains('demo-locked'))window.aurexOpenAuthorizedDepartments();
  try{
    if(sessionStorage.getItem('aurex-demo-employee-entry')==='1'&&!document.body.classList.contains('demo-locked')){
      departmentOpenedFromLogin=true;
      department.classList.add('open');
    }
  }catch(error){}
  search.addEventListener('input',()=>renderResults(search.value));
  command.addEventListener('click',event=>{if(event.target===command)closeCommand();});
  department.addEventListener('click',event=>{if(event.target===department)closeDepartment();});
  document.addEventListener('keydown',event=>{
    const typing=event.target instanceof HTMLElement&&(
      event.target.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)
    );
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){
      event.preventDefault();
      if(command.classList.contains('open'))closeCommand();else openCommand();
      return;
    }
    if(event.key==='Escape'){
      if(command.classList.contains('open'))closeCommand();
      if(department.classList.contains('open'))closeDepartment();
      return;
    }
    if(!typing&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&event.key==='/'){
      event.preventDefault();openCommand();
    }
    if(command.classList.contains('open')&&event.key==='Enter'){
      const first=results.querySelector('button');if(first)first.click();
    }
  });

  // Decorative globe motion removed in favour of the clean green-and-white interface.

  // Ambient meteor-like star trails, visible only in dark mode.
  if(!document.querySelector('.aurex-starfield')){
    const starfield=document.createElement('div');
    starfield.className='aurex-starfield';
    starfield.setAttribute('aria-hidden','true');
    const starPaths=[
      {x:'-8%',y:'-10%',duration:'58s',delay:'-31s',tail:'54px'},
      {x:'14%',y:'-24%',duration:'66s',delay:'-8s',tail:'68px'},
      {x:'38%',y:'-32%',duration:'72s',delay:'-49s',tail:'48px'},
      {x:'-22%',y:'22%',duration:'64s',delay:'-19s',tail:'60px'},
      {x:'62%',y:'-18%',duration:'76s',delay:'-57s',tail:'52px'},
      {x:'-12%',y:'58%',duration:'82s',delay:'-38s',tail:'44px'}
    ];
    starPaths.forEach(path=>{
      const star=document.createElement('span');
      star.className='aurex-star';
      star.style.setProperty('--start-x',path.x);
      star.style.setProperty('--start-y',path.y);
      star.style.setProperty('--duration',path.duration);
      star.style.setProperty('--delay',path.delay);
      star.style.setProperty('--tail',path.tail);
      starfield.append(star);
    });
    document.body.prepend(starfield);
  }

  // Brief, randomly-positioned multicolour sparkles across the visible workspace.
  if(!document.querySelector('.aurex-sparkle-layer')&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches){
    const sparkleLayer=document.createElement('div');
    sparkleLayer.className='aurex-sparkle-layer';
    sparkleLayer.setAttribute('aria-hidden','true');
    document.body.append(sparkleLayer);
    const sparkleColours=[
      ['#16c784','rgba(22,199,132,.35)'],
      ['#24b8e6','rgba(36,184,230,.32)'],
      ['#a78bfa','rgba(167,139,250,.34)'],
      ['#ffbf47','rgba(255,191,71,.34)'],
      ['#fb7185','rgba(251,113,133,.32)'],
      ['#f4f7ff','rgba(244,247,255,.38)']
    ];
    let sparkleCount=0;
    function createSparkle(){
      if(!sparkleLayer.isConnected)return;
      if(!document.hidden&&sparkleCount<18){
        const colour=sparkleColours[Math.floor(Math.random()*sparkleColours.length)];
        const sparkle=document.createElement('span');
        sparkle.className='aurex-sparkle';
        sparkle.style.setProperty('--spark-x',(Math.random()*98+1)+'vw');
        sparkle.style.setProperty('--spark-y',(Math.random()*94+2)+'vh');
        sparkle.style.setProperty('--spark-size',(2+Math.random()*3.5)+'px');
        sparkle.style.setProperty('--spark-colour',colour[0]);
        sparkle.style.setProperty('--spark-glow',colour[1]);
        sparkle.style.setProperty('--spark-duration',(1.1+Math.random()*.9)+'s');
        sparkleLayer.append(sparkle);
        sparkleCount++;
        sparkle.addEventListener('animationend',()=>{sparkle.remove();sparkleCount=Math.max(0,sparkleCount-1);},{once:true});
      }
      window.setTimeout(createSparkle,260+Math.random()*560);
    }
    createSparkle();
  }

  // Collapsible top-left navigation drawer.
  const drawerStyle=document.createElement('style');
  drawerStyle.id='aurex-navigation-drawer-styles';
  drawerStyle.textContent=`
    .aurex-menu-trigger{position:absolute;top:24px;left:20px;z-index:125;width:38px;height:38px;min-width:38px;min-height:38px;box-sizing:border-box;display:grid;place-items:center;padding:0;border:1px solid rgba(219,255,235,.34);border-radius:11px;background:rgba(255,255,255,.12);color:#fff;box-shadow:0 3px 10px rgba(0,25,14,.14);cursor:pointer;font:650 19px/1 system-ui;transition:background-color .16s ease,border-color .16s ease,box-shadow .16s ease!important}
    .aurex-menu-trigger:hover{background:#eff9f3;border-color:#9ed1b2;box-shadow:0 8px 22px rgba(18,65,42,.14)}
    .aurex-drawer-backdrop{position:fixed;inset:0;z-index:118;background:rgba(10,25,17,.34);opacity:0;visibility:hidden;pointer-events:none;transition:opacity .34s ease,visibility .34s ease!important}
    .app-sidebar{position:fixed!important;inset:0 auto 0 0!important;z-index:120!important;display:flex!important;flex-direction:column!important;width:min(318px,88vw)!important;height:100dvh!important;padding:24px 18px 20px!important;background:var(--surface)!important;border-right:1px solid var(--line)!important;border-radius:0 18px 18px 0!important;box-shadow:18px 0 48px rgba(14,45,28,.14)!important;transform:translateX(-105%)!important;visibility:hidden;pointer-events:none;transition:transform .42s cubic-bezier(.22,.78,.24,1),visibility .42s!important}
    .app-sidebar.drawer-open{transform:translateX(0)!important;visibility:visible;pointer-events:auto}
    .aurex-drawer-backdrop.drawer-open{opacity:1;visibility:visible;pointer-events:auto}
    .sidebar-brand{display:flex!important;position:relative!important;width:100%;padding:3px 48px 27px 7px!important}
    .aurex-drawer-close{position:absolute;top:0;right:0;width:38px;height:38px;display:grid;place-items:center;border:1px solid var(--line);border-radius:10px;background:var(--surface);color:var(--ink);font:26px/1 system-ui;cursor:pointer;transition:background-color .2s ease,border-color .2s ease,transform .2s ease!important}
    .aurex-drawer-close:hover{background:#edf8f1;border-color:#a8d6b8;transform:rotate(90deg)!important}
    .sidebar-brand>span:last-child,.sidebar-label,.sidebar-nav button .nav-text,.sidebar-bottom button .nav-text,.sidebar-status{display:initial!important}
    .sidebar-nav{width:100%!important;display:grid!important;gap:6px!important}
    .sidebar-nav button,.sidebar-bottom button{display:flex!important;justify-content:flex-start!important;padding:12px 13px!important;min-height:46px!important}
    .sidebar-status{display:block!important;margin-top:15px!important}.sidebar-bottom{display:block!important}
    main{max-width:1680px!important;width:calc(100% - 48px)!important;margin:0 auto!important;padding:28px clamp(18px,3.2vw,52px) 64px!important}
    .app-header{padding-left:66px!important}
    body.demo-locked .aurex-menu-trigger,body.demo-locked .aurex-drawer-backdrop{display:none!important}
    @media(max-width:560px){.aurex-menu-trigger{top:12px;left:12px;width:40px;height:40px;border-radius:11px}main{width:calc(100% - 20px)!important;padding:12px 10px calc(34px + env(safe-area-inset-bottom))!important}.app-header{padding:12px 10px 12px 58px!important}.app-sidebar{width:min(310px,88vw)!important;padding:19px 15px 18px!important}}
    @media(prefers-reduced-motion:reduce){.app-sidebar,.aurex-drawer-backdrop,.aurex-menu-trigger,.aurex-drawer-close{transition:none!important}}
    /* Compact, evenly-spaced menu control with a clear gap before the header content. */
    .app-header{position:relative!important;padding-left:76px!important;overflow:visible!important;z-index:1000!important}
    .aurex-menu-trigger{position:absolute!important;top:24px!important;left:20px!important;width:38px!important;height:38px!important;min-width:38px!important;min-height:38px!important;padding:0!important;box-sizing:border-box!important;border-radius:11px!important;font-size:19px!important}
    .aurex-menu-trigger:hover{background:rgba(255,255,255,.22);border-color:rgba(255,255,255,.58);box-shadow:0 5px 14px rgba(0,25,14,.18)}
    .aurex-menu-trigger:focus-visible{outline:2px solid #fff;outline-offset:3px}
    .header-actions{position:relative!important;z-index:70!important}
    .account-menu{position:relative!important;z-index:72!important}
    .account-menu>summary{cursor:pointer;outline-offset:3px}
    .account-trigger{min-height:44px!important;gap:10px!important;padding:6px 11px!important;border:1px solid var(--line)!important;border-radius:12px!important;box-shadow:0 3px 12px rgba(15,45,30,.06)!important}
    .account-avatar{flex:0 0 30px!important;width:30px!important;height:30px!important}
    .account-dropdown{right:0!important;top:calc(100% + 10px)!important;width:min(320px,calc(100vw - 24px))!important;max-height:min(72vh,560px)!important;overflow-y:auto!important;overscroll-behavior:contain!important;padding:12px!important;border:1px solid var(--line)!important;border-radius:16px!important;background:var(--surface)!important;box-shadow:0 20px 54px rgba(12,35,23,.22)!important;z-index:80!important}
    .account-dropdown-head{gap:5px!important;padding:10px 10px 14px!important;margin-bottom:7px!important;border-bottom:1px solid var(--line)!important}
    .account-dropdown-head b{font-size:15px!important;font-weight:750!important;color:var(--ink)!important}
    .account-dropdown-head span{font-size:11px!important;line-height:1.45!important}
    .account-menu-item{min-height:54px!important;gap:12px!important;padding:10px!important;border-radius:10px!important;white-space:normal!important}
    .account-menu-item>span:first-child{display:grid!important;place-items:center!important;flex:0 0 34px!important;width:34px!important;height:34px!important;border:1px solid var(--line)!important;border-radius:10px!important;background:var(--bg)!important;color:var(--accent)!important;font-size:17px!important}
    .account-menu-item>span:last-child{min-width:0!important;gap:3px!important}
    .account-menu-item b{font-size:13px!important;line-height:1.3!important;color:var(--ink)!important}
    .account-menu-item small{font-size:11px!important;line-height:1.4!important;white-space:normal!important}
    .account-menu-item:hover,.account-menu-item:focus-visible{background:color-mix(in srgb,var(--accent) 8%,var(--surface))!important;outline:none}
    .account-menu-item:disabled{opacity:.55!important;cursor:not-allowed!important}
    .logout-menu-item[aria-disabled="true"]{opacity:.62!important;cursor:default!important;pointer-events:none!important}
    .account-menu-note{margin-top:8px!important;padding:10px!important;border:1px solid var(--line)!important;border-radius:10px!important;background:var(--bg)!important;font-size:11px!important;line-height:1.5!important}
    @media(max-width:560px){
      .aurex-menu-trigger{top:13px!important;left:12px!important;width:34px!important;height:34px!important;min-width:34px!important;min-height:34px!important;font-size:17px!important}
      .app-header{padding:15px 12px 15px 60px!important}
      .account-dropdown{right:0!important;width:min(320px,calc(100vw - 24px))!important;max-height:68vh!important}
    }
  `;
  document.head.append(drawerStyle);
  const menuTrigger=document.createElement('button');
  menuTrigger.type='button';menuTrigger.className='aurex-menu-trigger';
  menuTrigger.id='aurex-menu-trigger';menuTrigger.setAttribute('aria-label','Open navigation menu');
  menuTrigger.setAttribute('aria-expanded','false');menuTrigger.setAttribute('aria-controls','aurex-primary-navigation');
  menuTrigger.innerHTML='<span aria-hidden="true">☰</span>';
  const sidebar=document.querySelector('.app-sidebar');
  if(sidebar){
    sidebar.id='aurex-primary-navigation';
    const backdrop=document.createElement('div');
    backdrop.className='aurex-drawer-backdrop';backdrop.id='aurex-drawer-backdrop';
    backdrop.setAttribute('aria-hidden','true');
    const closeButton=document.createElement('button');
    closeButton.type='button';closeButton.className='aurex-drawer-close';
    closeButton.id='aurex-drawer-close';closeButton.setAttribute('aria-label','Close navigation menu');
    closeButton.textContent='×';
    sidebar.querySelector('.sidebar-brand')?.append(closeButton);
    const header=document.querySelector('.app-header');
    if(header)header.append(menuTrigger);else document.body.append(menuTrigger);
    document.body.append(backdrop);
    function openDrawer(){
      sidebar.classList.add('drawer-open');backdrop.classList.add('drawer-open');
      document.body.classList.add('aurex-drawer-is-open');
      menuTrigger.setAttribute('aria-expanded','true');
      menuTrigger.setAttribute('aria-label','Open navigation menu');
      menuTrigger.innerHTML='<span aria-hidden="true">☰</span>';
      closeButton.focus();
    }
    function closeDrawer(restoreFocus){
      sidebar.classList.remove('drawer-open');backdrop.classList.remove('drawer-open');
      document.body.classList.remove('aurex-drawer-is-open');
      menuTrigger.setAttribute('aria-expanded','false');
      menuTrigger.setAttribute('aria-label','Open navigation menu');
      menuTrigger.innerHTML='<span aria-hidden="true">☰</span>';
      if(restoreFocus)menuTrigger.focus();
    }
    menuTrigger.addEventListener('click',()=>{
      if(sidebar.classList.contains('drawer-open'))closeDrawer(false);
      else openDrawer();
    });
    closeButton.addEventListener('click',()=>closeDrawer(true));
    backdrop.addEventListener('click',()=>closeDrawer(true));
    sidebar.querySelectorAll('.sidebar-nav button,.sidebar-bottom button').forEach(button=>{
      button.addEventListener('click',()=>closeDrawer(false));
    });
    document.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&sidebar.classList.contains('drawer-open'))closeDrawer(true);
    });
  }

})();
