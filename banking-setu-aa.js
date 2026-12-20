const BASES={sandbox:'https://fiu-sandbox.setu.co',production:'https://fiu.setu.co'};
export function setuAaConfig(env=process.env){
  const environment=String(env.SETU_AA_ENV||'sandbox');
  return {environment,baseUrl:String(env.SETU_AA_BASE_URL||BASES[environment]||'').replace(/\/$/,''),token:String(env.SETU_AA_ACCESS_TOKEN||''),productId:String(env.SETU_AA_PRODUCT_INSTANCE_ID||''),configured:Boolean(env.SETU_AA_ACCESS_TOKEN&&env.SETU_AA_PRODUCT_INSTANCE_ID)};
}
export async function setuAaRequest(path,{method='GET',body,fetchImpl=fetch,env=process.env}={}){
  const c=setuAaConfig(env);
  if(!c.configured)throw Object.assign(new Error('Setu AA credentials are not configured. Add SETU_AA_ACCESS_TOKEN and SETU_AA_PRODUCT_INSTANCE_ID.'),{status:503});
  if(!path.startsWith('/v2/'))throw new Error('Unsupported Setu API path.');
  const response=await fetchImpl(c.baseUrl+path,{method,headers:{'Content-Type':'application/json','Authorization':'Bearer '+c.token,'x-product-instance-id':c.productId},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw Object.assign(new Error(data.errorMsg||data.message||'Setu AA request failed.'),{status:response.status>=500?502:400,providerCode:data.errorCode||null});
  return data;
}
export function buildBankConsent({mobile,from,to}){
  const phone=String(mobile||'').trim();
  const start=new Date(from),end=new Date(to);
  if(!/^\d{10}$/.test(phone))throw new Error('Enter the account holder mobile number in 10-digit format.');
  if(!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||start>=end||end>Date.now()+86400000)throw new Error('Enter a valid bank-data date range.');
  if(end-start>365*24*60*60*1000)throw new Error('A single consent request may cover at most 12 months.');
  return {consentDuration:{unit:'MONTH',value:'1'},vua:phone,dataRange:{from:start.toISOString(),to:end.toISOString()},context:[],additionalParams:{tags:['BUSINEST_FINANCE']}};
}
