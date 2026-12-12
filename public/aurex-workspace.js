(function(){
  'use strict';
  const byId=id=>document.getElementById(id);
  // Render the account menu in the document layer so dashboard cards and overflow containers cannot cover it.
  const accountMenu=document.querySelector('.account-menu');
  if(accountMenu){
    const accountTrigger=accountMenu.querySelector('.account-trigger');
    const accountDropdown=accountMenu.querySelector('.account-dropdown');
    if(accountDropdown&&accountDropdown.parentElement!==document.body)document.body.appendChild(accountDropdown);
    const positionAccountDropdown=()=>{
      if(!accountTrigger||!accountDropdown)return;
      const rect=accountTrigger.getBoundingClientRect(),gap=8,pad=12;
      const width=Math.min(290,window.innerWidth-pad*2);
      const left=Math.max(pad,Math.min(window.innerWidth-width,rect.right-width));
      accountDropdown.style.width=width+'px';
      accountDropdown.style.left=left+'px';
      accountDropdown.style.right='auto';
      accountDropdown.style.position='fixed';
      accountDropdown.style.zIndex='100000';
      const estimatedHeight=Math.min(accountDropdown.scrollHeight||360,window.innerHeight-pad*2);
      const below=window.innerHeight-rect.bottom-gap-pad;
      const top=below>=Math.min(estimatedHeight,220)?rect.bottom+gap:Math.max(pad,rect.top-gap-estimatedHeight);
      accountDropdown.style.top=top+'px';
      accountDropdown.style.maxHeight='calc(100dvh - 24px)';
    };
    const closeAccountMenu=()=>{
      accountMenu.classList.remove('is-open');
      accountDropdown?.classList.remove('is-open');
      if(accountDropdown){accountDropdown.style.setProperty('display','none','important');accountDropdown.setAttribute('aria-hidden','true');}
      accountTrigger?.setAttribute('aria-expanded','false');
    };
    const openAccountMenu=()=>{
      if(!accountDropdown||!accountTrigger)return;
      accountMenu.classList.add('is-open');
      accountDropdown.classList.add('is-open');
      accountDropdown.removeAttribute('aria-hidden');
      accountDropdown.style.setProperty('display','block','important');
      accountDropdown.style.setProperty('visibility','visible','important');
      accountDropdown.style.setProperty('opacity','1','important');
      accountDropdown.style.setProperty('pointer-events','auto','important');
      positionAccountDropdown();
      accountTrigger.setAttribute('aria-expanded','true');
    };
    closeAccountMenu();
    accountTrigger?.addEventListener('click',event=>{
      event.preventDefault();
      event.stopPropagation();
      if(accountMenu.classList.contains('is-open'))closeAccountMenu();else openAccountMenu();
    });
    document.addEventListener('click',event=>{
      if(!accountMenu.contains(event.target)&&!accountDropdown?.contains(event.target))closeAccountMenu();
    });
    document.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&accountMenu.classList.contains('is-open')){closeAccountMenu();accountTrigger?.focus();}
    });
    window.addEventListener('resize',()=>{if(accountMenu.classList.contains('is-open'))positionAccountDropdown();});
    window.addEventListener('scroll',()=>{if(accountMenu.classList.contains('is-open'))positionAccountDropdown();},true);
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
    {name:'Clients & suppliers',keywords:'clients customers suppliers directory company profiles',target:'clients'},
    {name:'AUREX Intelligence',keywords:'intelligence monitoring insights forecast AI',target:'intelligence'},
    {name:'Activity & audit trail',keywords:'activity history audit log recorded actions',target:'activity'},
    {name:'Reports & exports',keywords:'reports export profit loss cashflow',target:'reports'},
    {name:'Help & support',keywords:'help support ticket contact issue',target:'support'},
    {name:'User management',keywords:'users employees access permissions accounts',target:'users'},
    {name:'Change password',keywords:'password account security credentials',target:'password'},
    {name:'Settings',keywords:'settings preferences company currency appearance',target:'settings'}
  ];
  let lastFocus=null;
  let departmentOpenedFromLogin=false;

  // Never restore a stale deep scroll position when AUREX is opened or reloaded.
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
    if(target!=='reports'&&byId('reports-panel')&&!byId('reports-panel').hidden)byId('reports-back')?.click();
    if(target!=='settings'&&byId('settings-panel')&&!byId('settings-panel').hidden)byId('settings-back')?.click();
    closeCommand();
    const homeTargets=['today','finance','departments','invoices','documents','banking','working-capital','clients','intelligence','activity','support','users','password'];
    if(homeTargets.includes(target))window.returnToAurexHome?.();
    const activeTarget=target==='finance'||target==='departments'?'departments':['invoices','documents','banking','working-capital','clients','support','users','password'].includes(target)?'today':target;
    setActive(activeTarget);
    if(target==='departments'){
      lastFocus=document.activeElement;
      department.classList.add('open');
      department.querySelector('[data-department]')?.focus();
      return;
    }
    if(target==='command'){openCommand();return;}
    if(target==='finance'){window.scrollTo({top:0,left:0,behavior:'auto'});return;}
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
    if(departmentOpenedFromLogin){
      departmentOpenedFromLogin=false;
      try{sessionStorage.removeItem('aurex-demo-employee-entry');}catch(error){}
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
  function openDepartmentWorkspace(key){
    const profile=departmentProfiles[key];if(!profile)return;
    document.querySelector('.department-workspace-preview')?.remove();
    const view=document.createElement('section');view.className='department-workspace-preview';view.setAttribute('role','dialog');view.setAttribute('aria-modal','true');view.setAttribute('aria-labelledby','department-preview-title');
    view.innerHTML='<div class="department-preview-top"><div class="department-preview-brand">AUREX<small>BEYOND NUMBERS. INTO INTELLIGENCE.</small></div><button class="department-preview-back" type="button">← ALL DEPARTMENTS</button></div><div class="department-preview-content"><div class="department-preview-kicker">DEPARTMENT WORKSPACE / FOUNDATION PREVIEW</div><h1 id="department-preview-title"></h1><p class="department-preview-summary"></p><div class="department-preview-grid"></div><div class="department-preview-note">This is a workspace foundation preview, not a live operational module. Department-specific data connections, workflows, permissions and actions are not yet implemented. No operational data or business results are being represented here.</div></div>';
    view.querySelector('#department-preview-title').textContent=profile.name;
    view.querySelector('.department-preview-summary').textContent=profile.summary;
    const grid=view.querySelector('.department-preview-grid');
    profile.features.forEach(item=>{const card=document.createElement('article');card.className='department-preview-card';const number=document.createElement('small');number.textContent=item[0]+' / CAPABILITY';const heading=document.createElement('b');heading.textContent=item[1];const detail=document.createElement('span');detail.textContent=item[2];card.append(number,heading,detail);grid.append(card);});
    view.querySelector('.department-preview-back').addEventListener('click',()=>{view.remove();department.classList.add('open');department.querySelector('[data-department="'+key+'"]')?.focus();});
    document.body.append(view);view.querySelector('.department-preview-back').focus();
  }
  department.querySelectorAll('[data-department]').forEach(button=>button.addEventListener('click',()=>{
    const key=button.dataset.department;department.classList.remove('open');
    if(key==='finance'){departmentOpenedFromLogin=false;lastFocus=null;navigate('finance');return;}
    openDepartmentWorkspace(key);
  }));
  byId('demo-continue')?.addEventListener('click',()=>{
    departmentOpenedFromLogin=true;
    lastFocus=document.activeElement;
    department.classList.add('open');
    department.querySelector('[data-department]')?.focus();
  });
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
    .app-header{position:relative!important;padding-left:76px!important;overflow:hidden!important}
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
