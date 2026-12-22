import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';

const NAVY = 'FF102A43';
const NAVY_MID = 'FF1E4E79';
const ORANGE = 'FFF07832';
const CREAM = 'FFF8F7F2';
const ZEBRA = 'FFF4F7FA';
const WHITE = 'FFFFFFFF';
const BORDER_COLOR = 'FFCBD5E1';
const HEADER_BORDER = 'FF244566';

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: BORDER_COLOR } },
  left: { style: 'thin', color: { argb: BORDER_COLOR } },
  bottom: { style: 'thin', color: { argb: BORDER_COLOR } },
  right: { style: 'thin', color: { argb: BORDER_COLOR } },
};

const HEADER_BORDERS: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: HEADER_BORDER } },
  left: { style: 'thin', color: { argb: HEADER_BORDER } },
  bottom: { style: 'medium', color: { argb: ORANGE } },
  right: { style: 'thin', color: { argb: HEADER_BORDER } },
};

const TEXT_CODE_RE = /^(dni|codigo|código|cod|lote)/i;
const INDEX_RE = /^(n\.?º|n°|edad|semana|hoja|registro|act\.)/i;
const PCT_RE = /(%|porcentaje)/i;

function colIndexToLetter(colIndex: number): string {
  let n = colIndex;
  let letter = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter;
}

function getSemanticStyle(header: string, value: unknown): { fill: string; color: string; bold?: boolean } | null {
  const h = header.toLowerCase();
  const s = String(value ?? '').toUpperCase().trim();
  if (!s) return null;

  if (h.includes('semáforo') || h.includes('semaforo')) {
    if (s.includes('VERDE') || s.includes('COMPLETO')) return { fill: 'FFDCFCE7', color: 'FF166534', bold: true };
    if (s.includes('ÁMBAR') || s.includes('AMBAR') || s.includes('PARCIAL')) return { fill: 'FFFEF3C7', color: 'FF92400E', bold: true };
    if (s.includes('NARANJA') || s.includes('RIESGO')) return { fill: 'FFFFEDD5', color: 'FF9A3412', bold: true };
    if (s.includes('ROJO') || s.includes('PENDIENTE')) return { fill: 'FFFEE2E2', color: 'FF991B1B', bold: true };
  }

  if (h.includes('gravedad')) {
    if (s.includes('CRÍT') || s.includes('CRIT')) return { fill: 'FFFEE2E2', color: 'FF991B1B', bold: true };
    if (s.includes('ALTO')) return { fill: 'FFFFEDD5', color: 'FF9A3412', bold: true };
    if (s.includes('MODERADO')) return { fill: 'FFFEF3C7', color: 'FF92400E', bold: true };
    if (s.includes('LEVE')) return { fill: 'FFE0F2FE', color: 'FF075985', bold: true };
    if (s.includes('CONFORME')) return { fill: 'FFDCFCE7', color: 'FF166534', bold: true };
  }

  return null;
}

const FAST_EXPORT_CELL_THRESHOLD = 100_000;

function buildFastNominalWorkbookBuffer(
  rows: Record<string, unknown>[],
  headers: string[],
  options: {
    sheetName: string;
    title: string;
    filtersSummary?: string;
  }
): Buffer {
  const colCount = headers.length;
  const colMaxLen = headers.map((h) => h.length);
  const codeCols = headers.map((h) => TEXT_CODE_RE.test(h));
  const sampleLimit = Math.min(rows.length, 300);

  const aoa: unknown[][] = new Array(rows.length + 6);
  aoa[0] = ['RED INTEGRADA DE SALUD SAN IGNACIO — CURSO DE VIDA ADULTO'];
  aoa[1] = [options.title];
  aoa[2] = ['Reporte nominal filtrado · Uso institucional', '', `Generado: ${new Date().toLocaleString('es-PE')}`];
  aoa[3] = [
    `Filtros: ${options.filtersSummary || 'Todos los registros'}`,
    '',
    `Total registros: ${rows.length.toLocaleString('es-PE')}`,
  ];
  aoa[4] = [];
  aoa[5] = headers;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const line = new Array(colCount);
    for (let c = 0; c < colCount; c++) {
      const raw = r[headers[c]];
      const val = raw === null || raw === undefined ? '' : raw;
      line[c] = codeCols[c] && val !== '' ? String(val) : val;
      if (i < sampleLimit) {
        const len = String(val).length;
        if (len > colMaxLen[c]) colMaxLen[c] = len;
      }
    }
    aoa[6 + i] = line;
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const lastCol = colCount - 1;
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: lastCol } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: lastCol } },
  ];
  ws['!autofilter'] = {
    ref: `A6:${colIndexToLetter(colCount)}${6 + rows.length}`,
  };
  ws['!cols'] = headers.map((h, idx) => {
    if (h === 'N.º') return { wch: 8 };
    if (TEXT_CODE_RE.test(h)) return { wch: Math.min(18, Math.max(12, colMaxLen[idx] + 3)) };
    if (INDEX_RE.test(h)) return { wch: Math.min(15, Math.max(9, colMaxLen[idx] + 3)) };
    return { wch: Math.min(44, Math.max(13, colMaxLen[idx] + 4)) };
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, options.sheetName.slice(0, 31));
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true });
  return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
}

