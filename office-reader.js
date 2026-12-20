import readXlsxFile, { readSheetNames } from 'read-excel-file/node';
import mammoth from 'mammoth';

function cellText(value) {
  if (value == null) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) return value.richText.map(item => item.text || '').join('');
    if (value.text) return String(value.text);
    if (value.result != null) return String(value.result);
    return JSON.stringify(value);
  }
  return String(value);
}

function csvToText(buffer) {
  const value = buffer.toString('utf8').replace(/^\uFEFF/, '');
  if (value.includes('\u0000')) throw new Error('CSV file contains binary data.');
  return value.split(/\r?\n/).slice(0, 10001).map(line => line.slice(0, 4000)).join('\n').slice(0, 120000);
}

export async function extractOfficeText(buffer, mimeType) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Office document is empty.');
  if (mimeType === 'text/csv') return csvToText(buffer);
  if (!['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(mimeType)) {
    throw new Error('Supported office formats are XLSX, DOCX and CSV. Legacy XLS and DOC files are not supported.');
  }
  if (buffer.subarray(0, 2).toString() !== 'PK') throw new Error('Office file signature is invalid.');

  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    const result = await mammoth.extractRawText({ buffer });
    const value = String(result.value || '').trim();
    if (!value) throw new Error('No readable text was found in this Word document.');
    return value.slice(0, 120000);
  }

  // readXlsxFile(buffer) returns rows for a single worksheet, not a sheet collection.
  // Enumerate names first and read each sheet explicitly so multi-sheet workbooks are not silently empty.
  const sheetNames = await readSheetNames(buffer);
  if (!Array.isArray(sheetNames) || !sheetNames.length) throw new Error('No readable worksheets were found in this Excel workbook.');
  const rows = [];
  for (const sheetName of sheetNames) {
    rows.push('SHEET: ' + String(sheetName || 'Worksheet').slice(0, 120));
    const sheetRows = await readXlsxFile(buffer, { sheet: sheetName });
    if (!Array.isArray(sheetRows)) continue;
    sheetRows.forEach((row, index) => {
      if (!Array.isArray(row)) return;
      const values = row.map(cellText);
      if (values.some(Boolean)) rows.push('ROW ' + (index + 1) + ': ' + values.join(' | '));
    });
  }
  const value = rows.join('\n').trim();
  if (!value || !rows.some(line => line.startsWith('ROW '))) throw new Error('No readable rows were found in this Excel workbook.');
  return (value + '\nNOTE: Formula cells are not recalculated by this reader. Verify formula-derived values in spreadsheet software before relying on them.').slice(0, 120000);
}
