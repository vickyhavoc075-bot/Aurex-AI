const SCHEMAS={
  sales_leads:{department:'sales',fields:['full_name','company_name','email','phone','source','status','owner_email','notes'],required:['full_name','company_name'],maxLength:{full_name:160,company_name:180,email:180,phone:60,source:80,status:24,owner_email:180,notes:4000}},
  sales_accounts:{department:'sales',fields:['name','industry','website','billing_email','phone','owner_email','status','notes'],required:['name'],maxLength:{name:180,industry:120,website:500,billing_email:180,phone:60,owner_email:180,status:24,notes:4000}},
  hr_employees:{department:'workforce',fields:['full_name','work_email','job_title','department','manager_email','employment_type','status','start_date'],required:['full_name','work_email','job_title','department'],maxLength:{full_name:180,work_email:180,job_title:160,department:120,manager_email:180,employment_type:20,status:20,start_date:10}}
};
const HEADER_ALIASES={
  full_name:['full name','name','employee name','contact name','lead name'],
  company_name:['company','company name','organization','organisation','account name'],
  email:['email','email address','contact email'],
  work_email:['work email','employee email','email','email address'],
  job_title:['job title','title','designation','role'],
  department:['department','team','function'],
  manager_email:['manager email','reporting manager email'],
  employment_type:['employment type','type'],
  start_date:['start date','joining date','hire date'],
  phone:['phone','mobile','telephone'],
  source:['source','lead source'],
  status:['status','stage'],
  owner_email:['owner email','assigned to','owner'],
  notes:['notes','description','comments'],
  name:['name','account name','company name'],
  industry:['industry','sector'],
  website:['website','url','domain'],
  billing_email:['billing email','accounts email']
};
const norm=value=>String(value??'').trim().toLowerCase().replace(/[_-]+/g,' ').replace(/\\s+/g,' ');
export function parseCsv(text){
  const input=String(text??'').replace(/^\\uFEFF/,'');
  if(!input.trim())throw new Error('The CSV file is empty.');
  if(input.length>2_000_000)throw new Error('CSV files must be 2 MB or smaller.');
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<input.length;i++){
    const ch=input[i];
    if(quoted){if(ch==='"'&&input[i+1]==='"'){cell+='"';i++;}else if(ch==='"')quoted=false;else cell+=ch;continue;}
    if(ch==='"'&&cell===''){quoted=true;continue;}
    if(ch===','){row.push(cell);cell='';continue;}
    if(ch==='\\n'||ch==='\\r'){if(ch==='\\r'&&input[i+1]==='\\n')i++;row.push(cell);cell='';if(row.some(v=>String(v).trim()!==''))rows.push(row);row=[];continue;}
    cell+=ch;
  }
  if(quoted)throw new Error('CSV contains an unclosed quoted field.');
  row.push(cell);if(row.some(v=>String(v).trim()!==''))rows.push(row);
  if(rows.length<2)throw new Error('CSV must contain a header row and at least one data row.');
  if(rows.length>5001)throw new Error('A single import can contain at most 5,000 data rows.');
  const headers=rows[0].map((h,i)=>String(h).trim()||'column_'+(i+1));
  if(rows.slice(1).some(values=>values.length>headers.length))throw new Error('A data row contains more values than the header row.');
  if(headers.length>60)throw new Error('CSV can contain at most 60 columns.');
  if(new Set(headers.map(norm)).size!==headers.length)throw new Error('CSV contains duplicate column headings. Rename duplicate headings and upload again.');
  return rows.slice(1).map((values,index)=>Object.fromEntries(headers.map((header,i)=>[header,String(values[i]??'').trim()])));
}
export function suggestMapping(headers,entityType){
  const schema=SCHEMAS[entityType];if(!schema)throw new Error('Choose a supported import type.');
  const normalized=headers.map(header=>({header,key:norm(header)}));
  return Object.fromEntries(schema.fields.map(field=>{
    const aliases=HEADER_ALIASES[field]||[field.replaceAll('_',' ')];
    const match=normalized.find(item=>aliases.includes(item.key)||item.key===norm(field));
    return [field,match?.header||''];
  }));
}
export function validateMigrationRow(row,entityType){
  const schema=SCHEMAS[entityType];if(!schema)throw new Error('Unsupported import type.');
  const clean={};const errors=[];
  for(const field of schema.fields){
    const value=String(row?.[field]??'').trim();
    if(schema.required.includes(field)&&!value)errors.push(field+' is required');
    if(value.length>(schema.maxLength[field]||500))errors.push(field+' exceeds '+schema.maxLength[field]+' characters');
    clean[field]=value||null;
  }
  const emailFields=entityType==='hr_employees'?['work_email','manager_email']:entityType==='sales_accounts'?['billing_email','owner_email']:['email','owner_email'];
  for(const field of emailFields)if(clean[field]&&!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(clean[field]))errors.push(field+' must be a valid email');
  if(entityType==='hr_employees'){
    if(clean.employment_type&&!['full_time','part_time','contract'].includes(clean.employment_type))errors.push('employment_type must be full_time, part_time or contract');
    if(clean.status&&!['active','on_leave','inactive'].includes(clean.status))errors.push('status must be active, on_leave or inactive');
    if(clean.start_date){const date=clean.start_date;const valid=/^\\d{4}-\\d{2}-\\d{2}$/.test(date)&&!Number.isNaN(Date.parse(date+'T00:00:00Z'))&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date;if(!valid)errors.push('start_date must be a real date in YYYY-MM-DD format');}
  }
  if(entityType==='sales_leads'&&clean.status&&!['new','contacted','qualified','disqualified','converted'].includes(clean.status))errors.push('status must be new, contacted, qualified, disqualified or converted');
  if(entityType==='sales_accounts'&&clean.status&&!['prospect','customer','inactive'].includes(clean.status))errors.push('status must be prospect, customer or inactive');
  return {data:clean,errors};
}
export function migrationSchema(entityType){return SCHEMAS[entityType]||null;}
