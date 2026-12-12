export function readPreviewAccessConfig({nodeEnv=process.env.NODE_ENV,hosted=Boolean(process.env.RENDER_SERVICE_ID),username=process.env.AUREX_ACCESS_USERNAME||'',password=process.env.AUREX_ACCESS_PASSWORD||''}={}) {
  const hasUsername=Boolean(username),hasPassword=Boolean(password);
  if(hasUsername!==hasPassword) throw new Error('Set both AUREX_ACCESS_USERNAME and AUREX_ACCESS_PASSWORD.');
  if((nodeEnv==='production'||hosted)&&!hasUsername) throw new Error('Production requires AUREX_ACCESS_USERNAME and AUREX_ACCESS_PASSWORD to protect the AUREX preview.');
  if((nodeEnv==='production'||hosted)&&String(password).length<24) throw new Error('AUREX_ACCESS_PASSWORD must contain at least 24 characters in production.');
  if(String(username).length>128||String(password).length>256) throw new Error('AUREX preview access credentials exceed the supported length.');
  return {accessUsername:String(username),accessPassword:String(password),accessGateEnabled:hasUsername&&hasPassword};
}
