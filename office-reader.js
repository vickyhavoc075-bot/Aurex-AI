import readXlsxFile from 'read-excel-file/node';
import mammoth from 'mammoth';
function cellText(value){
 if(value==null)return '';
 if(value instanceof Date)return value.toISOString().slice(0,10);
 if(typeof value==='object'){
  if(Array.isArray(value.richText))return value.richText.map(x=>x.text||'').join('');
  if(value.text)return String(value.text);
  if(value.result!=null)return String(value.result);
  return JSON.stringify(value);
 }
 return String(value);
}
function assertXlsx(buffer,mimeType){
 if(!Buffer.isBuffer(buffer)||!buffer.length)throw new Error('Office document is empty.');
 if(mimeType!=='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')throw new Error('A valid XLSX workbook is required.');
 if(buffer.subarray(0,2).toString()!=='PK')throw new Error('Office file signature is invalid.');
 if(buffer.length>5*1024*1024)throw new Error('Excel workbooks must be 5 MB or smaller.');
}
function csvToText(buffer){
 const value=buffer.toString('utf8').replace(/^\uFEFF/,'');
 if(value.includes('\u0000'))throw new Error('CSV file contains binary data.');
 return value.split(/\r?\n/).slice(0,10001).map(x=>x.slice(0,4000)).join('\n').slice(0,120000);
}
export async function listOfficeSheets(buffer,mimeType){
 assertXlsx(buffer,mimeType);
 const workbook=await readXlsxFile(buffer,{getSheets:true});
 const names=Array.isArray(workbook?.sheets)?workbook.sheets.map(sheet=>sheet.name):[];
 if(!names.length)throw new Error('No readable worksheets were found in this Excel workbook.');
 if(names.length>100)throw new Error('Excel workbooks can contain at most 100 worksheets for migration.');
 return names.map((name,index)=>({name:String(name).slice(0,120),index}));
}
export async function extractOfficeRows(buffer,mimeType,sheetName){
 const sheets=await listOfficeSheets(buffer,mimeType);
 const selected=String(sheetName??'');
 if(!selected)throw new Error('Choose a worksheet to import.');
 if(!sheets.some(sheet=>sheet.name===selected))throw new Error('The selected worksheet does not exist in this workbook.');
 const rows=await readXlsxFile(buffer,{sheet:selected});
 if(!Array.isArray(rows)||rows.length<2)throw new Error('The selected worksheet must contain a header row and at least one data row.');
 if(rows.length>5001)throw new Error('A single import can contain at most 5,000 data rows.');
 const headers=rows[0].map((value,index)=>cellText(value).trim()||'column_'+(index+1));
 if(headers.length>60)throw new Error('Excel worksheets can contain at most 60 columns.');
 const normalized=headers.map(value=>value.toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ').trim());
 if(new Set(normalized).size!==headers.length)throw new Error('Excel worksheet contains duplicate column headings. Rename duplicate headings and upload again.');
 const data=rows.slice(1).filter(row=>Array.isArray(row)&&row.some(value=>cellText(value).trim())).map(row=>Object.fromEntries(headers.map((header,index)=>[header,cellText(row[index]).trim()])));
 if(!data.length)throw new Error('No readable data rows were found in the selected worksheet.');
 return {sheet:selected,headers,rows:data,formulaWarning:'Formula cells are not recalculated by this reader. Verify formula-derived values in spreadsheet software before relying on them.'};
}
export async function extractOfficeText(buffer,mimeType){
 if(!Buffer.isBuffer(buffer)||!buffer.length)throw new Error('Office document is empty.');
 if(!['text/csv','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'].includes(mimeType))throw new Error('Supported office formats are CSV, XLSX, and DOCX.');
 if(mimeType==='text/csv')return csvToText(buffer);
 if(mimeType==='application/vnd.openxmlformats-officedocument.wordprocessingml.document'){
  if(buffer.subarray(0,2).toString()!=='PK')throw new Error('Office file signature is invalid.');
  const result=await mammoth.extractRawText({buffer}),value=String(result.value||'').trim();
  if(!value)throw new Error('No readable text was found in this Word document.');
  return value.slice(0,120000);
 }
 const sheets=await listOfficeSheets(buffer,mimeType),rows=[];
 for(const sheet of sheets){
  const result=await extractOfficeRows(buffer,mimeType,sheet.name);
  rows.push('SHEET: '+sheet.name);
  result.rows.forEach((row,index)=>rows.push('ROW '+(index+2)+': '+result.headers.map(header=>row[header]||'').join(' | ')));
 }
 const value=rows.join('\n').trim();if(!value)throw new Error('No readable rows were found in this Excel workbook.');
 return (value+'\nNOTE: Formula cells are not recalculated by this reader. Verify formula-derived values in spreadsheet software before relying on them.').slice(0,120000);
}
