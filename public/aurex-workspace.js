(function(){
  'use strict';
  const byId=id=>document.getElementById(id);
  const department=byId('department-overlay');
  const command=byId('command-overlay');
  const search=byId('command-search');
  const results=byId('command-results');
  if(!department||!command||!search||!results)return;

  const routes=[
    {name:'Today dashboard',keywords:'home dashboard overview cash forecast',target:'today'},
    {name:'Finance workspace',keywords:'finance invoices bills banking expenses',target:'finance'},
    {name:'AUREX Intelligence',keywords:'intelligence monitoring insights forecast',target:'intelligence'},
    {name:'Approvals & review',keywords:'approvals review pending actions documents',target:'approvals'},
    {name:'Reports & exports',keywords:'reports export profit loss cashflow',target:'reports'},
    {name:'Settings',keywords:'settings preferences company currency',target:'settings'}
  ];
  let lastFocus=null;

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
      empty.textContent='No matching page found. Try Finance, Reports or Settings.';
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
    setActive(target==='finance'?'departments':target);
    if(target==='departments'){
      lastFocus=document.activeElement;
      department.classList.add('open');
      byId('select-finance')?.focus();
      return;
    }
    if(target==='command'){openCommand();return;}
    if(target==='finance'){
      window.scrollTo({top:0,left:0,behavior:'auto'});
      return;
    }
    if(target==='settings'){byId('settings-open')?.click();return;}
    if(target==='reports'){byId('reports-open')?.click();return;}
    const targetIds={
      today:'kpis',
      finance:'transaction-center',
      intelligence:'autonomy-monitor-card',
      approvals:'ins'
    };
    const element=byId(targetIds[target]);
    const section=target==='approvals'?(element?.closest('.card')||element):element;
    if(section)section.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});
  }
  function closeDepartment(){
    department.classList.remove('open');
    if(lastFocus&&lastFocus.isConnected&&!lastFocus.closest('[hidden]')&&typeof lastFocus.focus==='function')lastFocus.focus();
  }
  document.querySelectorAll('.sidebar-nav [data-view]').forEach(button=>{
    button.addEventListener('click',()=>navigate(button.dataset.view));
  });
  byId('sidebar-settings')?.addEventListener('click',()=>navigate('settings'));
  byId('department-close')?.addEventListener('click',closeDepartment);
  byId('command-close')?.addEventListener('click',closeCommand);
  byId('select-finance')?.addEventListener('click',()=>{
    department.classList.remove('open');
    lastFocus=null;
    navigate('finance');
  });
  byId('demo-continue')?.addEventListener('click',()=>{
    lastFocus=document.activeElement;
    department.classList.add('open');
    byId('select-finance')?.focus();
  });
  try{
    if(sessionStorage.getItem('aurex-demo-employee-entry')==='1'&&!document.body.classList.contains('demo-locked')){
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
})();
