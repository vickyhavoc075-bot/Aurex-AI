(function(){
  'use strict';
  function init(){
    const main=document.querySelector('main');
    if(!main||document.getElementById('finance-workspace-tabs'))return;
    const byId=id=>document.getElementById(id);
    const header=main.querySelector(':scope > .app-header');
    const kpis=byId('kpis'),monitor=byId('autonomy-monitor-card'),chart=byId('chart');
    const chartCard=chart?.closest('section.card'),chartGrid=chartCard?.parentElement;
    const insightsCard=chartGrid?.querySelector(':scope > section.card:not(.chart-card)');
    const documents=byId('document-reader'),transactions=byId('transaction-center'),ledger=byId('ledger-panel');
    const receivables=byId('recv')?.closest('.grid'),activity=byId('log')?.closest('section.card'),ai=byId('aurex-ai');
    if(!header||!kpis||!chartCard||!transactions||!documents||!ledger)return;
    const style=document.createElement('style');style.id='aurex-finance-workspace-layout';
    style.textContent=`
      #autonomy-monitor-card{--health-color:#8b9690;position:relative;display:grid;grid-template-columns:88px minmax(0,1fr);align-items:center;gap:12px;overflow:hidden;margin:0 0 14px;padding:12px 16px;border:1px solid color-mix(in srgb,var(--health-color) 24%,var(--line));border-radius:12px;background:color-mix(in srgb,var(--health-color) 3%,var(--surface))}
      #autonomy-monitor-card:before{content:"";width:60px;height:60px;grid-column:1;grid-row:1 / span 3;border-radius:50%;border:1px solid color-mix(in srgb,var(--health-color) 24%,transparent);box-shadow:inset 0 0 0 7px color-mix(in srgb,var(--health-color) 5%,transparent),inset 0 0 0 14px color-mix(in srgb,var(--health-color) 8%,transparent),0 0 18px color-mix(in srgb,var(--health-color) 9%,transparent);background:radial-gradient(circle,var(--health-color) 0 4px,transparent 5px 100%);position:relative;animation:aurex-health-pulse 3.2s ease-in-out infinite}
      #autonomy-monitor-card:after{content:attr(data-health-label);position:absolute;left:16px;top:50%;width:60px;transform:translateY(-50%);text-align:center;color:var(--health-color);font-size:7px;font-weight:800;letter-spacing:.045em;line-height:1.2}
      #autonomy-monitor-card h2{grid-column:2;grid-row:1;margin:0;font:600 15px/1.25 Georgia,serif;color:var(--ink)}
      #autonomy-monitor-card #autonomy-status{grid-column:2;grid-row:2;margin:3px 0 0;display:flex;align-items:center;gap:8px;font-size:11px;line-height:1.35;color:var(--mute)}
      #autonomy-monitor-card #autonomy-status:before{content:"";width:7px;height:7px;flex:0 0 7px;border-radius:50%;background:var(--health-color);box-shadow:0 0 0 4px color-mix(in srgb,var(--health-color) 12%,transparent)}
      #autonomy-monitor-card #autonomy-insights{grid-column:2;margin:4px 0 0;padding:0;border:0;border-radius:0;background:transparent;min-height:0;font-size:11px;line-height:1.35;color:var(--mute)}
      #autonomy-monitor-card #autonomy-insights:empty{display:none}
      #autonomy-monitor-card #autonomy-insights p{margin:0}
      @keyframes aurex-health-pulse{0%,100%{box-shadow:inset 0 0 0 7px color-mix(in srgb,var(--health-color) 5%,transparent),inset 0 0 0 14px color-mix(in srgb,var(--health-color) 8%,transparent),0 0 14px color-mix(in srgb,var(--health-color) 8%,transparent)}50%{box-shadow:inset 0 0 0 7px color-mix(in srgb,var(--health-color) 8%,transparent),inset 0 0 0 14px color-mix(in srgb,var(--health-color) 11%,transparent),0 0 22px color-mix(in srgb,var(--health-color) 14%,transparent)}}
      @media(max-width:560px){#autonomy-monitor-card{grid-template-columns:64px minmax(0,1fr);gap:10px;padding:11px 12px}#autonomy-monitor-card:before{width:52px;height:52px}#autonomy-monitor-card:after{left:12px;width:52px;font-size:6px}}
      @media(prefers-reduced-motion:reduce){#autonomy-monitor-card:before{animation:none}}
      .finance-ledger-forecast{margin:0 0 14px;padding:14px;border:1px solid var(--line);border-radius:12px;background:var(--surface)}
      .finance-ledger-forecast-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
      .finance-ledger-forecast-head h3{margin:0;color:var(--ink);font:600 15px/1.3 Georgia,serif}
      .finance-ledger-forecast-head p{margin:3px 0 0;color:var(--mute);font-size:10px;line-height:1.4}
      .finance-ledger-forecast-head button{flex:0 0 auto;padding:7px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--accent);font:600 11px inherit;font-family:inherit;cursor:pointer}
      .finance-ledger-forecast-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
      .finance-ledger-forecast-metric{min-width:0;padding:10px;border:1px solid var(--line);border-radius:9px;background:var(--bg)}
      .finance-ledger-forecast-metric span{display:block;color:var(--mute);font-size:10px;line-height:1.3}
      .finance-ledger-forecast-metric b{display:block;margin-top:5px;color:var(--ink);font-size:16px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
      .finance-ledger-forecast-status{margin:10px 0 0;color:var(--mute);font-size:11px;line-height:1.45}
      .finance-ledger-forecast-status[data-state="attention"]{color:#b7791f}
      .finance-ledger-forecast-status[data-state="healthy"]{color:#26835d}
      @media(max-width:560px){.finance-ledger-forecast-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.finance-ledger-forecast-metric b{font-size:14px}}
      #finance-workspace-container{display:block;border:0;padding:0;margin:0;background:transparent;min-width:0}\n      #finance-workspace-tabs{position:relative;top:auto;z-index:auto;display:flex;gap:7px;overflow-x:auto;overflow-y:visible;overscroll-behavior-x:contain;padding:10px 2px;margin:0 0 16px;background:color-mix(in srgb,var(--bg) 92%,transparent);border-bottom:1px solid var(--line);scrollbar-width:thin}
      #finance-workspace-tabs button{flex:0 0 auto;border:1px solid transparent;border-radius:9px;padding:9px 13px;background:transparent;color:var(--mute);font:600 13px/1.2 inherit;font-family:inherit;cursor:pointer;white-space:nowrap;transition:background .2s ease,color .2s ease,border-color .2s ease}
      #finance-workspace-tabs button:hover{background:color-mix(in srgb,var(--accent) 7%,var(--surface));color:var(--ink)}
      #finance-workspace-tabs button[aria-selected="true"]{background:var(--surface);border-color:color-mix(in srgb,var(--accent) 34%,var(--line));color:var(--accent);box-shadow:0 3px 12px rgba(15,45,30,.06)}
      .finance-view-panel[hidden]{display:none!important}.finance-view-panel{min-width:0;animation:finance-panel-in .32s cubic-bezier(.2,.7,.2,1) both}
      @keyframes finance-panel-in{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:translateY(0)}}
      .finance-view-intro{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;margin:2px 0 14px}
      .finance-view-intro h2{font:600 20px/1.25 Georgia,serif;margin:0;color:var(--ink)}.finance-view-intro p{font-size:12px;color:var(--mute);margin:4px 0 0}
      .finance-quick-actions{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 14px}
      .finance-quick-actions button{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink);padding:9px 12px;font:600 12px/1.2 inherit;font-family:inherit;cursor:pointer;transition:border-color .2s ease,background .2s ease,transform .2s ease}
      .finance-quick-actions button:hover{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 5%,var(--surface));transform:translateY(-1px)}
      .finance-quick-actions button span:first-child{color:var(--accent);font-size:15px}.finance-view-panel #kpis{margin-bottom:14px}
      .finance-overview-insight{display:flex;align-items:flex-start;gap:10px;margin:0 0 12px;padding:12px 14px;border:1px solid color-mix(in srgb,var(--accent) 22%,var(--line));border-radius:10px;background:color-mix(in srgb,var(--accent) 5%,var(--surface));color:var(--ink)}
      .finance-overview-insight-mark{flex:0 0 auto;color:var(--accent);font-size:17px;line-height:1.2}.finance-overview-insight-copy{min-width:0;font-size:13px;line-height:1.45}.finance-overview-insight-copy strong{display:block;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--accent);margin-bottom:3px}.finance-overview-insight-copy p{margin:0;color:var(--ink)}
      .finance-overview-ask{display:flex;align-items:center;gap:10px;margin:0 0 14px;padding:12px 14px;border:1px solid var(--line);border-radius:11px;background:var(--surface);box-shadow:0 3px 14px rgba(15,45,30,.035)}
      .finance-overview-ask-copy{min-width:0;flex:1}.finance-overview-ask-copy strong{display:block;color:var(--ink);font-size:13px;margin-bottom:3px}.finance-overview-ask-copy span{display:block;color:var(--mute);font-size:11px;line-height:1.4}
      .finance-overview-ask form{display:flex;gap:7px;align-items:center;flex:1.25;min-width:0}.finance-overview-ask input{width:100%;min-width:0;height:38px;padding:0 11px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink);font:inherit;font-size:12px}
      .finance-overview-ask button{height:38px;flex:0 0 auto;padding:0 13px;border:0;border-radius:8px;background:var(--accent);color:white;font:650 12px inherit;font-family:inherit;cursor:pointer}
      @media(max-width:560px){.finance-overview-ask{align-items:stretch;flex-direction:column;gap:8px}.finance-overview-ask form{width:100%;flex:1}.finance-overview-ask button{padding:0 11px}}
      .finance-recent{margin:0 0 14px;padding:14px;border:1px solid var(--line);border-radius:10px;background:var(--surface)}
      .finance-recent-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
      .finance-recent-head h3{margin:0;font:600 15px/1.3 Georgia,serif;color:var(--ink)}
      .finance-recent-head button{border:0;background:transparent;color:var(--accent);font:650 12px inherit;font-family:inherit;cursor:pointer}
      .finance-recent .scroll{overflow-x:auto}.finance-recent table{width:100%;min-width:440px}
      .finance-recent-empty{padding:12px 0;color:var(--mute);font-size:12px}
      .finance-due-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:0 0 16px}
      .finance-due-card{min-width:0;padding:14px;border:1px solid var(--line);border-radius:10px;background:var(--surface)}
      .finance-due-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px}
      .finance-due-card-head h3{margin:0;font:600 15px/1.3 Georgia,serif;color:var(--ink)}
      .finance-due-count{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:24px;padding:0 7px;border-radius:20px;background:color-mix(in srgb,var(--accent) 9%,var(--surface));color:var(--accent);font-size:11px;font-weight:700}
      .finance-due-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-top:1px solid var(--line);font-size:12px}
      .finance-due-row:first-child{border-top:0}
      .finance-due-customer{min-width:0;overflow-wrap:anywhere;color:var(--ink);font-weight:600}
      .finance-due-meta{display:block;margin-top:3px;color:var(--mute);font-size:11px;font-weight:400}
      .finance-due-amount{flex:0 0 auto;color:var(--ink);font-weight:650;font-variant-numeric:tabular-nums}
      .finance-reminder-button{flex:0 0 auto;margin-top:5px;padding:5px 8px;border:1px solid var(--line);border-radius:7px;background:var(--surface);color:var(--accent);font:600 11px inherit;font-family:inherit;cursor:pointer}
      .finance-reminder-draft{width:100%;min-height:72px;margin-top:8px;padding:8px;border:1px solid var(--line);border-radius:7px;background:var(--bg);color:var(--ink);font:11px/1.45 inherit;font-family:inherit;resize:vertical}
      .finance-reminder-copy{margin-top:5px;padding:6px 9px;border:0;border-radius:7px;background:var(--accent);color:#fff;font:600 11px inherit;font-family:inherit;cursor:pointer}
      @media(max-width:680px){.finance-due-grid{grid-template-columns:1fr}}
      .finance-register-filter{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 12px}
      .finance-register-filter label{font-size:12px;color:var(--mute);font-weight:600}
      .finance-register-filter select{min-width:210px;max-width:100%;height:38px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);font:inherit;font-size:12px}
      #transaction-tabs,#tx-show-all{display:none!important}
      .finance-view-panel .chart-card{margin-bottom:14px}.finance-view-panel #document-reader,.finance-view-panel #transaction-center,.finance-view-panel #ledger-panel{margin-top:0}
      @media(max-width:560px){#finance-workspace-tabs{margin-left:-10px;margin-right:-10px;padding:9px 10px}.finance-view-intro h2{font-size:18px}.finance-quick-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.finance-quick-actions button{justify-content:flex-start;min-height:42px;padding:9px}}

      /* Richer Finance palette with clear, accessible outlines. */
      #finance-workspace-tabs{border-bottom:2px solid color-mix(in srgb,#16a085 35%,var(--line))}
      #finance-workspace-tabs button:nth-child(1){--tab-tone:#159b78}
      #finance-workspace-tabs button:nth-child(2){--tab-tone:#0d9488}
      #finance-workspace-tabs button:nth-child(3){--tab-tone:#8b5cf6}
      #finance-workspace-tabs button:nth-child(4){--tab-tone:#0891b2}
      #finance-workspace-tabs button:nth-child(5){--tab-tone:#d97706}
      #finance-workspace-tabs button:nth-child(6){--tab-tone:#db5b83}
      #finance-workspace-tabs button:nth-child(7){--tab-tone:#64748b}
      #finance-workspace-tabs button{border-color:color-mix(in srgb,var(--tab-tone) 25%,var(--line))}
      #finance-workspace-tabs button:hover{border-color:var(--tab-tone);background:color-mix(in srgb,var(--tab-tone) 10%,var(--surface))}
      #finance-workspace-tabs button[aria-selected="true"]{border:1.5px solid var(--tab-tone);color:var(--tab-tone);background:color-mix(in srgb,var(--tab-tone) 9%,var(--surface));box-shadow:0 3px 14px color-mix(in srgb,var(--tab-tone) 13%,transparent)}
      .finance-view-panel .chart-card{border:1.5px solid color-mix(in srgb,#0891b2 40%,var(--line));border-radius:13px}
      .finance-view-panel #kpis .kpi{border:1.5px solid color-mix(in srgb,#159b78 35%,var(--line));border-radius:12px;background:color-mix(in srgb,#159b78 5%,var(--surface))}
      .finance-quick-actions button:nth-child(1){border-color:color-mix(in srgb,#159b78 48%,var(--line))}
      .finance-quick-actions button:nth-child(2){border-color:color-mix(in srgb,#8b5cf6 42%,var(--line))}
      .finance-quick-actions button:nth-child(3){border-color:color-mix(in srgb,#0891b2 42%,var(--line))}
      .finance-quick-actions button:nth-child(4){border-color:color-mix(in srgb,#d97706 42%,var(--line))}
      .finance-user-activity{margin:0 0 14px;padding:15px;border:1.5px solid color-mix(in srgb,#159b78 42%,var(--line));border-radius:13px;background:linear-gradient(135deg,color-mix(in srgb,#159b78 7%,var(--surface)),color-mix(in srgb,#8b5cf6 4%,var(--surface)))}
      .finance-user-activity-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:11px}
      .finance-user-activity h3{margin:0;font:600 16px/1.3 Georgia,serif;color:var(--ink)}
      .finance-user-activity-head p{margin:4px 0 0;color:var(--mute);font-size:11px}
      .finance-user-activity-head button{border:1px solid color-mix(in srgb,#159b78 42%,var(--line));border-radius:8px;padding:7px 10px;background:var(--surface);color:var(--accent);font:600 11px inherit;font-family:inherit;cursor:pointer}
      .finance-user-metrics{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:9px}
      .finance-user-metric{min-width:0;padding:12px;border:1.5px solid var(--metric-tone);border-radius:10px;background:color-mix(in srgb,var(--metric-tone) 8%,var(--surface))}
      .finance-user-metric:nth-child(1){--metric-tone:#159b78}.finance-user-metric:nth-child(2){--metric-tone:#8b5cf6}.finance-user-metric:nth-child(3){--metric-tone:#d97706}.finance-user-metric:nth-child(4){--metric-tone:#0891b2}.finance-user-metric:nth-child(5){--metric-tone:#db5b83}
      .finance-user-metric strong{display:block;font-size:23px;line-height:1.2;color:var(--metric-tone);font-variant-numeric:tabular-nums}
      .finance-user-metric span{display:block;margin-top:5px;color:var(--ink);font-size:11px;line-height:1.35;font-weight:650}
      .finance-user-metric small{display:block;margin-top:4px;color:var(--mute);font-size:10px;line-height:1.3}
      .finance-user-today{margin:0 0 14px;padding:15px;border:1.5px solid color-mix(in srgb,#8b5cf6 42%,var(--line));border-radius:13px;background:color-mix(in srgb,#8b5cf6 3%,var(--surface))}
      .finance-user-today .finance-recent-head{margin-bottom:10px}
      .finance-user-today .finance-recent-head h3{color:var(--ink)}
      .finance-user-today table{width:100%;min-width:480px;border-collapse:collapse}
      .finance-user-today th{color:#8b5cf6}
      .finance-user-today td,.finance-user-today th{padding:9px 8px;border-bottom:1px solid color-mix(in srgb,#8b5cf6 18%,var(--line));text-align:left;font-size:12px}
      .finance-user-today .finance-recent-empty{padding:14px 0}
      .finance-user-recent-activity{margin-top:16px;padding-top:13px;border-top:1px solid color-mix(in srgb,#db5b83 25%,var(--line))}
      .finance-user-recent-activity .finance-user-activity-head{margin-bottom:9px}
      .finance-user-recent-activity h3{margin:0;font:600 15px/1.3 Georgia,serif;color:var(--ink)}
      .finance-user-activity-list{display:grid;gap:8px}
      .finance-user-activity-row{display:grid;grid-template-columns:30px minmax(0,1fr) auto;align-items:center;gap:10px;padding:9px 10px;border:1px solid color-mix(in srgb,#db5b83 22%,var(--line));border-radius:10px;background:color-mix(in srgb,#db5b83 4%,var(--surface))}
      .finance-user-activity-marker{display:grid;place-items:center;width:28px;height:28px;border-radius:9px;font-size:16px;font-weight:800}
      .finance-user-activity-marker.is-created{color:#159b78;background:#159b781c}
      .finance-user-activity-marker.is-edit{color:#d97706;background:#d977061c}
      .finance-user-activity-marker.is-upload{color:#8b5cf6;background:#8b5cf61c}
      .finance-user-activity-detail{min-width:0;display:grid;gap:3px}
      .finance-user-activity-detail strong{font-size:11px;color:var(--ink)}
      .finance-user-activity-detail span{font-size:10px;color:var(--mute);overflow-wrap:anywhere}
      .finance-user-activity-row time{font-size:10px;color:var(--mute);text-align:right;white-space:nowrap}
      .finance-user-scope-note{margin:10px 0 0;color:var(--mute);font-size:10px;line-height:1.4}
      body[data-demo-role=user] #finance-workspace-container #kpis,
      body[data-demo-role=user] #finance-workspace-container .finance-recent,
      body[data-demo-role=user] #finance-workspace-container .finance-due-grid,
      body[data-demo-role=user] #finance-workspace-container .finance-overview-ask,
      body[data-demo-role=user] #finance-workspace-container .finance-quick-actions button:nth-child(n+3){display:none!important}
      body:not([data-demo-role=user]) #finance-workspace-container .finance-user-activity,
      body:not([data-demo-role=user]) #finance-workspace-container .finance-user-today{display:none!important}
      @media(max-width:900px){.finance-user-metrics{grid-template-columns:repeat(3,minmax(0,1fr))}}
      @media(max-width:560px){.finance-user-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.finance-user-activity-head{align-items:flex-start;flex-direction:column}.finance-user-metric{padding:10px}.finance-user-metric strong{font-size:21px}}

      @media(prefers-reduced-motion:reduce){.finance-view-panel{animation:none!important}#finance-workspace-tabs button,.finance-quick-actions button{transition:none!important}}
    `;
    document.head.append(style);
    const tabs=[['overview','Overview'],['invoices','Invoicing'],['documents','Documents'],['banking','Banking & ledger'],['working-capital','Working capital'],['intelligence','Intelligence'],['activity','Activity']];
    const nav=document.createElement('nav');nav.id='finance-workspace-tabs';nav.setAttribute('aria-label','Finance workspace sections');nav.setAttribute('role','tablist');
    const panels=document.createElement('div');panels.id='finance-workspace-panels';const root=document.createElement('section');root.id='finance-workspace-container';root.className='finance-workspace-container';const panelMap={};
    tabs.forEach(([key,label],index)=>{
      const button=document.createElement('button');button.type='button';button.id='finance-tab-'+key;button.dataset.financeTab=key;
      button.setAttribute('role','tab');button.setAttribute('aria-controls','finance-panel-'+key);button.setAttribute('aria-selected',String(index===0));button.tabIndex=index===0?0:-1;button.textContent=label;button.addEventListener('click',()=>selectTab(key,{keepScroll:true}));nav.append(button);
      const panel=document.createElement('section');panel.className='finance-view-panel';panel.id='finance-panel-'+key;panel.dataset.financePanel=key;panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',button.id);panel.hidden=index!==0;panels.append(panel);panelMap[key]=panel;
    });
    root.append(nav,panels);header.insertAdjacentElement('afterend',root);
    // Keep top-level Clients and Reports workspaces above the Finance graph/dashboard.
    const clientDirectory=byId('client-directory'),reportsPanel=byId('reports-panel');
    if(clientDirectory)root.before(clientDirectory);
    if(reportsPanel)root.before(reportsPanel);
    function intro(title,description){const el=document.createElement('div');el.className='finance-view-intro';const copy=document.createElement('div');const h=document.createElement('h2');h.textContent=title;copy.append(h);if(description){const p=document.createElement('p');p.textContent=description;copy.append(p)}el.append(copy);return el;}
    const overview=panelMap.overview;overview.append(intro('Financial health at a glance',''));
    overview.append(kpis);
    const quick=document.createElement('div');quick.className='finance-quick-actions';quick.setAttribute('aria-label','Quick actions');
    [['＋','New invoice','invoices'],['↥','Review documents','documents'],['⇄','Add transaction','banking'],['▤','Match bank','banking','ledger-bank-form']].forEach(([symbol,label,target,focusId])=>{
      const button=document.createElement('button');button.type='button';const icon=document.createElement('span');icon.textContent=symbol;const text=document.createElement('span');text.style.color='inherit';text.textContent=label;button.append(icon,text);button.addEventListener('click',()=>{selectTab(target);if(focusId)window.setTimeout(()=>byId(focusId)?.scrollIntoView({behavior:'smooth',block:'start'}),100);});quick.append(button);
    });
    if(monitor){const monitorTitle=monitor.querySelector('h2');if(monitorTitle)monitorTitle.textContent='Business health';}
    if(monitor){
      const status=byId('autonomy-status'),signals=byId('autonomy-insights');
      const syncHealthState=()=>{
        const snapshot=typeof window.__aurexSnapshot==='function'?window.__aurexSnapshot():null;
        const lowest=Number(snapshot?.lowestForecastCash),buffer=Number(snapshot?.minimumCashBuffer);
        const hasLiquidity=Number.isFinite(lowest)&&Number.isFinite(buffer);
        const liquidityAtRisk=hasLiquidity&&lowest<buffer;
        const source=((status?.textContent||'')+' '+(signals?.textContent||'')).toLowerCase();
        const state=hasLiquidity?(liquidityAtRisk?'attention':'healthy'):/\b(error|failed|critical)\b/.test(source)?'critical':/\b(warning|issue|mismatch|not configured|overdue|missing|needs attention|unavailable|offline)\b/.test(source)?'attention':/\b(healthy|connected|active|running|operational)\b/.test(source)?'healthy':'checking';
        if(hasLiquidity&&status){
          const money=value=>{try{return new Intl.NumberFormat('en-IN',{style:'currency',currency:snapshot.currency||'INR',maximumFractionDigits:0}).format(value)}catch(error){return String(value)}};
          const message=liquidityAtRisk?'Needs attention · forecast cash falls to '+money(lowest)+', below the '+money(buffer)+' buffer.':'Healthy · lowest forecast cash is '+money(lowest)+', above the '+money(buffer)+' buffer.';
          if(status.textContent!==message)status.textContent=message;
        }
        monitor.dataset.healthState=state;
        monitor.dataset.healthLabel=state==='critical'?'CRITICAL':state==='attention'?'NEEDS ATTENTION':state==='healthy'?'HEALTHY':'CHECKING';
        monitor.style.setProperty('--health-color',state==='critical'?'#c65b55':state==='attention'?'#c18a36':state==='healthy'?'#438b68':'#8b9690');
      };
      syncHealthState();
      window.addEventListener('aurex:forecast-updated',syncHealthState);
      if(typeof MutationObserver!=='undefined'){
        if(status)new MutationObserver(syncHealthState).observe(status,{childList:true,subtree:true,characterData:true});
        if(signals)new MutationObserver(syncHealthState).observe(signals,{childList:true,subtree:true,characterData:true});
      }
    }
    const insightStrip=document.createElement('section');insightStrip.className='finance-overview-insight';insightStrip.setAttribute('aria-live','polite');
    const insightMark=document.createElement('span');insightMark.className='finance-overview-insight-mark';insightMark.setAttribute('aria-hidden','true');insightMark.textContent='✧';
    const insightCopy=document.createElement('div');insightCopy.className='finance-overview-insight-copy';
    const insightLabel=document.createElement('strong');insightLabel.textContent='Liquidity outlook';
    const insightText=document.createElement('p');insightText.textContent='BUSINEST is reviewing your cash position and working-capital signals.';
    insightCopy.append(insightLabel,insightText);insightStrip.append(insightMark,insightCopy);overview.append(insightStrip);
    function syncOverviewInsight(){
      const source=byId('ins')?.querySelector('.ins');
      if(!source)return;
      const heading=source.querySelector('b,strong');const detail=source.querySelector('p');
      const message=[heading?.textContent,detail?.textContent].filter(Boolean).join(' — ').trim();
      if(message)insightText.textContent=message;
    }
    syncOverviewInsight();
    const insightSource=byId('ins');
    if(insightSource&&typeof MutationObserver!=='undefined')new MutationObserver(syncOverviewInsight).observe(insightSource,{childList:true,subtree:true,characterData:true});
    const compactAsk=document.createElement('section');compactAsk.className='finance-overview-ask';
    const askCopy=document.createElement('div');askCopy.className='finance-overview-ask-copy';
    const askHeading=document.createElement('strong');askHeading.textContent='Ask BUSINEST';
    const askSub=document.createElement('span');askSub.textContent='Get an explanation or explore what needs attention.';
    askCopy.append(askHeading,askSub);
    const compactForm=document.createElement('form');compactForm.setAttribute('aria-label','Ask BUSINEST from overview');
    const compactInput=document.createElement('input');compactInput.type='text';compactInput.required=true;compactInput.maxLength=1500;compactInput.placeholder='Ask about cash, risk or performance…';compactInput.setAttribute('aria-label','Your question for BUSINEST');
    const compactButton=document.createElement('button');compactButton.type='submit';compactButton.textContent='Ask';
    compactForm.append(compactInput,compactButton);compactAsk.append(askCopy,compactForm);overview.append(compactAsk);
    compactForm.addEventListener('submit',event=>{
      event.preventDefault();
      const actualInput=byId('ai-question'),actualForm=byId('ai-form');
      if(!actualInput||!actualForm)return;
      actualInput.value=compactInput.value.trim();
      if(!actualInput.value)return;
      actualForm.requestSubmit();
      compactInput.value='';
    });
    overview.append(chartCard);
    const ledgerForecast=document.createElement('section');ledgerForecast.className='finance-ledger-forecast';
    const ledgerForecastHead=document.createElement('div');ledgerForecastHead.className='finance-ledger-forecast-head';
    const ledgerForecastCopy=document.createElement('div'),ledgerForecastTitle=document.createElement('h3'),ledgerForecastNote=document.createElement('p');
    ledgerForecastTitle.textContent='Ledger-based cash outlook';
    ledgerForecastNote.textContent='Deterministic projection from posted invoices, settlements, tax liabilities and saved recurring assumptions.';
    ledgerForecastCopy.append(ledgerForecastTitle,ledgerForecastNote);
    const ledgerForecastRefresh=document.createElement('button');ledgerForecastRefresh.type='button';ledgerForecastRefresh.textContent='Refresh';
    ledgerForecastHead.append(ledgerForecastCopy,ledgerForecastRefresh);
    const ledgerForecastGrid=document.createElement('div');ledgerForecastGrid.className='finance-ledger-forecast-grid';
    const ledgerPipelineNote=document.createElement('p');ledgerPipelineNote.className='finance-ledger-forecast-status';ledgerPipelineNote.textContent='Sales pipeline is kept separate from posted cash until an opportunity becomes an invoice.';
    const ledgerForecastStatus=document.createElement('p');ledgerForecastStatus.className='finance-ledger-forecast-status';ledgerForecastStatus.setAttribute('role','status');ledgerForecastStatus.setAttribute('aria-live','polite');ledgerForecastStatus.textContent='Loading ledger-based cash outlook…';
    ledgerForecast.append(ledgerForecastHead,ledgerForecastGrid,ledgerPipelineNote,ledgerForecastStatus);overview.append(ledgerForecast);
    const moneyMinor=(value,currency)=>{try{const digits=new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;return new Intl.NumberFormat('en-IN',{style:'currency',currency,maximumFractionDigits:0}).format(Number(value||0)/(10**digits))}catch(error){return String(value||0)}};
    async function refreshLedgerCashForecast(){
      ledgerForecastRefresh.disabled=true;ledgerForecastStatus.textContent='Calculating from posted ledger records…';ledgerForecastGrid.replaceChildren();
      try{
        const response=await fetch('/api/finance/cash-forecast?days=60',{headers:{Accept:'application/json'}});
        const data=await response.json();if(!response.ok)throw new Error(data.error||'Cash outlook is unavailable.');
        const values=[['Cash today',data.openingCashMinor],['Lowest projected cash',data.lowestCashMinor],['Expected inflows',data.expectedInflowsMinor],['Expected outflows',data.expectedOutflowsMinor]];
        values.forEach(([label,value])=>{const metric=document.createElement('div');metric.className='finance-ledger-forecast-metric';const caption=document.createElement('span');caption.textContent=label;const amount=document.createElement('b');amount.textContent=moneyMinor(value,data.currency||'INR');metric.append(caption,amount);ledgerForecastGrid.append(metric)});
         const pipeline=data.salesPipeline||{};ledgerPipelineNote.textContent=pipeline.opportunityCount?'Uncommitted Sales pipeline: '+moneyMinor(pipeline.grossAmountMinor,data.currency||'INR')+' gross · '+moneyMinor(pipeline.weightedAmountMinor,data.currency||'INR')+' probability-weighted. '+moneyMinor(pipeline.weightedCloseWithinHorizonMinor,data.currency||'INR')+' weighted close value falls within this forecast window. Not included in projected cash until invoiced.':'No open Sales opportunities are currently contributing pipeline context. Pipeline never counts as posted cash.';
        ledgerForecastStatus.dataset.state=data.bufferStatus==='needs_attention'?'attention':data.bufferStatus==='healthy'?'healthy':'';
        const dateText=data.lowestDate?' · Lowest point '+data.lowestDate:'';
        ledgerForecastStatus.textContent=(data.bufferStatus==='needs_attention'?'Needs attention: projected cash falls below the configured minimum buffer.':data.bufferStatus==='healthy'?'Healthy: projected cash remains above the configured minimum buffer.':'Limited data: add and reconcile opening cash balances to establish a reliable forecast.')+dateText+' · '+data.days+' days · '+data.openItemCount+' open ledger items · '+data.recurringFlowCount+' recurring assumptions.';
      }catch(error){ledgerForecastStatus.dataset.state='';ledgerForecastStatus.textContent='Ledger-based cash outlook unavailable: '+error.message}
      finally{ledgerForecastRefresh.disabled=false}
    }
    ledgerForecastRefresh.addEventListener('click',refreshLedgerCashForecast);
    refreshLedgerCashForecast();
    if(monitor)overview.append(monitor);
    overview.append(quick);
    const recent=document.createElement('section');recent.className='finance-recent';
    const recentHead=document.createElement('div');recentHead.className='finance-recent-head';
    const recentTitle=document.createElement('h3');recentTitle.textContent='Recent transactions';
    const recentAll=document.createElement('button');recentAll.type='button';recentAll.textContent='View all transactions';
    recentHead.append(recentTitle,recentAll);
    const recentBody=document.createElement('div');recentBody.className='finance-recent-body';recentBody.setAttribute('aria-live','polite');
    recent.append(recentHead,recentBody);overview.append(recent);
    const dueGrid=document.createElement('div');dueGrid.className='finance-due-grid';
    function createDueCard(title){
      const card=document.createElement('section');card.className='finance-due-card';
      const head=document.createElement('div');head.className='finance-due-card-head';
      const heading=document.createElement('h3');heading.textContent=title;
      const count=document.createElement('span');count.className='finance-due-count';count.textContent='0';
      head.append(heading,count);const body=document.createElement('div');body.className='finance-due-body';card.append(head,body);dueGrid.append(card);
      return {card,count,body};
    }
    const dueWeekCard=createDueCard('Due this week');
    const overdueCard=createDueCard('Overdue customers');

    overview.append(dueGrid);
    // Finance User operational activity: based only on saved workspace records.
    const userToday=document.createElement('section');userToday.className='finance-user-today finance-recent';
    const todayHead=document.createElement('div');todayHead.className='finance-recent-head';
    const todayTitle=document.createElement('h3');todayTitle.textContent='Invoices Generated Today';
    const todayOpen=document.createElement('button');todayOpen.type='button';todayOpen.textContent='Open invoicing';
    todayOpen.addEventListener('click',()=>selectTab('invoices',{keepScroll:true}));
    todayHead.append(todayTitle,todayOpen);
    const todayBody=document.createElement('div');todayBody.className='finance-user-today-body';todayBody.setAttribute('aria-live','polite');
    userToday.append(todayHead,todayBody);
    const monthly=document.createElement('section');monthly.className='finance-user-activity';
    const monthlyHead=document.createElement('div');monthlyHead.className='finance-user-activity-head';
    const monthlyCopy=document.createElement('div');const monthlyTitle=document.createElement('h3');monthlyTitle.textContent='Monthly Work Summary';
    const monthlySub=document.createElement('p');monthlySub.textContent='Activity recorded during the current calendar month';
    monthlyCopy.append(monthlyTitle,monthlySub);monthlyHead.append(monthlyCopy);
    const metricGrid=document.createElement('div');metricGrid.className='finance-user-metrics';
    const metricSpecs=[['sales','Invoices created','Sales invoices recorded'],['purchase','Supplier bills','Bills recorded'],['edited','Invoices edited','Editing history not yet tracked'],['payments','Payments recorded','Customer receipts and supplier payments'],['documents','Documents uploaded','Supporting files attached to records']];
    const metricNodes={};
    metricSpecs.forEach(([key,label,note])=>{const card=document.createElement('div');card.className='finance-user-metric';const value=document.createElement('strong');value.textContent=key==='edited'?'—':'0';const title=document.createElement('span');title.textContent=label;const detail=document.createElement('small');detail.textContent=note;card.append(value,title,detail);metricGrid.append(card);metricNodes[key]=value});
    const activitySection=document.createElement('section');activitySection.className='finance-user-recent-activity';
    const activityHead=document.createElement('div');activityHead.className='finance-user-activity-head';
    const activityHeading=document.createElement('div');const activityTitle=document.createElement('h3');activityTitle.textContent='Recent Activity';
    const activitySub=document.createElement('p');activitySub.textContent='Who created, edited or uploaded invoices, and when';
    activityHeading.append(activityTitle,activitySub);activityHead.append(activityHeading);
    const activityList=document.createElement('div');activityList.className='finance-user-activity-list';activityList.setAttribute('aria-live','polite');
    activitySection.append(activityHead,activityList);
    const scopeNote=document.createElement('p');scopeNote.className='finance-user-scope-note';scopeNote.textContent='Activity is attributed to the signed-in demo email. This prototype login does not verify employee identity.';
    monthly.append(monthlyHead,metricGrid,activitySection,scopeNote);
    overview.append(userToday,monthly);
    function localDayKey(value){const d=value instanceof Date?value:new Date(value);if(!Number.isFinite(d.getTime()))return '';return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
    function syncUserActivity(){
      let saved={},records=[];try{saved=JSON.parse(localStorage.getItem('aurex-demo-state-v1')||'{}');records=Array.isArray(saved.transactions)?saved.transactions:[]}catch(error){saved={};records=[]}
      const now=new Date(),today=localDayKey(now),month=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
      const recorded=records.filter(item=>item&&item.recordedAt&&Number.isFinite(new Date(item.recordedAt).getTime()));
      const monthRows=recorded.filter(item=>localDayKey(item.recordedAt).slice(0,7)===month);
      const todayInvoices=recorded.filter(item=>item.type==='sales'&&localDayKey(item.recordedAt)===today).sort((a,b)=>new Date(b.recordedAt)-new Date(a.recordedAt));
      metricNodes.sales.textContent=String(monthRows.filter(item=>item.type==='sales').length);
      metricNodes.purchase.textContent=String(monthRows.filter(item=>item.type==='purchase').length);
      metricNodes.payments.textContent=String(monthRows.filter(item=>item.type==='received'||item.type==='paid').length);
      const uploaded=new Set(monthRows.filter(item=>item.attachmentId||item.attachmentName).map(item=>item.attachmentId||item.id||item.attachmentName));
      metricNodes.documents.textContent=String(uploaded.size);
      activityList.replaceChildren();
      const activityRows=Array.isArray(saved.invoiceActivity)?saved.invoiceActivity.slice().sort((a,b)=>new Date(b.at)-new Date(a.at)).slice(0,12):[];
      const monthActivity=Array.isArray(saved.invoiceActivity)?saved.invoiceActivity.filter(event=>event&&event.at&&localDayKey(event.at).slice(0,7)===month):[];
      metricNodes.edited.textContent=String(monthActivity.filter(event=>event.action==='edited').length);
      if(!activityRows.length){const empty=document.createElement('div');empty.className='finance-recent-empty';empty.textContent='No invoice activity recorded yet.';activityList.append(empty)}
      activityRows.forEach(event=>{
        const row=document.createElement('div');row.className='finance-user-activity-row';
        const marker=document.createElement('span');marker.className='finance-user-activity-marker '+(event.action==='uploaded'?'is-upload':event.action==='edited'?'is-edit':'is-created');marker.textContent=event.action==='uploaded'?'↑':event.action==='edited'?'✎':'＋';marker.setAttribute('aria-hidden','true');
        const detail=document.createElement('div');detail.className='finance-user-activity-detail';
        const title=document.createElement('strong');title.textContent=(event.action==='uploaded'?'Uploaded ':event.action==='edited'?'Edited ':'Created ')+(event.recordType==='purchase'?'supplier bill':'sales invoice');
        const meta=document.createElement('span');meta.textContent=(event.actor||'Unknown user')+' · '+(event.party||'Customer not specified')+(event.reference?' · '+event.reference:'')+(event.fileName?' · '+event.fileName:'');
        detail.append(title,meta);
        const when=document.createElement('time');const date=new Date(event.at);when.dateTime=Number.isFinite(date.getTime())?date.toISOString():'';when.textContent=Number.isFinite(date.getTime())?date.toLocaleString(): 'Time unavailable';
        row.append(marker,detail,when);activityList.append(row);
      });
      todayBody.replaceChildren();
      if(!todayInvoices.length){const empty=document.createElement('div');empty.className='finance-recent-empty';empty.textContent='No sales invoices were recorded today.';todayBody.append(empty);return}
      const wrap=document.createElement('div');wrap.className='scroll';const table=document.createElement('table');
      const head=document.createElement('thead'),headRow=document.createElement('tr');
      ['Customer','Invoice reference','Recorded at','Amount','Status'].forEach(label=>{const th=document.createElement('th');th.textContent=label;headRow.append(th)});head.append(headRow);table.append(head);
      const body=document.createElement('tbody');
      todayInvoices.forEach(item=>{
        const row=document.createElement('tr');
        const recordedAt=new Date(item.recordedAt);
        const values=[item.party||'—',item.reference||'—',recordedAt.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}),window.aurexFormatMoney?window.aurexFormatMoney(item.amount,window.aurexFxState?.base||'INR',false):String(item.amount??'—'),String(item.status||'recorded').replaceAll('-',' ')];
        values.forEach(value=>{const td=document.createElement('td');td.textContent=String(value);row.append(td)});
        body.append(row);
      });
      table.append(body);wrap.append(table);todayBody.append(wrap);
    }
    syncUserActivity();

    function formatDueAmount(amount,currency){
      try{return new Intl.NumberFormat('en-IN',{style:'currency',currency:currency||'INR',maximumFractionDigits:0}).format(Number(amount||0));}
      catch(error){return String(amount||0)+' '+(currency||'INR')}
    }
    function syncDueSections(){
      const snapshot=typeof window.__aurexSnapshot==='function'?window.__aurexSnapshot():null;
      const receivables=Array.isArray(snapshot?.receivables)?snapshot.receivables:[];
      const due=receivables.filter(item=>Number.isFinite(Number(item.dueInDays))&&Number(item.dueInDays)>=0&&Number(item.dueInDays)<=7);
      const overdue=receivables.filter(item=>Number.isFinite(Number(item.dueInDays))&&Number(item.dueInDays)<0);
      dueWeekCard.count.textContent=String(due.length);overdueCard.count.textContent=String(overdue.length);
      function renderRows(target,items,isOverdue){
        target.body.replaceChildren();
        if(!items.length){const empty=document.createElement('div');empty.className='finance-recent-empty';empty.textContent=isOverdue?'No overdue customers.':'No customer payments due in the next 7 days.';target.body.append(empty);return;}
        items.sort((a,b)=>Number(a.dueInDays)-Number(b.dueInDays)).forEach(item=>{
          const row=document.createElement('div');row.className='finance-due-row';
          const info=document.createElement('div');info.style.minWidth='0';
          const customer=document.createElement('div');customer.className='finance-due-customer';customer.textContent=String(item.customer||'Unnamed customer');
          const meta=document.createElement('span');meta.className='finance-due-meta';
          const days=Math.abs(Number(item.dueInDays));meta.textContent=isOverdue?(days===1?'1 day overdue':days+' days overdue'):(days===0?'Due today':days===1?'Due tomorrow':'Due in '+days+' days');
          info.append(customer,meta);
          if(isOverdue){
            const prepare=document.createElement('button');prepare.type='button';prepare.className='finance-reminder-button';prepare.textContent='Prepare reminder';
            prepare.addEventListener('click',()=>{
              const existing=info.querySelector('.finance-reminder-draft');
              if(existing){existing.remove();info.querySelector('.finance-reminder-copy')?.remove();prepare.textContent='Prepare reminder';return;}
              const draft=document.createElement('textarea');draft.className='finance-reminder-draft';draft.readOnly=true;
              draft.value='Hello '+String(item.customer||'')+', this is a friendly reminder that '+formatDueAmount(item.amount,snapshot?.currency)+' remains outstanding and was due '+days+' day'+(days===1?'':'s')+' ago. Please let us know when we can expect the payment. Thank you.';
              const copy=document.createElement('button');copy.type='button';copy.className='finance-reminder-copy';copy.textContent='Copy message';
              copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(draft.value);copy.textContent='Copied';}catch(error){draft.focus();draft.select();copy.textContent='Select and copy message';}});
              info.append(draft,copy);prepare.textContent='Hide reminder';
            });
            info.append(prepare);
          }
          const amount=document.createElement('div');amount.className='finance-due-amount';amount.textContent=formatDueAmount(item.amount,snapshot?.currency);
          row.append(info,amount);target.body.append(row);
        });
      }
      renderRows(dueWeekCard,due,false);renderRows(overdueCard,overdue,true);
    }
    syncDueSections();
    function syncRecentTransactions(){
      const source=byId('transaction-tab-content');
      const table=source?.querySelector('table');
      if(!table){recentBody.innerHTML='<div class="finance-recent-empty">Your latest recorded transactions will appear here.</div>';syncDueSections();return;}
      const sourceRows=Array.from(table.querySelectorAll('tbody tr'));
      const records=[];
      for(let i=0;i<sourceRows.length;i++){
        const row=sourceRows[i];
        if(row.querySelector('td[colspan]'))continue;
        records.push(row.cloneNode(true));
        if(records.length===5)break;
      }
      if(!records.length){recentBody.innerHTML='<div class="finance-recent-empty">No transactions have been recorded yet.</div>';syncDueSections();return;}
      const copy=table.cloneNode(false);copy.removeAttribute('id');
      const head=table.querySelector('thead');if(head)copy.append(head.cloneNode(true));
      const body=document.createElement('tbody');records.forEach(row=>body.append(row));copy.append(body);
      const wrap=document.createElement('div');wrap.className='scroll';wrap.append(copy);recentBody.replaceChildren(wrap);
      syncDueSections();
    }
    recentAll.addEventListener('click',()=>{
      const all=byId('tx-show-all');
      if(all)all.click();
      const filter=byId('finance-transaction-type-filter');
      if(filter)filter.value='all';
      selectTab('banking',{keepScroll:true});
      window.setTimeout(()=>{
        const history=byId('transaction-tab-content');
        if(history)history.scrollIntoView({behavior:'smooth',block:'start'});
      },100);
    });
    syncRecentTransactions();
    const txSource=byId('transaction-tab-content');
    window.addEventListener('aurex:invoice-activity-updated',syncUserActivity);if(txSource&&typeof MutationObserver!=='undefined')new MutationObserver(()=>{syncRecentTransactions();syncUserActivity()}).observe(txSource,{childList:true,subtree:true});
    if(chartGrid&&chartGrid!==chartCard&&chartGrid.children.length===0)chartGrid.remove();
    const entryForm=byId('transaction-form'),txStatus=byId('tx-status'),txType=byId('tx-type');
    const txTypeLabel=txType?.closest('label');
    const originalTxOptions=txType?Array.from(txType.options).map(option=>option.cloneNode(true)):[];
    const entryCard=document.createElement('section');entryCard.className='card finance-entry-card';
    const entryHeading=document.createElement('h2');entryHeading.textContent='Create an invoice or supplier bill';
    const entryDescription=document.createElement('p');entryDescription.className='sub';
    entryCard.append(entryHeading,entryDescription);
    if(entryForm)entryCard.append(entryForm);
    if(txStatus)entryCard.append(txStatus);
    const historyCard=document.createElement('section');historyCard.className='card finance-history-card';
    historyCard.append(intro('Complete transaction history','Review every recorded payment, receipt, tax entry, funding movement, asset transaction and adjustment.'));
    const registerFilter=document.createElement('div');registerFilter.className='finance-register-filter';
    const filterLabel=document.createElement('label');filterLabel.textContent='Transaction type';filterLabel.htmlFor='finance-transaction-type-filter';
    const filterSelect=document.createElement('select');filterSelect.id='finance-transaction-type-filter';
    [['all','All transaction types'],['received','Money received'],['paid','Money paid'],['tax','Taxes & compliance'],['capital','Loans & capital'],['assets','Assets & investments'],['transfers','Transfers & adjustments']].forEach(([value,label])=>{const option=document.createElement('option');option.value=value;option.textContent=label;filterSelect.append(option)});
    registerFilter.append(filterLabel,filterSelect);
    const txShowAll=byId('tx-show-all'),txCategoryTabs=byId('transaction-tabs'),txContent=byId('transaction-tab-content');
    historyCard.append(registerFilter);
    if(txShowAll)historyCard.append(txShowAll);
    if(txCategoryTabs)historyCard.append(txCategoryTabs);
    if(txContent)historyCard.append(txContent);
    transactions.remove();
    panelMap.invoices.append(intro('Invoicing','Create customer sales invoices and record supplier bills. Payments and other financial movements are recorded in Banking & ledger.'));
    
    function setEntryMode(key){
      if(!entryForm||!txType)return;
      const invoiceMode=key==='invoices';
      const invoiceValues=new Set(['sales','purchase']);
      const allowed=originalTxOptions.filter(option=>invoiceMode?invoiceValues.has(option.value):!invoiceValues.has(option.value));
      txType.replaceChildren(...allowed.map(option=>option.cloneNode(true)));
      txType.value=invoiceMode?'sales':'received';
      if(txTypeLabel&&txTypeLabel.firstChild)txTypeLabel.firstChild.textContent=invoiceMode?'Invoice / bill type':'Transaction type';
      entryHeading.textContent=invoiceMode?'Create an invoice or supplier bill':'Record a financial transaction';
      entryDescription.textContent=invoiceMode
        ?'Add a customer sales invoice or supplier bill. Payment receipts and other cash movements are recorded in Banking & ledger.'
        :'Record a verified payment, receipt, tax entry, funding movement, asset transaction, transfer or adjustment. Invoices and supplier bills are managed separately in this workspace.';
      const submit=entryForm.querySelector('button[type="submit"]');
      if(submit)submit.textContent=invoiceMode?'Save invoice / bill':'Record transaction';
      if(invoiceMode)panelMap.invoices.append(entryCard);
      else panelMap.banking.insertBefore(entryCard,historyCard);
      txType.dispatchEvent(new Event('change',{bubbles:true}));
    }
    filterSelect.addEventListener('change',()=>{
      const target=filterSelect.value==='all'?txShowAll:historyCard.querySelector('[data-tx-tab="'+filterSelect.value+'"]');
      if(target)target.click();
    });
    panelMap.documents.append(intro('Document intelligence','Upload and read source documents, then verify extracted details before using them.'),documents);
    const payrollCard=document.createElement('section');payrollCard.className='card finance-payroll-card';
    payrollCard.innerHTML='<div class="company-head"><div><h3>Payroll accounting</h3><p class="sub">Post a verified payroll run, then record statutory remittances against the same payroll period.</p></div></div><form id="finance-payroll-run-form" class="finance-payroll-form"><h4>Post payroll run</h4><div class="settings-grid"><label>Payroll reference<input name="reference" maxlength="100" required placeholder="PAY-2026-12"></label><label>Payroll payment date<input name="date" type="date" required></label><label>Statutory due date<input name="dueDate" type="date" required></label><label>Gross payroll<input name="gross" type="number" min="0.01" step="0.01" required></label><label>Employee deductions<input name="employeeDeductions" type="number" min="0" step="0.01" value="0"></label><label>Employer contributions<input name="employerContributions" type="number" min="0" step="0.01" value="0"></label><label>Salary bank account<select name="cashAccountCode"><option value="1010">Current bank account</option><option value="1000">Cash and bank control</option><option value="1020">Cash in hand</option></select></label></div><p class="sub" data-payroll-run-preview>Enter payroll amounts to calculate net salary paid and statutory liabilities.</p><button class="btn" type="submit">Post verified payroll run</button><p class="sub" role="status" data-payroll-run-status></p></form><div class="finance-payroll-divider"></div><form id="finance-payroll-remit-form" class="finance-payroll-form"><h4>Pay statutory deductions & contributions</h4><div class="settings-grid"><label>Payroll reference<input name="reference" maxlength="100" required placeholder="Same payroll reference"></label><label>Remittance date<input name="date" type="date" required></label><label>Employee deductions paid<input name="employeePayment" type="number" min="0" step="0.01" value="0"></label><label>Employer contributions paid<input name="employerPayment" type="number" min="0" step="0.01" value="0"></label><label>Payment bank account<select name="cashAccountCode"><option value="1010">Current bank account</option><option value="1000">Cash and bank control</option><option value="1020">Cash in hand</option></select></label></div><p class="sub">Remittances are capped at unpaid balances for the selected payroll reference.</p><button class="btn ghost" type="submit">Record statutory remittance</button><p class="sub" role="status" data-payroll-remit-status></p></form>';
    const payrollStyle=document.createElement('style');payrollStyle.textContent='.finance-payroll-card{margin:0 0 14px;padding:15px}.finance-payroll-card h3{margin:0;font:600 16px Georgia,serif}.finance-payroll-form{margin-top:12px}.finance-payroll-form h4{margin:0 0 9px;color:var(--ink);font-size:13px}.finance-payroll-form .settings-grid{margin-bottom:10px}.finance-payroll-form label{display:grid;gap:5px;color:var(--mute);font-size:11px}.finance-payroll-form input,.finance-payroll-form select{min-width:0;width:100%;height:38px;padding:0 9px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink);font:inherit}.finance-payroll-form button{margin-top:4px}.finance-payroll-divider{height:1px;margin:16px 0;background:var(--line)}';
    document.head.append(payrollStyle);
    const runForm=payrollCard.querySelector('#finance-payroll-run-form'),remitForm=payrollCard.querySelector('#finance-payroll-remit-form');
    const runStatus=payrollCard.querySelector('[data-payroll-run-status]'),remitStatus=payrollCard.querySelector('[data-payroll-remit-status]'),runPreview=payrollCard.querySelector('[data-payroll-run-preview]');
    const today=new Date().toISOString().slice(0,10);runForm.elements.date.value=today;remitForm.elements.date.value=today;
    function payrollMoney(value){try{return new Intl.NumberFormat('en-IN',{style:'currency',currency:window.aurexFxState?.base||'INR',maximumFractionDigits:2}).format(Number(value||0))}catch(error){return String(value)}}
    function updatePayrollPreview(){const gross=Number(runForm.elements.gross.value||0),deductions=Number(runForm.elements.employeeDeductions.value||0),employer=Number(runForm.elements.employerContributions.value||0);runPreview.textContent=gross>0&&deductions>=0&&deductions<gross&&employer>=0?'Net salary cash payment: '+payrollMoney(gross-deductions)+' · Employee deductions payable: '+payrollMoney(deductions)+' · Employer contributions payable: '+payrollMoney(employer)+' · Total employer cost: '+payrollMoney(gross+employer):'Enter valid payroll amounts. Employee deductions must be below gross payroll.'}
    ['gross','employeeDeductions','employerContributions'].forEach(key=>runForm.elements[key].addEventListener('input',updatePayrollPreview));
    runForm.addEventListener('submit',async event=>{event.preventDefault();const gross=Number(runForm.elements.gross.value),deductions=Number(runForm.elements.employeeDeductions.value||0),employer=Number(runForm.elements.employerContributions.value||0),date=runForm.elements.date.value,dueDate=runForm.elements.dueDate.value,reference=runForm.elements.reference.value.trim();if(!reference||!date||!dueDate||!Number.isFinite(gross)||gross<=0||!Number.isFinite(deductions)||deductions<0||deductions>=gross||!Number.isFinite(employer)||employer<0){runStatus.textContent='Check the payroll reference, dates and amounts. No journal was posted.';return}if(dueDate<date){runStatus.textContent='Statutory due date cannot be before the payroll payment date.';return}if(!window.confirm('Post this verified payroll run?\n\nReference: '+reference+'\nGross payroll: '+payrollMoney(gross)+'\nNet salary paid: '+payrollMoney(gross-deductions)+'\nEmployee deductions payable: '+payrollMoney(deductions)+'\nEmployer contributions payable: '+payrollMoney(employer)+'\nTotal employer cost: '+payrollMoney(gross+employer)+'\n\nThis records the net salary cash payment and leaves statutory amounts as liabilities.'))return;const button=runForm.querySelector('button[type=submit]');button.disabled=true;runStatus.textContent='Posting payroll journal…';try{const id='payroll-'+(window.crypto?.randomUUID?window.crypto.randomUUID():Date.now()+'-'+Math.random());const response=await fetch('/api/ledger/post-transaction',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({transaction:{id,type:'payroll',party:'Payroll',amount:gross,employeeDeductions:deductions,employerContributions:employer,date,dueDate,expectedDate:dueDate,reference,cashAccountCode:runForm.elements.cashAccountCode.value,status:'completed',currency:window.aurexFxState?.base||'INR'}})});const data=await response.json();if(!response.ok)throw new Error(data.error||'Payroll could not be posted.');runStatus.textContent='Payroll run posted. Net salary cash outflow recorded; statutory balances remain payable. Journal '+data.journalId+'.';runForm.reset();runForm.elements.date.value=today;updatePayrollPreview();await window.aurexRefreshServerLedgerSummary?.();await refreshLedgerCashForecast();}catch(error){runStatus.textContent=error.message}finally{button.disabled=false}});
    remitForm.addEventListener('submit',async event=>{event.preventDefault();const reference=remitForm.elements.reference.value.trim(),date=remitForm.elements.date.value,employee=Number(remitForm.elements.employeePayment.value||0),employer=Number(remitForm.elements.employerPayment.value||0),amount=employee+employer;if(!reference||!date||!Number.isFinite(employee)||employee<0||!Number.isFinite(employer)||employer<0||amount<=0){remitStatus.textContent='Enter the payroll reference, date and a positive remittance amount.';return}if(!window.confirm('Record payroll statutory remittance?\n\nReference: '+reference+'\nEmployee deductions: '+payrollMoney(employee)+'\nEmployer contributions: '+payrollMoney(employer)+'\nTotal cash payment: '+payrollMoney(amount)))return;const button=remitForm.querySelector('button[type=submit]');button.disabled=true;remitStatus.textContent='Posting statutory remittance…';try{const id='payroll-remit-'+(window.crypto?.randomUUID?window.crypto.randomUUID():Date.now()+'-'+Math.random());const response=await fetch('/api/ledger/post-transaction',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({transaction:{id,type:'payroll-settlement',party:'Payroll',amount,employeeDeductionPayment:employee,employerContributionPayment:employer,date,reference,cashAccountCode:remitForm.elements.cashAccountCode.value,status:'completed',currency:window.aurexFxState?.base||'INR'}})});const data=await response.json();if(!response.ok)throw new Error(data.error||'Payroll remittance could not be posted.');remitStatus.textContent='Statutory remittance recorded. Payroll liabilities reduced. Journal '+data.journalId+'.';remitForm.reset();remitForm.elements.date.value=today;await window.aurexRefreshServerLedgerSummary?.();await refreshLedgerCashForecast();}catch(error){remitStatus.textContent=error.message}finally{button.disabled=false}});

    payrollCard.hidden=true;
    const payrollLifecycleCard=document.createElement('section');payrollLifecycleCard.className='card finance-payroll-lifecycle';
    payrollLifecycleCard.innerHTML=`
      <div class="company-head"><div><h3>Payroll lifecycle</h3><p class="sub">Create a draft, approve and post accruals, then record salary and statutory payments separately.</p></div></div>
      <form data-payroll-create class="finance-payroll-form">
        <h4>Create monthly payroll draft · multiple employees</h4>
        <div class="settings-grid"><label>Payroll period start<input name="periodStart" type="date" required></label><label>Payroll period end<input name="periodEnd" type="date" required></label><label>Salary payment date<input name="paymentDate" type="date" required></label></div>
        <div data-payroll-employee-rows><div class="finance-payroll-employee-row" data-employee-row>
          <div class="settings-grid"><label>Employee ID<input name="employeeId" required maxlength="120" placeholder="Employee record ID"></label><label>Gross monthly wages (₹)<input name="gross" type="number" min="0.01" step="0.01" required></label><label>PF wages (₹)<input name="pfWages" type="number" min="0" step="0.01" value="0"></label><label>ESI wages (₹)<input name="esiWages" type="number" min="0" step="0.01" value="0"></label><label>ESI daily wages (₹)<input name="esiDailyWage" type="number" min="0" step="0.01" placeholder="Optional for ₹176/day exemption"></label><label>State code<input name="stateCode" required maxlength="2" placeholder="KA"></label><label>Income-tax TDS (₹)<input name="tds" type="number" min="0" step="0.01" value="0"></label></div>
          <div class="finance-payroll-flags"><label><input name="pfCovered" type="checkbox"> PF covered</label><label><input name="esiCovered" type="checkbox"> ESI covered</label><label><input name="esiCoverageContinues" type="checkbox"> ESI contribution period continues</label><label><input name="disability" type="checkbox"> ESI disability ceiling applies</label><button type="button" class="btn ghost" data-remove-employee>Remove employee</button></div>
        </div></div>
        <button type="button" class="btn ghost" data-add-employee>Add employee</button>
        <h4>Statutory due dates</h4>
        <div class="settings-grid">
          <label>EPFO due date<input name="epfoDue" type="date"></label>
          <label>ESIC due date<input name="esicDue" type="date"></label>
          <label>Professional tax due date<input name="ptDue" type="date"></label>
          <label>Income-tax TDS due date<input name="tdsDue" type="date"></label>
        </div>
        <button class="btn" type="submit">Create payroll draft</button><p class="sub" role="status" data-payroll-create-status></p>
      </form>
      <div class="finance-payroll-divider"></div>
      <div class="finance-payroll-lifecycle-list"><h4>Payroll runs</h4><div data-payroll-runs>Loading payroll runs…</div></div>
      <div class="finance-payroll-divider"></div>
      <form data-payroll-net-pay class="finance-payroll-form">
        <h4>Record confirmed net-salary bank payment</h4>
        <div class="settings-grid">
          <label>Posted payroll run<select name="runId" required><option value="">Select a posted run</option></select></label>
          <label>Amount to pay (minor units)<input name="amountMinor" type="number" min="1" step="1" required></label>
          <label>Payment date<input name="paymentDate" type="date" required></label>
          <label>Bank account<select name="cashAccountCode"><option value="1010">Current bank account</option><option value="1000">Cash and bank control</option><option value="1020">Cash in hand</option></select></label>
          <label>Bank reference<input name="paymentReference" required maxlength="120" placeholder="UTR / bank reference"></label>
        </div>
        <button class="btn ghost" type="submit">Record salary payment</button><p class="sub" role="status" data-payroll-net-status></p>
      </form>
      <div class="finance-payroll-divider"></div>
      <form data-payroll-statutory-pay class="finance-payroll-form">
        <h4>Record confirmed statutory remittance</h4>
        <div class="settings-grid">
          <label>Statutory liability<select name="liabilityId" required><option value="">Select an outstanding liability</option></select></label>
          <label>Employee portion (minor units)<input name="employeeAmountMinor" type="number" min="0" step="1" value="0" required></label>
          <label>Employer portion (minor units)<input name="employerAmountMinor" type="number" min="0" step="1" value="0" required></label>
          <label>Payment date<input name="paymentDate" type="date" required></label>
          <label>Bank account<select name="cashAccountCode"><option value="1010">Current bank account</option><option value="1000">Cash and bank control</option><option value="1020">Cash in hand</option></select></label>
          <label>Remittance reference<input name="paymentReference" required maxlength="120" placeholder="Challan / bank reference"></label>
        </div>
        <button class="btn ghost" type="submit">Record statutory payment</button><p class="sub" role="status" data-payroll-statutory-status></p>
      </form>`;
    const lifecycleStyle=document.createElement('style');
    lifecycleStyle.textContent='.finance-payroll-lifecycle{margin:0 0 14px;padding:15px}.finance-payroll-lifecycle h3{margin:0;font:600 16px Georgia,serif}.finance-payroll-lifecycle h4{margin:12px 0 8px;font-size:12px;color:var(--ink)}.finance-payroll-lifecycle .settings-grid{margin-bottom:10px}.finance-payroll-lifecycle label{display:grid;gap:5px;color:var(--mute);font-size:11px}.finance-payroll-lifecycle input,.finance-payroll-lifecycle select{min-width:0;width:100%;height:38px;padding:0 9px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink);font:inherit}.finance-payroll-flags{display:flex;gap:16px;flex-wrap:wrap;margin:8px 0}.finance-payroll-flags label{display:flex;align-items:center;gap:6px}.finance-payroll-flags input{width:auto;height:auto}.finance-payroll-employee-row{padding:10px 0;border-bottom:1px solid var(--line)}.finance-payroll-run{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)}.finance-payroll-run p{margin:3px 0;color:var(--mute);font-size:11px}.finance-payroll-run-actions{display:flex;gap:6px;flex-wrap:wrap}.finance-payroll-run-actions button{font-size:11px;padding:7px 9px}';
    document.head.append(lifecycleStyle);
    const payrollCreateForm=payrollLifecycleCard.querySelector('[data-payroll-create]'),payrollRunsHost=payrollLifecycleCard.querySelector('[data-payroll-runs]');
    const payrollNetForm=payrollLifecycleCard.querySelector('[data-payroll-net-pay]'),payrollStatutoryForm=payrollLifecycleCard.querySelector('[data-payroll-statutory-pay]');
    const payrollCreateStatus=payrollLifecycleCard.querySelector('[data-payroll-create-status]'),payrollNetStatus=payrollLifecycleCard.querySelector('[data-payroll-net-status]'),payrollStatutoryStatus=payrollLifecycleCard.querySelector('[data-payroll-statutory-status]');
    const payrollToday=new Date().toISOString().slice(0,10);
    payrollCreateForm.elements.periodStart.value=payrollToday.slice(0,8)+'01';payrollCreateForm.elements.periodEnd.value=new Date(Date.UTC(Number(payrollToday.slice(0,4)),Number(payrollToday.slice(5,7)),0)).toISOString().slice(0,10);
    payrollCreateForm.elements.paymentDate.value=payrollToday;payrollNetForm.elements.paymentDate.value=payrollToday;payrollStatutoryForm.elements.paymentDate.value=payrollToday;
    function lifecycleMinor(value){return Math.round((Number(value||0)+Number.EPSILON)*100)}
    async function payrollApi(url,options={}){const response=await fetch(url,{...options,headers:{Accept:'application/json',...(options.headers||{})}});const data=await response.json();if(!response.ok)throw new Error(data.error||'Payroll operation failed.');return data}
    async function refreshPayrollLifecycle(){
      payrollRunsHost.textContent='Loading payroll runs…';
      try{
        const [runsData,liabilityData]=await Promise.all([payrollApi('/api/finance/payroll/runs'),payrollApi('/api/finance/payroll/liabilities')]);
        const runs=runsData.runs||[],liabilities=liabilityData.liabilities||[];
        payrollNetForm.dataset.runs=JSON.stringify(runs);
        payrollRunsHost.replaceChildren();
        if(!runs.length){payrollRunsHost.textContent='No payroll runs recorded yet.';}
        runs.forEach(run=>{
          const item=document.createElement('div');item.className='finance-payroll-run';
          const copy=document.createElement('div'),title=document.createElement('strong'),detail=document.createElement('p');
          title.textContent=String(run.period_start).slice(0,10)+' – '+String(run.period_end).slice(0,10)+' · '+run.status;
          detail.textContent='Gross '+payrollMoney(Number(run.gross_pay_minor)/100)+' · Net payable '+payrollMoney(Number(run.net_pay_minor)/100)+' · Paid '+payrollMoney(Number(run.net_paid_minor||0)/100);
          copy.append(title,detail);const actions=document.createElement('div');actions.className='finance-payroll-run-actions';
          if(run.status==='draft'||run.status==='approved'){
            const action=document.createElement('button');action.type='button';action.className='btn ghost';action.textContent=run.status==='draft'?'Approve':'Post';
            action.addEventListener('click',async()=>{action.disabled=true;try{if(run.status==='draft')await payrollApi('/api/finance/payroll/runs/'+encodeURIComponent(run.id)+'/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});else await payrollApi('/api/finance/payroll/runs/'+encodeURIComponent(run.id)+'/post',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});await refreshPayrollLifecycle();await window.aurexRefreshServerLedgerSummary?.();await refreshLedgerCashForecast();}catch(error){payrollCreateStatus.textContent=error.message;action.disabled=false;}});
            actions.append(action);
          }
          item.append(copy,actions);payrollRunsHost.append(item);
        });
        const runSelect=payrollNetForm.elements.runId;runSelect.replaceChildren(new Option('Select a posted run',''));
        runs.filter(run=>['posted','paid'].includes(run.status)&&Number(run.net_pay_minor)>Number(run.net_paid_minor||0)).forEach(run=>runSelect.add(new Option(String(run.period_start).slice(0,10)+' · remaining '+payrollMoney((Number(run.net_pay_minor)-Number(run.net_paid_minor||0))/100),run.id)));
        const liabilitySelect=payrollStatutoryForm.elements.liabilityId;liabilitySelect.replaceChildren(new Option('Select an outstanding liability',''));
        liabilities.filter(row=>Number(row.outstanding_minor)>0&&['posted','paid'].includes(row.payroll_status)).forEach(row=>liabilitySelect.add(new Option(row.authority_code+' · '+row.liability_type+' · due '+String(row.due_date).slice(0,10)+' · remaining '+payrollMoney(Number(row.outstanding_minor)/100),row.id)));
        payrollStatutoryForm.dataset.liabilities=JSON.stringify(liabilities);
      }catch(error){payrollRunsHost.textContent=error.message}
    }
    const employeeRowsHost=payrollLifecycleCard.querySelector('[data-payroll-employee-rows]');
    payrollLifecycleCard.querySelector('[data-add-employee]').addEventListener('click',()=>{
      if(employeeRowsHost.querySelectorAll('[data-employee-row]').length>=500)return;
      const clone=employeeRowsHost.querySelector('[data-employee-row]').cloneNode(true);
      clone.querySelectorAll('input').forEach(input=>{if(input.type==='checkbox')input.checked=false;else input.value=input.name==='pfWages'||input.name==='esiWages'||input.name==='tds'?'0':'';});
      employeeRowsHost.append(clone);
    });
    employeeRowsHost.addEventListener('click',event=>{
      const remove=event.target.closest('[data-remove-employee]');if(!remove)return;
      const rows=employeeRowsHost.querySelectorAll('[data-employee-row]');if(rows.length>1)remove.closest('[data-employee-row]').remove();
    });
    payrollCreateForm.addEventListener('submit',async event=>{
      event.preventDefault();const v=payrollCreateForm.elements;
      const employees=Array.from(payrollCreateForm.querySelectorAll('[data-employee-row]')).map(row=>{
        const field=name=>row.querySelector('[name="'+name+'"]');
        const gross=lifecycleMinor(field('gross').value),pf=lifecycleMinor(field('pfWages').value),esi=lifecycleMinor(field('esiWages').value),tds=lifecycleMinor(field('tds').value),daily=field('esiDailyWage').value.trim()===''?null:lifecycleMinor(field('esiDailyWage').value);
        return {employeeId:field('employeeId').value.trim(),gross,pf,esi,tds,daily,stateCode:field('stateCode').value.trim().toUpperCase(),pfCovered:field('pfCovered').checked,esiCovered:field('esiCovered').checked,esiCoverageContinues:field('esiCoverageContinues').checked,employeeWithDisability:field('disability').checked};
      });
      if(!employees.length||employees.some(row=>!row.employeeId||!row.stateCode||row.gross<=0||row.tds>row.gross)||new Set(employees.map(row=>row.employeeId)).size!==employees.length){payrollCreateStatus.textContent='Enter distinct employee IDs, state codes and valid payroll amounts for every employee.';return;}
      const dueDates={EPFO:v.epfoDue.value,ESIC:v.esicDue.value,KARNATAKA_COMMERCIAL_TAXES:v.ptDue.value,INCOME_TAX:v.tdsDue.value};
      if(!Object.values(dueDates).every(Boolean)){payrollCreateStatus.textContent='Enter all statutory due dates; unused liability dates will be ignored.';return;}
      const payload={periodStart:v.periodStart.value,periodEnd:v.periodEnd.value,paymentDate:v.paymentDate.value,statutoryDueDates:dueDates,
        employees:employees.map(row=>({employeeId:row.employeeId,earnings:[{code:'gross_salary',amountMinor:row.gross}],pfWagesMinor:row.pf,esiWagesMinor:row.esi,stateCode:row.stateCode,pfCovered:row.pfCovered,esiCovered:row.esiCovered,esiCoverageContinues:row.esiCoverageContinues,dailyWageMinor:row.daily,employeeWithDisability:row.employeeWithDisability,incomeTaxTdsMinor:row.tds}))};
      const button=payrollCreateForm.querySelector('button[type=submit]');button.disabled=true;payrollCreateStatus.textContent='Creating payroll draft…';
      try{const data=await payrollApi('/api/finance/payroll/runs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});payrollCreateStatus.textContent='Draft created · '+data.id+' · Net pay '+payrollMoney(data.netPayMinor/100)+'. Approve and post it below.';await refreshPayrollLifecycle();}
      catch(error){payrollCreateStatus.textContent=error.message}finally{button.disabled=false;}
    });
    payrollNetForm.elements.runId.addEventListener('change',()=>{const runs=JSON.parse(payrollNetForm.dataset.runs||'[]'),run=runs.find(item=>item.id===payrollNetForm.elements.runId.value);if(run)payrollNetForm.elements.amountMinor.value=Math.max(0,Number(run.net_pay_minor)-Number(run.net_paid_minor||0));});
    payrollNetForm.addEventListener('submit',async event=>{
      event.preventDefault();const v=payrollNetForm.elements,runId=v.runId.value,amount=Number(v.amountMinor.value);
      if(!runId||!Number.isSafeInteger(amount)||amount<=0||!v.paymentDate.value||!v.paymentReference.value.trim()){payrollNetStatus.textContent='Select a payroll run and enter the payment amount and bank reference.';return;}
      if(!window.confirm('Record this already-confirmed net-salary bank payment? This does not initiate a bank transfer.'))return;
      const button=payrollNetForm.querySelector('button[type=submit]');button.disabled=true;
      try{await payrollApi('/api/finance/payroll/runs/'+encodeURIComponent(runId)+'/pay-net',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':window.crypto?.randomUUID?window.crypto.randomUUID():String(Date.now())},body:JSON.stringify({amountMinor:amount,paymentDate:v.paymentDate.value,cashAccountCode:v.cashAccountCode.value,paymentReference:v.paymentReference.value.trim()})});payrollNetStatus.textContent='Salary payment journal recorded.';await refreshPayrollLifecycle();await window.aurexRefreshServerLedgerSummary?.();await refreshLedgerCashForecast();}
      catch(error){payrollNetStatus.textContent=error.message}finally{button.disabled=false;}
    });
    payrollStatutoryForm.elements.liabilityId.addEventListener('change',()=>{
      const rows=JSON.parse(payrollStatutoryForm.dataset.liabilities||'[]'),row=rows.find(item=>item.id===payrollStatutoryForm.elements.liabilityId.value);
      if(!row)return;payrollStatutoryForm.elements.employeeAmountMinor.value=Math.max(0,Number(row.employee_assessed_minor||0)-Number(row.employee_paid_minor||0));
      payrollStatutoryForm.elements.employerAmountMinor.value=Math.max(0,Number(row.employer_assessed_minor||0)-Number(row.employer_paid_minor||0));
    });
    payrollStatutoryForm.addEventListener('submit',async event=>{
      event.preventDefault();const v=payrollStatutoryForm.elements,liabilityId=v.liabilityId.value,employee=Number(v.employeeAmountMinor.value),employer=Number(v.employerAmountMinor.value);
      if(!liabilityId||!Number.isSafeInteger(employee)||employee<0||!Number.isSafeInteger(employer)||employer<0||employee+employer<=0||!v.paymentDate.value||!v.paymentReference.value.trim()){payrollStatutoryStatus.textContent='Select a liability and enter a valid remittance split and bank reference.';return;}
      if(!window.confirm('Record this already-confirmed statutory remittance? This does not initiate a bank transfer.'))return;
      const button=payrollStatutoryForm.querySelector('button[type=submit]');button.disabled=true;
      try{await payrollApi('/api/finance/payroll/liabilities/'+encodeURIComponent(liabilityId)+'/pay',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':window.crypto?.randomUUID?window.crypto.randomUUID():String(Date.now())},body:JSON.stringify({employeeAmountMinor:employee,employerAmountMinor:employer,paymentDate:v.paymentDate.value,cashAccountCode:v.cashAccountCode.value,paymentReference:v.paymentReference.value.trim()})});payrollStatutoryStatus.textContent='Statutory remittance journal recorded.';await refreshPayrollLifecycle();await window.aurexRefreshServerLedgerSummary?.();await refreshLedgerCashForecast();}
      catch(error){payrollStatutoryStatus.textContent=error.message}finally{button.disabled=false;}
    });

    const financeControlsCard=document.createElement('section');financeControlsCard.className='card finance-controls-card';
    financeControlsCard.innerHTML=`
      <div class="company-head"><div><h3>Accounting controls</h3><p class="sub">Manage financial periods, year-end close and evidence-backed foreign-exchange revaluation.</p></div></div>
      <details open><summary>Financial periods & year-end close</summary>
        <form data-period-create class="finance-payroll-form">
          <div class="settings-grid"><label>Period name<input name="periodName" required maxlength="80" placeholder="FY 2026–27"></label><label>Start date<input name="startDate" type="date" required></label><label>End date<input name="endDate" type="date" required></label></div>
          <button class="btn ghost" type="submit">Create open period</button><p class="sub" role="status" data-period-create-status></p>
        </form>
        <div data-period-list>Loading accounting periods…</div>
        <label class="finance-year-end-flag"><input type="checkbox" data-year-end-close> Include year-end profit/loss transfer to retained earnings when closing a period</label>
        <p class="sub" role="status" data-period-close-status></p>
      </details>
      <div class="finance-payroll-divider"></div>
      <details><summary>Foreign-currency revaluation</summary>
        <form data-fx-revalue class="finance-payroll-form">
          <div class="settings-grid">
            <label>Foreign currency<input name="foreignCurrency" maxlength="3" required placeholder="USD"></label>
            <label>Monetary asset/liability account<input name="accountCode" maxlength="30" required placeholder="e.g. 1100"></label>
            <label>Foreign balance (minor units)<input name="foreignBalanceMinor" type="number" min="1" step="1" required></label>
            <label>Prior valuation date<input name="priorDate" type="date" required></label>
            <label>Closing valuation date<input name="valuationDate" type="date" required></label>
            <label>Balance source<select name="balanceSource" required><option value="">Select reconciled source</option><option value="bank_statement">Bank statement</option><option value="customer_subledger">Customer subledger</option><option value="supplier_subledger">Supplier subledger</option><option value="loan_register">Loan register</option><option value="manual_reconciled">Manually reconciled schedule</option></select></label>
            <label>Evidence / statement reference<input name="evidenceReference" maxlength="240" required placeholder="Statement or reconciliation ID"></label>
          </div>
          <button class="btn ghost" type="submit">Calculate and post FX revaluation</button><p class="sub" role="status" data-fx-status></p>
        </form>
      </details>`;
    const financeControlsStyle=document.createElement('style');financeControlsStyle.textContent='.finance-controls-card{margin:0 0 14px;padding:15px}.finance-controls-card h3{margin:0;font:600 16px Georgia,serif}.finance-controls-card details{margin-top:12px}.finance-controls-card summary{cursor:pointer;color:var(--ink);font-size:12px;font-weight:600}.finance-controls-card .settings-grid{margin:10px 0}.finance-controls-card label{display:grid;gap:5px;color:var(--mute);font-size:11px}.finance-controls-card input,.finance-controls-card select{min-width:0;width:100%;height:38px;padding:0 9px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink);font:inherit}.finance-controls-card .finance-year-end-flag{display:flex;align-items:center;gap:7px;margin:10px 0}.finance-controls-card .finance-year-end-flag input{width:auto;height:auto}.finance-period-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px solid var(--line)}.finance-period-row small{display:block;color:var(--mute)}';
    document.head.append(financeControlsStyle);
    const periodCreateForm=financeControlsCard.querySelector('[data-period-create]'),periodList=financeControlsCard.querySelector('[data-period-list]');
    const periodCreateStatus=financeControlsCard.querySelector('[data-period-create-status]'),periodCloseStatus=financeControlsCard.querySelector('[data-period-close-status]');
    const fxForm=financeControlsCard.querySelector('[data-fx-revalue]'),fxStatus=financeControlsCard.querySelector('[data-fx-status]');
    async function refreshAccountingPeriods(){
      try{const data=await payrollApi('/api/finance/periods');periodList.replaceChildren();const periods=data.periods||[];if(!periods.length){periodList.textContent='No accounting periods have been created.';return;}
        periods.forEach(period=>{const row=document.createElement('div');row.className='finance-period-row';const copy=document.createElement('div'),title=document.createElement('strong'),meta=document.createElement('small');title.textContent=period.period_name+' · '+period.status;meta.textContent=String(period.start_date).slice(0,10)+' to '+String(period.end_date).slice(0,10);copy.append(title,meta);row.append(copy);
          if(['open','reopened'].includes(period.status)){const button=document.createElement('button');button.type='button';button.className='btn ghost';button.textContent='Close period';button.addEventListener('click',async()=>{if(!window.confirm('Check blockers and close '+period.period_name+'?'))return;button.disabled=true;try{const result=await payrollApi('/api/finance/periods/'+encodeURIComponent(period.id)+'/close',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({yearEndClose:financeControlsCard.querySelector('[data-year-end-close]').checked})});periodCloseStatus.textContent='Period closed. '+(result.closingJournalId?'Year-end journal '+result.closingJournalId:'No year-end journal requested.');await refreshAccountingPeriods();}catch(error){periodCloseStatus.textContent=error.message;}finally{button.disabled=false;}});row.append(button);}periodList.append(row);});
      }catch(error){periodList.textContent=error.message;}
    }
    periodCreateForm.addEventListener('submit',async event=>{event.preventDefault();const v=periodCreateForm.elements;const button=periodCreateForm.querySelector('button[type=submit]');button.disabled=true;try{await payrollApi('/api/finance/periods',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({periodName:v.periodName.value.trim(),startDate:v.startDate.value,endDate:v.endDate.value})});periodCreateStatus.textContent='Accounting period created.';await refreshAccountingPeriods();}catch(error){periodCreateStatus.textContent=error.message;}finally{button.disabled=false;}});
    fxForm.addEventListener('submit',async event=>{event.preventDefault();const v=fxForm.elements,foreignBalanceMinor=Number(v.foreignBalanceMinor.value);if(!Number.isSafeInteger(foreignBalanceMinor)||foreignBalanceMinor<=0){fxStatus.textContent='Foreign balance must be a positive integer in minor units.';return;}if(!window.confirm('Fetch historical Frankfurter/ECB reference rates, calculate the FX difference and post the balanced revaluation journal?'))return;const button=fxForm.querySelector('button[type=submit]');button.disabled=true;fxStatus.textContent='Fetching verified historical rates…';try{const result=await payrollApi('/api/finance/fx/revalue',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({foreignCurrency:v.foreignCurrency.value.trim().toUpperCase(),accountCode:v.accountCode.value.trim(),foreignBalanceMinor,priorDate:v.priorDate.value,valuationDate:v.valuationDate.value,balanceSource:v.balanceSource.value,evidenceReference:v.evidenceReference.value.trim()})});fxStatus.textContent='FX journal posted · '+result.journalId+' · '+result.rateSource+' · Difference '+result.differenceBaseMinor+' base-currency minor units.';await window.aurexRefreshServerLedgerSummary?.();await refreshLedgerCashForecast();}catch(error){fxStatus.textContent=error.message;}finally{button.disabled=false;}});

    const financeSchedulesCard=document.createElement('section');financeSchedulesCard.className='card finance-controls-card';
    financeSchedulesCard.innerHTML=`
      <div class="company-head"><div><h3>Finance schedules & adjustments</h3><p class="sub">Manage recurring documents, loan repayments and linked credit/debit notes.</p></div></div>
      <details open><summary>Recurring invoices & supplier bills</summary>
        <form data-recurring-create class="finance-payroll-form">
          <div class="settings-grid">
            <label>Document type<select name="documentType"><option value="customer_invoice">Customer invoice</option><option value="supplier_bill">Supplier bill</option></select></label>
            <label>Customer / supplier<input name="partyKey" required maxlength="160"></label>
            <label>Amount (₹)<input name="amount" type="number" min="0.01" step="0.01" required></label>
            <label>Tax amount (₹)<input name="tax" type="number" min="0" step="0.01" value="0"></label>
            <label>Frequency<select name="frequency"><option value="monthly">Monthly</option><option value="weekly">Weekly</option><option value="quarterly">Quarterly</option><option value="yearly">Yearly</option></select></label>
            <label>Interval count<input name="intervalCount" type="number" min="1" max="120" value="1"></label>
            <label>First run date<input name="nextRunDate" type="date" required></label>
            <label>End date (optional)<input name="endDate" type="date"></label>
            <label>Due offset (days)<input name="dueDateOffsetDays" type="number" min="0" max="365" value="30"></label>
            <label>Expected payment offset (days)<input name="expectedDateOffsetDays" type="number" min="0" max="365" value="30"></label>
            <label>Reference prefix<input name="referencePrefix" maxlength="24" value="REC"></label>
            <label>Supplier purchase account<select name="purchaseAccountCode"><option value="5100">Purchases</option><option value="1200">Inventory</option><option value="1500">Fixed assets</option></select></label>
            <label>Supplier tax treatment<select name="taxTreatment"><option value="nonrecoverable">Non-recoverable</option><option value="recoverable">Recoverable GST</option></select></label>
          </div>
          <button class="btn ghost" type="submit">Create recurring schedule</button><p class="sub" role="status" data-recurring-status></p>
        </form>
        <div data-recurring-list>Loading recurring schedules…</div>
      </details>
      <div class="finance-payroll-divider"></div>
      <details><summary>Loan repayment schedules</summary>
        <p class="sub">Post the actual loan receipt in Banking & ledger first. Then link its exact lender, reference and principal here.</p>
        <form data-loan-create class="finance-payroll-form">
          <div class="settings-grid"><label>Lender<input name="lenderName" required maxlength="160"></label><label>Loan reference<input name="reference" required maxlength="120"></label><label>Principal (₹)<input name="principal" type="number" min="0.01" step="0.01" required></label><label>Annual interest rate (%)<input name="rate" type="number" min="0" max="1000" step="0.01" required></label><label>Term (months)<input name="termMonths" type="number" min="1" max="1200" required></label><label>Start date<input name="startDate" type="date" required></label></div>
          <button class="btn ghost" type="submit">Create repayment schedule</button><p class="sub" role="status" data-loan-create-status></p>
        </form>
        <div data-loan-list>Loading loan schedules…</div>
        <form data-loan-settle class="finance-payroll-form"><div class="settings-grid"><label>Loan<select name="loanId" required><option value="">Select loan</option></select></label><label>Installment<select name="installmentNumber" required><option value="">Select installment</option></select></label><label>Payment date<input name="paymentDate" type="date" required></label><label>Bank account<select name="cashAccountCode"><option value="1010">Current bank account</option><option value="1000">Cash and bank control</option><option value="1020">Cash in hand</option></select></label></div><button class="btn ghost" type="submit">Record confirmed installment payment</button><p class="sub" role="status" data-loan-settle-status></p></form>
      </details>
      <div class="finance-payroll-divider"></div>
      <details><summary>Credit / debit notes and refunds</summary>
        <form data-note-create class="finance-payroll-form">
          <div class="settings-grid"><label>Note type<select name="noteType"><option value="credit">Credit note</option><option value="debit">Debit note</option></select></label><label>Direction<select name="direction"><option value="customer">Customer</option><option value="supplier">Supplier</option></select></label><label>Note number<input name="noteNumber" required maxlength="100"></label><label>Original journal ID<input name="originalJournalId" required maxlength="120"></label><label>Customer / supplier key<input name="partyKey" required maxlength="160"></label><label>Note date<input name="noteDate" type="date" required></label><label>Gross note amount (₹)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>GST amount (₹)<input name="tax" type="number" min="0" step="0.01" value="0"></label><label>Purchase account for supplier note<select name="purchaseAccountCode"><option value="5100">Purchases</option><option value="1200">Inventory</option><option value="1500">Fixed assets</option></select></label><label>Reason<input name="reason" required maxlength="500"></label></div>
          <button class="btn ghost" type="submit">Post linked credit / debit note</button><p class="sub" role="status" data-note-status></p>
        </form>
        <div data-note-list>Loading credit/debit notes…</div>
      </details>`;
    const financeSchedulesStyle=document.createElement('style');financeSchedulesStyle.textContent='.finance-schedule-item{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px solid var(--line)}.finance-schedule-item small{display:block;color:var(--mute)}.finance-schedule-actions{display:flex;gap:5px;flex-wrap:wrap}.finance-schedule-actions button{font-size:11px;padding:7px 9px}';
    document.head.append(financeSchedulesStyle);
    const recurringForm=financeSchedulesCard.querySelector('[data-recurring-create]'),recurringList=financeSchedulesCard.querySelector('[data-recurring-list]'),recurringStatus=financeSchedulesCard.querySelector('[data-recurring-status]');
    const loanCreateForm=financeSchedulesCard.querySelector('[data-loan-create]'),loanList=financeSchedulesCard.querySelector('[data-loan-list]'),loanSettleForm=financeSchedulesCard.querySelector('[data-loan-settle]'),loanCreateStatus=financeSchedulesCard.querySelector('[data-loan-create-status]'),loanSettleStatus=financeSchedulesCard.querySelector('[data-loan-settle-status]');
    const noteCreateForm=financeSchedulesCard.querySelector('[data-note-create]'),noteList=financeSchedulesCard.querySelector('[data-note-list]'),noteStatus=financeSchedulesCard.querySelector('[data-note-status]');
    const scheduleToday=new Date().toISOString().slice(0,10);recurringForm.elements.nextRunDate.value=scheduleToday;loanCreateForm.elements.startDate.value=scheduleToday;loanSettleForm.elements.paymentDate.value=scheduleToday;noteCreateForm.elements.noteDate.value=scheduleToday;
    async function refreshRecurringSchedules(){
      try{const data=await payrollApi('/api/finance/recurring');recurringList.replaceChildren();const schedules=data.schedules||[];if(!schedules.length){recurringList.textContent='No recurring invoice or bill schedules.';return;}
        schedules.forEach(item=>{const row=document.createElement('div');row.className='finance-schedule-item';const copy=document.createElement('div'),title=document.createElement('strong'),meta=document.createElement('small');title.textContent=item.document_type+' · '+item.party_key+' · '+item.status;meta.textContent=item.frequency+' · next '+String(item.next_run_date).slice(0,10)+' · '+item.currency;copy.append(title,meta);row.append(copy);
          const actions=document.createElement('div');actions.className='finance-schedule-actions';if(['active','paused'].includes(item.status)){const button=document.createElement('button');button.type='button';button.className='btn ghost';button.textContent=item.status==='active'?'Pause':'Resume';button.addEventListener('click',async()=>{button.disabled=true;try{await payrollApi('/api/finance/recurring/'+encodeURIComponent(item.id)+'/'+(item.status==='active'?'pause':'resume'),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});await refreshRecurringSchedules();}catch(error){recurringStatus.textContent=error.message;button.disabled=false;}});actions.append(button);}row.append(actions);recurringList.append(row);});
      }catch(error){recurringList.textContent=error.message;}
    }
    recurringForm.addEventListener('submit',async event=>{event.preventDefault();const v=recurringForm.elements,amount=lifecycleMinor(v.amount.value),tax=lifecycleMinor(v.tax.value);if(amount<=0||tax<0||tax>amount){recurringStatus.textContent='Enter a valid total and tax amount.';return;}const payload={documentType:v.documentType.value,partyKey:v.partyKey.value.trim(),currency:window.aurexFxState?.base||'INR',frequency:v.frequency.value,intervalCount:Number(v.intervalCount.value),nextRunDate:v.nextRunDate.value,endDate:v.endDate.value||null,template:{amountMinor:amount,taxMinor:tax,dueDateOffsetDays:Number(v.dueDateOffsetDays.value),expectedDateOffsetDays:Number(v.expectedDateOffsetDays.value),referencePrefix:v.referencePrefix.value,purchaseAccountCode:v.purchaseAccountCode.value,taxTreatment:v.taxTreatment.value}};const button=recurringForm.querySelector('button[type=submit]');button.disabled=true;try{await payrollApi('/api/finance/recurring',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});recurringStatus.textContent='Recurring schedule created. The durable scheduler will generate due documents.';await refreshRecurringSchedules();}catch(error){recurringStatus.textContent=error.message;}finally{button.disabled=false;}});
    async function refreshLoanSchedules(){
      try{const data=await payrollApi('/api/finance/loans');loanList.replaceChildren();const loans=data.loans||[],select=loanSettleForm.elements.loanId;select.replaceChildren(new Option('Select loan',''));if(!loans.length)loanList.textContent='No loan schedules recorded.';loans.forEach(loan=>{select.add(new Option(loan.lender_name+' · '+loan.reference,loan.id));const row=document.createElement('div');row.className='finance-schedule-item';const copy=document.createElement('div'),title=document.createElement('strong'),meta=document.createElement('small');title.textContent=loan.lender_name+' · '+loan.reference;meta.textContent='Outstanding principal '+payrollMoney(Number(loan.outstanding_principal_minor)/100)+' · '+loan.installment_count+' installments · maturity '+String(loan.maturity_date).slice(0,10);copy.append(title,meta);row.append(copy);loanList.append(row);});}catch(error){loanList.textContent=error.message;}
    }
    loanSettleForm.elements.loanId.addEventListener('change',async()=>{const select=loanSettleForm.elements.installmentNumber;select.replaceChildren(new Option('Select installment',''));if(!loanSettleForm.elements.loanId.value)return;try{const data=await payrollApi('/api/finance/loans/'+encodeURIComponent(loanSettleForm.elements.loanId.value)+'/installments');(data.installments||[]).filter(row=>['scheduled','part_paid'].includes(row.status)).forEach(row=>select.add(new Option('#'+row.installment_number+' · due '+String(row.due_date).slice(0,10)+' · principal '+payrollMoney(Number(row.principal_due_minor)/100)+' · interest '+payrollMoney(Number(row.interest_due_minor)/100),row.installment_number)));}catch(error){loanSettleStatus.textContent=error.message;}});
    loanCreateForm.addEventListener('submit',async event=>{event.preventDefault();const v=loanCreateForm.elements,principal=lifecycleMinor(v.principal.value),bps=Math.round(Number(v.rate.value)*100);if(principal<=0||!Number.isSafeInteger(bps)||bps<0){loanCreateStatus.textContent='Enter a valid principal and annual interest rate.';return;}const button=loanCreateForm.querySelector('button[type=submit]');button.disabled=true;try{const data=await payrollApi('/api/finance/loans',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lenderName:v.lenderName.value.trim(),reference:v.reference.value.trim(),principalMinor:principal,annualInterestBps:bps,termMonths:Number(v.termMonths.value),startDate:v.startDate.value,currency:window.aurexFxState?.base||'INR'})});loanCreateStatus.textContent='Loan schedule created · '+data.installmentCount+' installments · maturity '+data.maturityDate+'.';await refreshLoanSchedules();}catch(error){loanCreateStatus.textContent=error.message;}finally{button.disabled=false;}});
    loanSettleForm.addEventListener('submit',async event=>{event.preventDefault();const v=loanSettleForm.elements;if(!v.loanId.value||!v.installmentNumber.value||!v.paymentDate.value){loanSettleStatus.textContent='Select a loan and installment.';return;}if(!window.confirm('Record this already-confirmed loan installment payment? This does not initiate a bank transfer.'))return;const button=loanSettleForm.querySelector('button[type=submit]');button.disabled=true;try{await payrollApi('/api/finance/loans/'+encodeURIComponent(v.loanId.value)+'/installments/'+encodeURIComponent(v.installmentNumber.value)+'/settle',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':window.crypto?.randomUUID?window.crypto.randomUUID():String(Date.now())},body:JSON.stringify({paymentDate:v.paymentDate.value,cashAccountCode:v.cashAccountCode.value})});loanSettleStatus.textContent='Loan installment settlement journal posted.';await refreshLoanSchedules();await window.aurexRefreshServerLedgerSummary?.();await refreshLedgerCashForecast();}catch(error){loanSettleStatus.textContent=error.message;}finally{button.disabled=false;}});
    async function refreshNotes(){
      try{const data=await payrollApi('/api/finance/notes');noteList.replaceChildren();const notes=data.notes||[];if(!notes.length){noteList.textContent='No credit/debit notes recorded.';return;}notes.forEach(note=>{const row=document.createElement('div');row.className='finance-schedule-item';const copy=document.createElement('div'),title=document.createElement('strong'),meta=document.createElement('small');title.textContent=note.note_type+' note '+note.note_number+' · '+note.status;meta.textContent=note.direction+' · original journal '+note.original_journal_id+' · '+payrollMoney(Number(note.amount_minor)/100);copy.append(title,meta);row.append(copy);if(note.status==='posted'&&!note.refund_journal_id&&((note.direction==='customer'&&note.note_type==='credit')||(note.direction==='supplier'&&note.note_type==='debit'))){const button=document.createElement('button');button.type='button';button.className='btn ghost';button.textContent='Record refund';button.addEventListener('click',async()=>{if(!window.confirm('Record the confirmed refund against this linked note? This does not initiate a bank transfer.'))return;button.disabled=true;try{await payrollApi('/api/finance/notes/'+encodeURIComponent(note.id)+'/refund',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paymentDate:new Date().toISOString().slice(0,10)})});await refreshNotes();await window.aurexRefreshServerLedgerSummary?.();await refreshLedgerCashForecast();}catch(error){noteStatus.textContent=error.message;button.disabled=false;}});row.append(button);}noteList.append(row);});}catch(error){noteList.textContent=error.message;}
    }
    noteCreateForm.addEventListener('submit',async event=>{event.preventDefault();const v=noteCreateForm.elements,amountMinor=lifecycleMinor(v.amount.value),taxMinor=lifecycleMinor(v.tax.value);if(amountMinor<=0||taxMinor<0||taxMinor>=amountMinor){noteStatus.textContent='Enter valid note and tax amounts.';return;}const button=noteCreateForm.querySelector('button[type=submit]');button.disabled=true;try{const data=await payrollApi('/api/finance/notes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({noteType:v.noteType.value,direction:v.direction.value,noteNumber:v.noteNumber.value.trim(),originalJournalId:v.originalJournalId.value.trim(),partyKey:v.partyKey.value.trim(),noteDate:v.noteDate.value,amountMinor,taxMinor,reason:v.reason.value.trim(),purchaseAccountCode:v.purchaseAccountCode.value})});noteStatus.textContent='Linked note journal posted · '+data.journalId+'.';await refreshNotes();await window.aurexRefreshServerLedgerSummary?.();await refreshLedgerCashForecast();}catch(error){noteStatus.textContent=error.message;}finally{button.disabled=false;}});
    panelMap.banking.append(intro('Banking & accounting records','Reconcile statements, review matches and inspect the general ledger.'),payrollCard,payrollLifecycleCard,financeControlsCard,financeSchedulesCard,ledger);
    refreshAccountingPeriods();
    refreshPayrollLifecycle();
    refreshRecurringSchedules();
    refreshLoanSchedules();
    refreshNotes();
    panelMap.banking.append(historyCard);

    const bankAaCard=document.createElement('section');bankAaCard.className='company-stat';bankAaCard.style.padding='14px';
    bankAaCard.innerHTML='<h3>Secure bank connection · Account Aggregator</h3><p class="sub">Connect through Setu and a licensed Account Aggregator. The account holder must approve the requested data range. Imported transactions remain unposted until reconciled.</p><form data-aa-consent-form class="settings-grid"><label>Account holder mobile<input name="mobile" inputmode="numeric" pattern="[0-9]{10}" maxlength="10" required placeholder="10-digit mobile"></label><label>Statement from<input name="from" type="date" required></label><label>Statement to<input name="to" type="date" required></label><button class="btn" type="submit">Request bank consent</button></form><p class="sub" data-aa-status role="status" aria-live="polite">Checking Account Aggregator configuration…</p><div data-aa-result></div><div data-aa-feed></div>';
    panelMap.banking.append(bankAaCard);
    const aaStatus=bankAaCard.querySelector('[data-aa-status]'),aaResult=bankAaCard.querySelector('[data-aa-result]'),aaFeed=bankAaCard.querySelector('[data-aa-feed]');
    async function refreshAaStatus(){try{const r=await fetch('/api/banking/status');const v=await r.json();if(!r.ok)throw new Error(v.error||'Could not load bank connection status.');aaStatus.textContent=v.configured?'Setu '+v.environment+' credentials configured. Production readiness: '+(v.productionReady?'yes':'no')+'.':'Provider credentials are not configured yet. Add Setu FIU credentials to the server environment to enable consent requests.';}catch(e){aaStatus.textContent=e.message}}
    bankAaCard.querySelector('[data-aa-consent-form]').addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"]'),data=Object.fromEntries(new FormData(form));button.disabled=true;aaResult.replaceChildren();aaStatus.textContent='Creating customer consent request…';try{const r=await fetch('/api/banking/consents',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const v=await r.json();if(!r.ok)throw new Error(v.error||'Consent request failed.');const link=document.createElement('a');link.href=v.approvalUrl;link.target='_blank';link.rel='noopener noreferrer';link.textContent='Open secure Account Aggregator approval';link.className='btn';const status=document.createElement('p');status.className='sub';status.textContent='Consent status: '+v.status+' · The account holder must complete approval.';const refresh=document.createElement('button');refresh.type='button';refresh.className='btn ghost';refresh.textContent='Check consent status';refresh.addEventListener('click',async()=>{try{const q=await fetch('/api/banking/consents/'+encodeURIComponent(v.id));const x=await q.json();if(!q.ok)throw new Error(x.error||'Status check failed.');status.textContent='Consent status: '+x.status;if(['ACTIVE','APPROVED'].includes(x.status)){const create=document.createElement('button');create.type='button';create.className='btn';create.textContent='Fetch approved bank data';create.addEventListener('click',async()=>{create.disabled=true;try{const z=await fetch('/api/banking/consents/'+encodeURIComponent(v.id)+'/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});const p=await z.json();if(!z.ok)throw new Error(p.error||'Could not create data session.');const fetchButton=document.createElement('button');fetchButton.type='button';fetchButton.className='btn ghost';fetchButton.textContent='Retrieve bank transactions';fetchButton.addEventListener('click',async()=>{fetchButton.disabled=true;try{const a=await fetch('/api/banking/sessions/'+encodeURIComponent(p.id)+'/fetch');const b=await a.json();if(!a.ok)throw new Error(b.error||'Could not fetch bank transactions.');aaFeed.textContent='Session '+b.status+' · '+b.inserted+' new transactions imported. They have not been posted to the ledger.';}catch(err){aaFeed.textContent=err.message}finally{fetchButton.disabled=false}});aaFeed.replaceChildren(document.createTextNode('Data session '+p.status+' created. '),fetchButton);}catch(err){aaFeed.textContent=err.message}finally{create.disabled=false}});aaResult.append(create);}}catch(err){status.textContent=err.message}});aaResult.append(link,status,refresh);aaStatus.textContent='Consent request created. No bank data is accessed until customer approval.';}catch(e){aaStatus.textContent=e.message}finally{button.disabled=false}});
    refreshAaStatus();

    panelMap['working-capital'].append(intro('Working capital','Review what customers owe and what your business needs to pay.'));
    if(receivables)panelMap['working-capital'].append(receivables);
    const ledgerWorkingCapital=document.createElement('section');
    ledgerWorkingCapital.className='company-stat';
    ledgerWorkingCapital.style.padding='14px';
    ledgerWorkingCapital.innerHTML='<div class="company-head"><div><h3>Posted ledger receivables & payables</h3><p class="sub">Outstanding customer invoices and supplier bills calculated from server-posted journals and settlements.</p></div><button class="btn ghost" type="button" data-ledger-wc-refresh>Refresh</button></div><p class="sub" data-ledger-wc-status role="status" aria-live="polite">Loading ledger working capital…</p><div class="company-stat-grid" data-ledger-wc-totals></div><h3>GST &amp; TDS ledger position</h3><p class="sub">Posted ledger balances only. This is a management view, not a statutory return or filing.</p><div class="company-stat-grid" data-ledger-wc-tax></div><div data-ledger-wc-tables></div>';
    panelMap['working-capital'].append(ledgerWorkingCapital);

    const indiaTaxCard=document.createElement('section');indiaTaxCard.className='company-stat';indiaTaxCard.style.padding='14px';
    indiaTaxCard.innerHTML='<h3>India GST &amp; TDS compliance</h3><p class="sub">Calculate tax, maintain reviewed tax documents and prepare return drafts. Filing remains disabled until BUSINEST is onboarded with an authorised GSP / TDS filing provider and the taxpayer grants access.</p><form data-tax-profile class="settings-grid"><label>GSTIN<input name="gstin" maxlength="15" placeholder="15-character GSTIN"></label><label>Legal business name<input name="legalName" maxlength="180"></label><label>TAN<input name="tan" maxlength="10"></label><label>GSP provider<input name="gspProvider" maxlength="80" placeholder="Authorised GSP name"></label><label>Filing frequency<select name="filingFrequency"><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option></select></label><button class="btn" type="submit">Save tax profile</button></form><p class="sub" data-tax-profile-status role="status"></p><h4>GST calculator</h4><form data-gst-calc class="settings-grid"><label>Taxable value ₹<input name="taxableAmount" type="number" min="0" step="0.01" required></label><label>GST rate %<input name="rate" type="number" min="0" max="100" step="0.01" required></label><label>Supply type<select name="supplyType"><option value="intra_state">Intra-state</option><option value="inter_state">Inter-state</option><option value="export">Export</option><option value="exempt">Exempt</option><option value="nil_rated">Nil-rated</option></select></label><label>Registration state<input name="registrationState" maxlength="2" placeholder="29"></label><label>Place of supply<input name="placeOfSupplyState" maxlength="2" placeholder="29"></label><button class="btn ghost" type="submit">Calculate GST</button></form><p class="sub" data-gst-calc-result role="status"></p><h4>TDS calculator</h4><form data-tds-calc class="settings-grid"><label>Section<input name="section" maxlength="20" placeholder="e.g. 194C" required></label><label>Base amount ₹<input name="baseAmount" type="number" min="0" step="0.01" required></label><label>Rate %<input name="rate" type="number" min="0" max="100" step="0.001" required></label><label>Threshold ₹<input name="threshold" type="number" min="0" step="0.01" value="0"></label><label>Prior FY amount ₹<input name="priorFinancialYearAmount" type="number" min="0" step="0.01" value="0"></label><button class="btn ghost" type="submit">Calculate TDS</button></form><p class="sub" data-tds-calc-result role="status"></p><h4>Record a GST / TDS source document</h4><form data-tax-document class="settings-grid"><label>Document type<select name="documentType"><option value="sales_invoice">Sales invoice</option><option value="sales_credit_note">Sales credit note</option><option value="purchase_invoice">Purchase invoice</option><option value="purchase_debit_note">Purchase debit note</option><option value="tds_deduction">TDS deduction</option><option value="tds_deposit">TDS deposit</option></select></label><label>Date<input name="date" type="date" required></label><label>Counterparty<input name="counterpartyName" required maxlength="180"></label><label>Counterparty GSTIN<input name="counterpartyGstin" maxlength="15"></label><label>Document number<input name="documentNumber" required maxlength="80"></label><label>Tax period<input name="taxPeriod" required placeholder="YYYY-MM or YYYY-Q1"></label><label>Place of supply state<input name="placeOfSupplyState" maxlength="2" placeholder="29"></label><label>Supply type<select name="supplyType"><option value="intra_state">Intra-state</option><option value="inter_state">Inter-state</option><option value="export">Export</option><option value="exempt">Exempt</option><option value="nil_rated">Nil-rated</option></select></label><label>Taxable amount ₹<input name="taxableAmount" type="number" min="0" step="0.01" value="0"></label><label>CGST ₹<input name="cgstAmount" type="number" min="0" step="0.01" value="0"></label><label>SGST ₹<input name="sgstAmount" type="number" min="0" step="0.01" value="0"></label><label>IGST ₹<input name="igstAmount" type="number" min="0" step="0.01" value="0"></label><label>CESS ₹<input name="cessAmount" type="number" min="0" step="0.01" value="0"></label><label>TDS section<input name="tdsSection" maxlength="20" placeholder="e.g. 194C"></label><label>TDS rate %<input name="tdsRate" type="number" min="0" max="100" step="0.001"></label><label>TDS base ₹<input name="tdsBaseAmount" type="number" min="0" step="0.01"></label><label>TDS amount ₹<input name="tdsAmount" type="number" min="0" step="0.01"></label><button class="btn" type="submit">Save draft tax document</button></form><p class="sub" data-tax-document-status role="status"></p><div data-tax-documents></div><h4>Prepare statutory return draft</h4><form data-tax-return class="settings-grid"><label>Return type<select name="returnType"><option value="GSTR1">GSTR-1</option><option value="GSTR3B">GSTR-3B</option><option value="TDS">TDS quarterly draft</option></select></label><label>Tax period<input name="taxPeriod" required placeholder="GST: YYYY-MM · TDS: YYYY-Q1"></label><label>TDS form<select name="tdsForm"><option value="26Q">Form 26Q · Resident non-salary</option><option value="24Q">Form 24Q · Salary</option><option value="27Q">Form 27Q · Non-resident</option></select></label><button class="btn" type="submit">Prepare return draft</button></form><p class="sub" data-tax-return-status role="status"></p><pre data-tax-return-output style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:320px;overflow:auto"></pre><div data-tax-return-list></div>';
    panelMap['working-capital'].append(indiaTaxCard);
    const taxProfileStatus=indiaTaxCard.querySelector('[data-tax-profile-status]'),taxDocStatus=indiaTaxCard.querySelector('[data-tax-document-status]'),taxReturnStatus=indiaTaxCard.querySelector('[data-tax-return-status]'),taxReturnOutput=indiaTaxCard.querySelector('[data-tax-return-output]');
    async function refreshIndiaTax(){try{const [p,d,r]=await Promise.all([fetch('/api/tax/india/profile'),fetch('/api/tax/india/documents'),fetch('/api/tax/india/returns')]);const [pv,dv,rv]=await Promise.all([p.json(),d.json(),r.json()]);if(p.ok&&pv.profile){const form=indiaTaxCard.querySelector('[data-tax-profile]');Object.entries({gstin:pv.profile.gstin,legalName:pv.profile.legal_name,tan:pv.profile.tds_tan,gspProvider:pv.profile.gsp_provider,filingFrequency:pv.profile.filing_frequency}).forEach(([k,v])=>{if(v&&form.elements[k])form.elements[k].value=v})}const docs=indiaTaxCard.querySelector('[data-tax-documents]');docs.replaceChildren();(dv.documents||[]).forEach(doc=>{const row=document.createElement('div');row.className='company-activity-row';const label=document.createElement('span');label.textContent=doc.document_type+' · '+doc.document_number+' · '+doc.review_status;row.append(label);if(doc.review_status==='draft'){const b=document.createElement('button');b.type='button';b.className='btn ghost';b.textContent='Mark reviewed';b.addEventListener('click',async()=>{const q=await fetch('/api/tax/india/documents/'+encodeURIComponent(doc.id)+'/review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:'reviewed'})});const x=await q.json();if(!q.ok){taxDocStatus.textContent=x.error||'Review failed';return}await refreshIndiaTax()});row.append(b)}docs.append(row)});const list=indiaTaxCard.querySelector('[data-tax-return-list]');list.replaceChildren();(rv.returns||[]).forEach(item=>{const row=document.createElement('p');row.className='sub';row.textContent=item.return_type+' · '+item.tax_period+' · '+item.status;list.append(row)})}catch(e){taxProfileStatus.textContent='Tax records unavailable: '+e.message}}
    indiaTaxCard.querySelector('[data-gst-calc]').addEventListener('submit',async e=>{e.preventDefault();const r=await fetch('/api/tax/india/gst/calculate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))});const v=await r.json();indiaTaxCard.querySelector('[data-gst-calc-result]').textContent=r.ok?'CGST ₹'+(v.cgstMinor/100).toFixed(2)+' · SGST ₹'+(v.sgstMinor/100).toFixed(2)+' · IGST ₹'+(v.igstMinor/100).toFixed(2)+' · Total tax ₹'+(v.totalTaxMinor/100).toFixed(2):v.error||'GST calculation failed.'});
    indiaTaxCard.querySelector('[data-tds-calc]').addEventListener('submit',async e=>{e.preventDefault();const r=await fetch('/api/tax/india/tds/calculate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))});const v=await r.json();indiaTaxCard.querySelector('[data-tds-calc-result]').textContent=r.ok?'Eligible amount ₹'+v.eligibleAmount.toFixed(2)+' · TDS ₹'+v.tdsAmount.toFixed(2)+' · '+v.calculationBasis:v.error||'TDS calculation failed.'});
    indiaTaxCard.querySelector('[data-tax-profile]').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget;try{const r=await fetch('/api/tax/india/profile',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});const v=await r.json();if(!r.ok)throw new Error(v.error||'Tax profile save failed');taxProfileStatus.textContent='Tax profile saved. GST registration is not independently verified by this form.';}catch(err){taxProfileStatus.textContent=err.message}});
    indiaTaxCard.querySelector('[data-tax-document]').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget;try{const r=await fetch('/api/tax/india/documents',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});const v=await r.json();if(!r.ok)throw new Error(v.error||'Tax document save failed');taxDocStatus.textContent='Saved as draft. Review it against the source document before including it in a return.';form.reset();await refreshIndiaTax()}catch(err){taxDocStatus.textContent=err.message}});
    indiaTaxCard.querySelector('[data-tax-return]').addEventListener('submit',async e=>{e.preventDefault();const button=e.currentTarget.querySelector('button[type="submit"]');button.disabled=true;try{const r=await fetch('/api/tax/india/returns/prepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))});const v=await r.json();if(!r.ok)throw new Error(v.error||'Return draft preparation failed');taxReturnStatus.textContent='Draft prepared · '+v.status+'. This is not a filed return.';taxReturnOutput.textContent=JSON.stringify(v.payload,null,2);await refreshIndiaTax()}catch(err){taxReturnStatus.textContent=err.message}finally{button.disabled=false}});
    refreshIndiaTax();

    async function refreshLedgerWorkingCapital(){
      const status=ledgerWorkingCapital.querySelector('[data-ledger-wc-status]');
      const totals=ledgerWorkingCapital.querySelector('[data-ledger-wc-totals]');
      const taxTotals=ledgerWorkingCapital.querySelector('[data-ledger-wc-tax]');
      const tables=ledgerWorkingCapital.querySelector('[data-ledger-wc-tables]');
      const refresh=ledgerWorkingCapital.querySelector('[data-ledger-wc-refresh]');
      refresh.disabled=true;status.textContent='Loading server-posted receivables, payables and tax balances…';totals.replaceChildren();taxTotals.replaceChildren();tables.replaceChildren();
      try{
        const response=await fetch('/api/finance/reports?asOf='+encodeURIComponent(new Date().toISOString().slice(0,10)),{headers:{Accept:'application/json'}});
        const payload=await response.json();if(!response.ok)throw new Error(payload.error||'Ledger working capital is unavailable.');
        const report=payload.report,exponent=new Intl.NumberFormat('en',{style:'currency',currency:report.currency||'INR'}).resolvedOptions().maximumFractionDigits;
        const money=value=>new Intl.NumberFormat(undefined,{style:'currency',currency:report.currency||'INR'}).format(Number(value||0)/(10**exponent));
        const tax=report.taxSummary||{};
        [['GST input credits',tax.gstInputCreditMinor],['GST output liabilities',tax.gstOutputLiabilityMinor],['Net GST payable',tax.netGstPayableMinor],['TDS receivable',tax.tdsReceivableMinor],['TDS payable',tax.tdsPayableMinor],['Other tax liabilities',tax.otherTaxLiabilityMinor],['Net tax position',tax.netTaxPositionMinor]].forEach(([label,value])=>{const card=document.createElement('div');card.className='company-stat';const name=document.createElement('span');name.textContent=label;const amount=document.createElement('b');amount.textContent=money(value);card.append(name,amount);taxTotals.append(card)});
        [['Outstanding receivables',report.workingCapital.receivablesMinor],['Outstanding payables',report.workingCapital.payablesMinor]].forEach(([label,value])=>{
          const card=document.createElement('div');card.className='company-stat';const name=document.createElement('span');name.textContent=label;const amount=document.createElement('b');amount.textContent=money(value);card.append(name,amount);totals.append(card);
        });
        [['Customer invoices',report.workingCapital.receivables,'invoiceDate'],['Supplier bills',report.workingCapital.payables,'billDate']].forEach(([label,rows,dateKey])=>{
          const heading=document.createElement('h4');heading.textContent=label;tables.append(heading);
          const table=document.createElement('table'),head=document.createElement('thead'),headRow=document.createElement('tr');
          ['Party','Reference','Date','Outstanding'].forEach(text=>{const th=document.createElement('th');th.textContent=text;headRow.append(th)});head.append(headRow);table.append(head);
          const body=document.createElement('tbody');
          rows.forEach(item=>{const row=document.createElement('tr');[item.party,item.reference,item[dateKey],money(item.outstandingMinor)].forEach(value=>{const cell=document.createElement('td');cell.textContent=value==null?'':String(value);row.append(cell)});body.append(row)});
          if(!rows.length){const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=4;cell.textContent='No outstanding ledger entries.';row.append(cell);body.append(row)}
          table.append(body);tables.append(table);
        });
        status.textContent='Source: server-posted ledger · as of '+report.period.asOf+' · '+report.currency+'.';
      }catch(error){status.textContent='Ledger working-capital data unavailable: '+error.message}
      finally{refresh.disabled=false}
    }
    ledgerWorkingCapital.querySelector('[data-ledger-wc-refresh]').addEventListener('click',refreshLedgerWorkingCapital);
    refreshLedgerWorkingCapital();
    panelMap.intelligence.append(intro('Intelligence','AI-powered insights, explanations and business signals for your Finance workspace.'));
    if(insightsCard)panelMap.intelligence.append(insightsCard);if(ai)panelMap.intelligence.append(ai);
    panelMap.activity.append(intro('Activity & audit trail','Review actions recorded in this workspace.'));
    const impactInbox=document.createElement('section');impactInbox.id='finance-impact-inbox';impactInbox.className='finance-user-recent-activity';impactInbox.style.marginBottom='16px';
    const impactHead=document.createElement('div');impactHead.className='finance-user-activity-head';
    const impactCopy=document.createElement('div'),impactTitle=document.createElement('h3'),impactNote=document.createElement('p');
    impactTitle.textContent='Business impact inbox';impactNote.textContent='Sales and Workforce changes that may affect financial forecasts and business capacity. These are signals, not posted cash.';
    impactCopy.append(impactTitle,impactNote);const impactRefresh=document.createElement('button');impactRefresh.id='finance-impact-refresh';impactRefresh.type='button';impactRefresh.textContent='Refresh';impactHead.append(impactCopy,impactRefresh);
    const impactList=document.createElement('div');impactList.id='finance-impact-events';impactList.className='finance-user-activity-list';impactList.setAttribute('aria-live','polite');impactInbox.append(impactHead,impactList);panelMap.activity.append(impactInbox);
    async function refreshFinanceImpactInbox(){
      impactRefresh.disabled=true;impactList.textContent='Loading cross-department business events…';
      try{
        const response=await fetch('/api/departments/finance/business-events?limit=100',{headers:{Accept:'application/json'}}),data=await response.json();
        if(!response.ok)throw new Error(data.error||'Business impact inbox is unavailable.');
        impactList.replaceChildren();const events=data.events||[];
        if(!events.length){impactList.textContent='No pending Sales or Workforce changes.';return}
        events.forEach(event=>{
          const payload=event.payload_json&&typeof event.payload_json==='object'?event.payload_json:{};
          const row=document.createElement('div');row.className='finance-user-activity-row';
          const marker=document.createElement('span');marker.className='finance-user-activity-marker is-edit';marker.textContent='↔';marker.setAttribute('aria-hidden','true');
          const detail=document.createElement('div');detail.className='finance-user-activity-detail';
          const title=document.createElement('strong');title.textContent=String(event.event_type||'Business event').replace(/_/g,' ').replace(/\./g,' · ');
          const facts=[payload.name,payload.customer,payload.stage,payload.amountMinor!=null?moneyMinor(payload.amountMinor,payload.currency||'INR'):null,payload.expectedCloseDate,payload.fullName,payload.employeeId,payload.jobTitle,payload.department,payload.employmentType,payload.status,payload.leaveType,payload.startDate&&payload.endDate?payload.startDate+' to '+payload.endDate:null].filter(Boolean);
          const summary=document.createElement('span');summary.textContent=facts.join(' · ')||'A department record changed. Review the source department for details.';
          const ack=document.createElement('button');ack.type='button';ack.className='btn ghost';ack.textContent='Acknowledge review';ack.style.marginTop='6px';
          ack.addEventListener('click',async()=>{ack.disabled=true;try{const result=await fetch('/api/departments/finance/business-events/'+encodeURIComponent(event.id)+'/acknowledge',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}),body=await result.json();if(!result.ok)throw new Error(body.error||'Could not acknowledge event.');await refreshFinanceImpactInbox()}catch(error){summary.textContent=error.message;ack.disabled=false}});
          detail.append(title,summary,ack);const when=document.createElement('time');when.textContent=event.created_at?new Date(event.created_at).toLocaleString():'';row.append(marker,detail,when);impactList.append(row);
        });
      }catch(error){impactList.textContent='Business impact inbox unavailable: '+error.message}
      finally{impactRefresh.disabled=false}
    }
    impactRefresh.addEventListener('click',refreshFinanceImpactInbox);
    if(activity)panelMap.activity.append(activity);
    function selectTab(key,options){
      const targetButton=byId('finance-tab-'+key);
      if(!panelMap[key]||(targetButton&&targetButton.hidden))return;
      Object.entries(panelMap).forEach(([tabKey,panel])=>{const active=tabKey===key,button=byId('finance-tab-'+tabKey);if(button){button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;}panel.hidden=!active;});
      if(key==='invoices'||key==='banking')setEntryMode(key==='invoices'?'invoices':'transactions');
      if(key==='activity')refreshFinanceImpactInbox();
      if(!(options&&options.keepScroll))window.scrollTo({top:Math.max(0,nav.getBoundingClientRect().top+window.scrollY-8),behavior:'smooth'});
      try{sessionStorage.setItem('aurex-finance-active-tab',key)}catch(error){}
    }
    window.aurexSelectFinanceTab=selectTab;
    window.dispatchEvent(new Event('aurex:finance-ready'));
    
    nav.addEventListener('keydown',event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;const buttons=Array.from(nav.querySelectorAll('[role=tab]'));const current=buttons.indexOf(document.activeElement);let next=current;
      if(event.key==='Home')next=0;else if(event.key==='End')next=buttons.length-1;else next=(current+(event.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;
      event.preventDefault();buttons[next].focus();selectTab(buttons[next].dataset.financeTab,{keepScroll:true});
    });
    document.querySelectorAll('.sidebar-nav [data-view]').forEach(button=>button.addEventListener('click',()=>{
      const view=button.dataset.view;if(view==='today')selectTab('overview');else if(view==='activity')selectTab('activity');
    }));
    selectTab('overview',{keepScroll:true});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();