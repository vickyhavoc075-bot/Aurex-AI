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

  // Lightweight animated globe: pauses in background tabs and respects reduced motion.
  const canvas=byId('globe');
  const context=canvas?.getContext?.('2d');
  if(!canvas||!context)return;
  const points=[];
  const colors=['#38bdf8','#6366f1','#a855f7','#ec4899','#f59e0b','#14b8a6'];
  for(let i=0;i<520;i++){
    const y=1-2*(i+.5)/520,r=Math.sqrt(1-y*y),angle=i*2.39996;
    points.push({x:Math.cos(angle)*r,y,z:Math.sin(angle)*r});
  }
  let width=0,height=0,radius=0,centerX=0,centerY=0,frame=0,lastFrame=0,paused=false;
  const reduceMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
  function resize(){
    const ratio=Math.min(1.5,window.devicePixelRatio||1);
    width=window.innerWidth;height=window.innerHeight;
    canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
    context.setTransform(ratio,0,0,ratio,0,0);
    radius=Math.min(width<560?165:470,Math.max(width<560?125:220,Math.min(width,height)*.46));
    centerX=width>820?width*.61:width*.5;
    centerY=width<560?height*.32:height*.52;
    if(reduceMotion.matches)draw(0);
  }
  function draw(time){
    context.clearRect(0,0,width,height);
    const angle=time*.000025+.8,cos=Math.cos(angle),sin=Math.sin(angle);
    const dark=document.documentElement.dataset.theme==='dark';
    context.beginPath();context.arc(centerX,centerY,radius,0,Math.PI*2);
    context.strokeStyle=dark?'rgba(56,189,248,.22)':'rgba(16,36,63,.16)';
    context.lineWidth=1;context.stroke();
    points.forEach(point=>{
      const x=point.x*cos+point.z*sin,z=-point.x*sin+point.z*cos;
      if(z<-.08)return;
      context.fillStyle=dark?(z>.6?'rgba(125,211,252,.66)':'rgba(56,189,248,.18)'):(z>.6?'rgba(16,36,63,.42)':'rgba(16,36,63,.12)');
      const size=z>.65?1.5:1;
      context.fillRect(centerX+x*radius,centerY-point.y*radius,size,size);
    });
    const nodes=[[-.78,-.22],[.04,-.1],[.48,.18],[.82,-.34],[-.22,.56],[.34,-.62]];
    nodes.forEach((point,index)=>{
      const x=point[0]*cos+point[1]*sin,z=-point[0]*sin+point[1]*cos;
      if(z<-.2)return;
      const px=centerX+x*radius,py=centerY-point[1]*radius;
      context.beginPath();context.arc(px,py,2,0,Math.PI*2);context.fillStyle=colors[index];context.fill();
      context.beginPath();context.arc(px,py,8,0,Math.PI*2);context.strokeStyle=colors[index]+'55';context.stroke();
    });
  }
  function animate(time){
    if(paused||document.hidden||reduceMotion.matches){frame=0;return;}
    if(time-lastFrame>=40){draw(time);lastFrame=time;}
    frame=window.requestAnimationFrame(animate);
  }
  function start(){if(!frame&&!paused&&!document.hidden&&!reduceMotion.matches)frame=window.requestAnimationFrame(animate);}
  function stop(){paused=true;if(frame)window.cancelAnimationFrame(frame);frame=0;}
  function resume(){paused=false;if(reduceMotion.matches)draw(0);else start();}
  window.addEventListener('resize',resize,{passive:true});
  document.addEventListener('visibilitychange',()=>document.hidden?stop():resume());
  reduceMotion.addEventListener?.('change',()=>reduceMotion.matches?stop():resume());
  new MutationObserver(()=>{if(reduceMotion.matches)draw(0);}).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  resize();if(reduceMotion.matches)draw(0);else start();
})();