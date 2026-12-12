import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {extractOfficeText} from '../office-reader.js';

test('CSV reader preserves bank statement row values',async()=>{
 const text=await extractOfficeText(Buffer.from('Date,Description,Amount\n2026-01-02,Customer receipt,1250.50\n'),'text/csv');
 assert.match(text,/Customer receipt/);assert.match(text,/1250.50/);
});
test('XLSX reader extracts all non-empty workbook rows',async()=>{
 const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('Bank');
 sheet.addRow(['Date','Description','Amount']);sheet.addRow(['2026-01-02','Supplier payment',-500]);
 const buffer=Buffer.from(await workbook.xlsx.writeBuffer());
 const text=await extractOfficeText(buffer,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
 assert.match(text,/Bank/);assert.match(text,/Supplier payment/);assert.match(text,/-500/);
});
test('unsupported legacy office files fail explicitly',async()=>{
 await assert.rejects(()=>extractOfficeText(Buffer.from('old file'),'application/msword'),/Supported office formats/);
});
test('empty office documents are rejected',async()=>{
 await assert.rejects(()=>extractOfficeText(Buffer.alloc(0),'text/csv'),/empty/);
});
