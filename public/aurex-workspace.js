(function(){
 const overlay=document.getElementById('department-overlay'),command=document.getElementById('command-overlay'),finance=document.getElementById('select-finance'),search=document.getElementById('command-search'),results=document.getElementById('command-results');
 if(!overlay||!command)return;
 const routes=[{name:'Today dashboard',keys:'home dashboard overview',target:'today'},{name:'Finance department',keys:'finance invoices bills banking',target:'finance'},{name:'AUREX Intelligence',keys:'insights monitoring intelligence',target:'intelligence'},{name:'Approvals & document review',keys:'approvals review documents',target:'approvals'},{name:'Reports & exports',keys:'reports export',target:'reports'},{name:'Settings',keys:'settings preferences',target:'settings'}];
 function closeCommand(){command.classList.remove('open')}
 function openCommand(){command.classList.add('open');search.value='';draw('');setTimeout(()=>search.focus(),20)}
 function draw(q){const a=routes.filter(r=>(r.name+' '+r.keys).toLowerCase().includes(q.toLowerCase()));results.innerHTML=a.map(r=>'<button type="button" data-target="'+r.target+'">⌁ &nbsp; '+r.name+'</button>').join('')||'<div class="command-hint">No matching page or action found.</div>';results.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>go(b.dataset.target)))}
 function go(t){if(t!=='reports'&&!document.getElementById('reports-panel')?.hidden)document.getElementById('reports-back')?.click();if(t!=='settings'&&!document.getElementById('settings-panel')?.hidden)document.getElementById('settings-back')?.click();closeCommand();document.querySelectorAll('.sidebar-nav button').forEach(b=>b.classList.toggle('active',b.dataset.view===t));if(t==='departments'){overlay.classList.add('open');return}if(t==='command'){openCommand();return}if(t==='settings'){document.getElementById('settings-open')?.click();return}if(t==='reports'){document.getElementById('reports-open')?.click();return}const el=t==='today'?document.getElementById('kpis'):t==='intelligence'?document.getElementById('aurex-ai'):t==='approvals'?document.getElementById('ocr-review'):document.getElementById('transaction-center');if(el)el.scrollIntoView({behavior:'smooth',block:'start'})}
 document.querySelectorAll('.sidebar-nav button').forEach(b=>b.addEventListener('click',()=>go(b.dataset.view)));
 document.getElementById('sidebar-settings')?.addEventListener('click',()=>go('settings'));
 finance?.addEventListener('click',()=>{overlay.classList.remove('open');go('finance')});
 document.getElementById('demo-continue')?.addEventListener('click',()=>overlay.classList.add('open'));
 try{if(sessionStorage.getItem('aurex-demo-employee-entry')==='1'&&!document.body.classList.contains('demo-locked'))overlay.classList.add('open')}catch(e){}
 search?.addEventListener('input',()=>draw(search.value));
 document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();openCommand()}if(e.key==='Escape'){closeCommand();overlay.classList.remove('open')}if(command.classList.contains('open')&&e.key==='Enter'){const b=results.querySelector('button');if(b)b.click()}});
 command.addEventListener('click',e=>{if(e.target===command)closeCommand()});overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.classList.remove('open')});
})();
(function(){
 const c=document.getElementById('globe');if(!c||!c.getContext)return;const g=c.getContext('2d'),dpr=Math.min(2,devicePixelRatio||1),pts=[],palette=['#38bdf8','#6366f1','#a855f7','#ec4899','#f59e0b','#14b8a6'];let W=0,H=0,R=0,cx=0,cy=0;
 for(let i=0;i<1100;i++){const y=1-2*(i+.5)/1100,r=Math.sqrt(1-y*y),a=i*2.39996;pts.push({x:Math.cos(a)*r,y,z:Math.sin(a)*r})}
 function resize(){W=innerWidth;H=innerHeight;c.width=W*dpr;c.height=H*dpr;g.setTransform(dpr,0,0,dpr,0,0);R=Math.min(470,Math.max(220,Math.min(W,H)*.48));cx=W>820?W*.61:W*.5;cy=H*.52}
 function draw(t){g.clearRect(0,0,W,H);const a=t*.000035+.8,ca=Math.cos(a),sa=Math.sin(a);g.beginPath();g.arc(cx,cy,R,0,Math.PI*2);g.strokeStyle='rgba(56,189,248,.24)';g.lineWidth=1;g.stroke();for(let i=0;i<pts.length;i++){const p=pts[i],x=p.x*ca+p.z*sa,z=-p.x*sa+p.z*ca;if(z<-.08)continue;const px=cx+x*R,py=cy-p.y*R;g.fillStyle=z>.6?'rgba(125,211,252,.62)':'rgba(56,189,248,.2)';const s=z>.65?1.8:1.1;g.fillRect(px,py,s,s)}
 const nodes=[[-.78,-.22],[.04,-.1],[.48,.18],[.82,-.34],[-.22,.56],[.34,-.62]];
 nodes.forEach((p,i)=>{const ang=t*.000035+.8,xx=p[0]*Math.cos(ang)+p[1]*Math.sin(ang),zz=-p[0]*Math.sin(ang)+p[1]*Math.cos(ang);if(zz<-.2)return;const x=cx+xx*R,y=cy-p[1]*R;g.beginPath();g.arc(x,y,2.5,0,Math.PI*2);g.fillStyle=palette[i];g.fill();g.beginPath();g.arc(x,y,7+(Math.sin(t*.002+i)+1)*3,0,Math.PI*2);g.strokeStyle=palette[i]+'66';g.stroke()});
 for(let i=0;i<nodes.length-1;i++){const p=nodes[i],q=nodes[i+1];g.beginPath();g.moveTo(cx+p[0]*R,cy-p[1]*R);g.quadraticCurveTo(cx+(p[0]+q[0])*.5*R,cy-(p[1]+q[1])*.5*R-R*.12,cx+q[0]*R,cy-q[1]*R);g.strokeStyle=palette[i]+'55';g.lineWidth=1;g.stroke()}
 }
 let reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;function loop(t){draw(t);if(!reduced)requestAnimationFrame(loop)}resize();addEventListener('resize',resize);if(reduced)draw(0);else requestAnimationFrame(loop);
})();