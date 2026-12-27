/**
 * Reading and writing simple spreadsheets: CSV (no package) and Excel (exceljs).
 * Both return rows as { column_name: "text" } objects, with column names
 * lowercased and spaces turned into underscores ("Full Name" -> "full_name").
 */
import * as ExcelJS from 'exceljs';
import { assertUnpacksSmall } from './unpacked';

export type SheetRow = Record<string, string>;

const normaliseHeader = (h: string) => h.trim().toLowerCase().replace(/\s+/g, '_');

/** Turns header + value arrays into row objects, dropping completely empty lines. */
function toRows(lines: string[][]): { headers: string[]; rows: SheetRow[] } {
  const [header = [], ...body] = lines;
  const headers = header.map(normaliseHeader);
  const rows = body
    .filter((cells) => cells.some((c) => c.trim() !== ''))
    .map((cells) => Object.fromEntries(headers.map((h, i) => [h, (cells[i] ?? '').trim()])));
  return { headers, rows };
}

// ----------------------------------------------------------------------- CSV

/**
 * Small CSV reader: commas, "quoted, values", "" for a quote inside quotes,
 * and \n or \r\n line endings. Strips the Excel byte-order mark.
 */
export function parseCsv(text: string) {
  const lines: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  text = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); lines.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); lines.push(row); }
  return toRows(lines);
}

/** Quotes a value only when it needs it. Also stops spreadsheet formula injection ("=..."). */
function csvValue(value: string): string {
  let v = value ?? '';
  if (/^[=+\-@\t\r\n]/.test(v) && !/^-\d+(\.\d+)?$/.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function writeCsv(headers: string[], rows: SheetRow[]): Buffer {
  const lines = [headers.join(','), ...rows.map((r) => headers.map((h) => csvValue(r[h] ?? '')).join(','))];
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8'); // BOM so Excel opens it as UTF-8
}

// --------------------------------------------------------------------- Excel

export async function parseXlsx(buffer: Buffer) {
  assertUnpacksSmall(buffer);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = workbook.worksheets[0];
  const lines: string[][] = [];
  sheet?.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    for (let c = 1; c <= sheet.columnCount; c++) {
      const cell = row.getCell(c);
      // Excel date cells come back as dates: keep them as YYYY-MM-DD, not "Mon Jan 15 2028...".
      cells.push(cell.value instanceof Date ? cell.value.toISOString().slice(0, 10) : (cell.text ?? ''));
    }
    lines.push(cells);
  });
  return toRows(lines);
}

export async function writeXlsx(headers: string[], rows: SheetRow[], sheetName = 'Sheet1', numbers: string[] = []): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  sheet.columns = headers.map((h) => ({ header: h, key: h, width: Math.max(14, h.length + 4) }));
  sheet.getRow(1).font = { bold: true };
  // Figures as real numbers, so Excel can add them up.
  rows.forEach((r) => sheet.addRow(numbers.length ? { ...r, ...Object.fromEntries(numbers.map((h) => [h, r[h] === '' || r[h] == null ? null : Number(r[h])])) } : r));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