/**
 * Builds an institutional Excel (.xlsx) Buffer on the server
 * for nominal exports (Seguimiento de pacientes & Control de calidad).
 * Uses rich ExcelJS styling for small/medium exports and switches to
 * SheetJS for large multi-thousand-row exports so downloads complete in seconds.
 */
export async function buildStyledNominalWorkbookBuffer(
  rows: Record<string, unknown>[],
  options: {
    sheetName: string;
    title: string;
    filtersSummary?: string;
  }
): Promise<Buffer> {
  if (!rows.length) {
    throw new Error('Sin registros para exportar.');
  }

  const headers = Object.keys(rows[0]);
  const colCount = headers.length;

  if (rows.length * colCount > FAST_EXPORT_CELL_THRESHOLD) {
    return buildFastNominalWorkbookBuffer(rows, headers, options);
  }

  const lastColLetter = colIndexToLetter(colCount);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Red Integrada de Salud San Ignacio';
  wb.created = new Date();

  const ws = wb.addWorksheet(options.sheetName.slice(0, 31), {
    properties: { tabColor: { argb: NAVY } },
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 },
    },
    headerFooter: {
      oddFooter: '&LRed Integrada de Salud San Ignacio · Curso de Vida Adulto&RPágina &P de &N',
    },
  });

  ws.views = [{ showGridLines: true, state: 'frozen', ySplit: 6 }];

  // Row 1: Institutional Banner
  ws.mergeCells(`A1:${lastColLetter}1`);
  const c1 = ws.getCell('A1');
  c1.value = 'RED INTEGRADA DE SALUD SAN IGNACIO — CURSO DE VIDA ADULTO';
  c1.font = { name: 'Calibri', size: 14, bold: true, color: { argb: WHITE } };
  c1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
  c1.alignment = { vertical: 'middle', horizontal: 'center' };
  ws.getRow(1).height = 30;

  // Row 2: Subtitle
  ws.mergeCells(`A2:${lastColLetter}2`);
  const c2 = ws.getCell('A2');
  c2.value = options.title;
  c2.font = { name: 'Calibri', size: 11, bold: true, color: { argb: WHITE } };
  c2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ORANGE } };
  c2.alignment = { vertical: 'middle', horizontal: 'center' };
  ws.getRow(2).height = 22;

  // Row 3 & 4: Metadata Strip
  const midCol = Math.max(1, Math.ceil(colCount / 2));
  const midLetter = colIndexToLetter(midCol);
  const rightStart = colIndexToLetter(Math.min(colCount, midCol + 1));

  const fillMeta = (rowNum: number, left: string, right: string, boldRight = false) => {
    ws.getRow(rowNum).height = 19;
    ws.mergeCells(`A${rowNum}:${midLetter}${rowNum}`);
    const lc = ws.getCell(`A${rowNum}`);
    lc.value = left;
    lc.font = { name: 'Calibri', size: 9.5, color: { argb: NAVY } };
    lc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CREAM } };
    lc.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    lc.border = THIN_BORDER;

    if (colCount > midCol) {
      ws.mergeCells(`${rightStart}${rowNum}:${lastColLetter}${rowNum}`);
      const rc = ws.getCell(`${rightStart}${rowNum}`);
      rc.value = right;
      rc.font = { name: 'Calibri', size: 9.5, bold: boldRight, color: { argb: NAVY } };
      rc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CREAM } };
      rc.alignment = { vertical: 'middle', horizontal: 'right', indent: 1 };
      rc.border = THIN_BORDER;
    }
  };

  fillMeta(3, 'Reporte nominal filtrado · Uso institucional', `Generado: ${new Date().toLocaleString('es-PE')}`);
  fillMeta(
    4,
    `Filtros: ${options.filtersSummary || 'Todos los registros'}`,
    `Total registros: ${rows.length.toLocaleString('es-PE')}`,
    true
  );

  ws.getRow(5).height = 8;

  // Header Row
  const headerRowNum = 6;
  const headerRow = ws.getRow(headerRowNum);
  headerRow.height = 28;
  const colMaxLen = headers.map((h) => h.length);

  const whiteFill: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: WHITE } };
  const zebraFill: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
  const baseFont: Partial<ExcelJS.Font> = { name: 'Calibri', size: 9.5, color: { argb: 'FF1E293B' } };
  const centerAlign: Partial<ExcelJS.Alignment> = { vertical: 'middle', horizontal: 'center' };
  const leftAlign: Partial<ExcelJS.Alignment> = { vertical: 'middle', horizontal: 'left', wrapText: false };
  const wrapLeftAlign: Partial<ExcelJS.Alignment> = { vertical: 'middle', horizontal: 'left', wrapText: true };

  headers.forEach((h, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: WHITE } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_MID } };
    cell.border = HEADER_BORDERS;
    cell.alignment = {
      vertical: 'middle',
      horizontal: INDEX_RE.test(h) || TEXT_CODE_RE.test(h) || PCT_RE.test(h) ? 'center' : 'left',
      wrapText: true,
    };
  });

  // Pre-compute column flags once (crucial for speed on 53k rows)
  const colFlags = headers.map((h) => ({
    h,
    isCode: TEXT_CODE_RE.test(h),
    isIdx: INDEX_RE.test(h),
    isPct: PCT_RE.test(h),
    isLongText: /pendiente|observaci|error|direcci|nombre|establecimiento/i.test(h),
    isSemantic: /semáforo|semaforo|gravedad/i.test(h),
  }));

  const sampleLimit = Math.min(rows.length, 300);
  const firstDataRowNum = headerRowNum + 1;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const row = ws.getRow(firstDataRowNum + i);
    const fill = i % 2 === 1 ? zebraFill : whiteFill;

    for (let c = 0; c < colCount; c++) {
      const f = colFlags[c];
      const cell = row.getCell(c + 1);
      const raw = r[f.h];
      const val = raw === null || raw === undefined ? '' : raw;

      if (f.isCode && val !== '') {
        cell.value = String(val);
        cell.numFmt = '@';
      } else {
        cell.value = val as ExcelJS.CellValue;
        if (typeof val === 'number' && !f.isPct) {
          cell.numFmt = '#,##0';
        }
      }

      cell.border = THIN_BORDER;

      if (f.isSemantic) {
        const sem = getSemanticStyle(f.h, val);
        if (sem) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: sem.fill } };
          cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: sem.color } };
          cell.alignment = centerAlign;
        } else {
          cell.fill = fill;
          cell.font = baseFont;
          cell.alignment = centerAlign;
        }
      } else {
        cell.fill = fill;
        cell.font = baseFont;
        cell.alignment = f.isIdx || f.isCode || f.isPct ? centerAlign : f.isLongText ? wrapLeftAlign : leftAlign;
      }

      if (i < sampleLimit) {
        const len = String(val).length;
        if (len > colMaxLen[c]) colMaxLen[c] = len;
      }
    }
    row.height = 19;
  }

  const lastDataRowNum = firstDataRowNum + rows.length - 1;
  ws.autoFilter = `A${headerRowNum}:${lastColLetter}${lastDataRowNum}`;
  ws.pageSetup.printTitlesRow = `${headerRowNum}:${headerRowNum}`;

  headers.forEach((h, idx) => {
    const col = ws.getColumn(idx + 1);
    if (h === 'N.º') {
      col.width = 8;
    } else if (TEXT_CODE_RE.test(h)) {
      col.width = Math.min(18, Math.max(12, colMaxLen[idx] + 3));
    } else if (INDEX_RE.test(h)) {
      col.width = Math.min(15, Math.max(9, colMaxLen[idx] + 3));
    } else {
      col.width = Math.min(44, Math.max(13, colMaxLen[idx] + 4));
    }
  });

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
