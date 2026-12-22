import ExcelJS from 'exceljs';

export interface ExcelExportMetadata {
  modulo: string;
  periodo?: string;
  filtros?: string;
  fuente?: string;
  subtitulo?: string;
}

const NAVY = 'FF102A43';
const NAVY_MID = 'FF1E4E79';
const ORANGE = 'FFF07832';
const CREAM = 'FFF8F7F2';
const ZEBRA = 'FFF4F7FA';
const TOTAL_BG = 'FFE6EDF5';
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

const TOTAL_BORDERS: Partial<ExcelJS.Borders> = {
  top: { style: 'medium', color: { argb: NAVY } },
  left: { style: 'thin', color: { argb: BORDER_COLOR } },
  bottom: { style: 'double', color: { argb: NAVY } },
  right: { style: 'thin', color: { argb: BORDER_COLOR } },
};

const TEXT_CODE_HEADER_RE = /^(dni|codigo|código|cod|lote|telefono|teléfono|celular)/i;
const INDEX_HEADER_RE = /^(n\.?º|n°|nro|num|posici[oó]n|pos\.?|edad|semana|hoja|registro|a[ñn]o)$/i;
const SUMMABLE_HEADER_RE = /^(casos|total|alertas|femenino|masculino|observaciones|obs\.?|cantidad|pacientes|adultos|avance|meta|numerador|denominador|act\.|pendientes|realizadas|programadas)/i;
const PCT_HEADER_RE = /(%|porcentaje|cumplimiento|cobertura|tasa)/i;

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

function formatHeaderLabel(key: string): string {
  return key.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

function getSemanticStyle(header: string, value: unknown): { fill: string; color: string; bold?: boolean } | null {
  const h = header.toLowerCase();
  const s = String(value ?? '').toUpperCase().trim();
  if (!s) return null;

  if (h.includes('semáforo') || h.includes('semaforo')) {
    if (s.includes('VERDE') || s.includes('COMPLETO')) return { fill: 'FFDCFCE7', color: 'FF166534', bold: true };
    if (s.includes('ÁMBAR') || s.includes('AMBAR') || s.includes('PARCIAL')) return { fill: 'FFFEF3C7', color: 'FF92400E', bold: true };
    if (s.includes('NARANJA') || s.includes('RIESGO')) return { fill: 'FFFFEDD5', color: 'FF9A3412', bold: true };
    if (s.includes('ROJO') || s.includes('PENDIENTE') || s.includes('SIN AVANCE')) return { fill: 'FFFEE2E2', color: 'FF991B1B', bold: true };
  }

  if (h.includes('gravedad') || h.includes('severidad')) {
    if (s.includes('CRÍT') || s.includes('CRIT')) return { fill: 'FFFEE2E2', color: 'FF991B1B', bold: true };
    if (s.includes('ALTO')) return { fill: 'FFFFEDD5', color: 'FF9A3412', bold: true };
    if (s.includes('MODERADO')) return { fill: 'FFFEF3C7', color: 'FF92400E', bold: true };
    if (s.includes('LEVE')) return { fill: 'FFE0F2FE', color: 'FF075985', bold: true };
    if (s.includes('CONFORME')) return { fill: 'FFDCFCE7', color: 'FF166534', bold: true };
  }

  if (h === 'estado' || h.includes('subsanacion') || h.includes('subsanación')) {
    if (s.includes('SUBSANADO') || s.includes('COMPLETO') || s.includes('CERRADO')) return { fill: 'FFDCFCE7', color: 'FF166534', bold: true };
    if (s.includes('PENDIENTE') || s.includes('OBSERVADO')) return { fill: 'FFFEE2E2', color: 'FF991B1B', bold: true };
  }

  return null;
}

function sanitizeFileName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 90);
}

/**
 * Generates a beautifully styled, institutional Excel (.xlsx) workbook
 * with Navy/Orange branding, merged header banner, metadata strip, bordered
 * nominal cells, zebra striping, semantic status badges, totals row with SUM
 * formulas, AutoFilter, frozen headers, auto-fitted column widths, and
 * landscape print setup.
 */
export async function exportStyledRowsToExcel(
  rows: Record<string, unknown>[],
  fileName: string,
  sheetName = 'Datos',
  metadata?: ExcelExportMetadata
): Promise<void> {
  if (!rows || rows.length === 0) return;

  const rawHeaders = Object.keys(rows[0]);
  // Ensure sequential N.º column exists for clean nominal reading if not already present
  const hasIndexCol = rawHeaders.some((h) => INDEX_HEADER_RE.test(h.trim()));
  const finalHeaders = hasIndexCol ? rawHeaders : ['N.º', ...rawHeaders];
  const colCount = finalHeaders.length;
  const lastColLetter = colIndexToLetter(colCount);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Red Integrada de Salud San Ignacio';
  wb.created = new Date();
  wb.modified = new Date();

  const cleanSheetName = sheetName
    .replace(/[\\/?*[\]:]/g, ' ')
    .trim()
    .slice(0, 31) || 'Reporte';

  const ws = wb.addWorksheet(cleanSheetName, {
    properties: { tabColor: { argb: NAVY } },
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9, // A4
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.25, footer: 0.25 },
    },
    headerFooter: {
      oddFooter: '&LRed Integrada de Salud San Ignacio · Curso de Vida Adulto&RPágina &P de &N',
    },
  });

  ws.views = [{ showGridLines: true, state: 'frozen', ySplit: 6 }];

  // Row 1: Institutional Title Banner
  ws.mergeCells(`A1:${lastColLetter}1`);
  const titleCell = ws.getCell('A1');
  titleCell.value = 'RED INTEGRADA DE SALUD SAN IGNACIO — CURSO DE VIDA ADULTO';
  titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: WHITE } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
  ws.getRow(1).height = 30;

  // Row 2: Module Subtitle Banner
  ws.mergeCells(`A2:${lastColLetter}2`);
  const subCell = ws.getCell('A2');
  subCell.value = metadata?.modulo
    ? `${metadata.modulo}${metadata.subtitulo ? ` · ${metadata.subtitulo}` : ''}`
    : cleanSheetName;
  subCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: WHITE } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ORANGE } };
  subCell.alignment = { vertical: 'middle', horizontal: 'center' };
  ws.getRow(2).height = 22;

  // Rows 3–4: Metadata Strip (cleanly split left/right)
  const midCol = Math.max(1, Math.ceil(colCount / 2));
  const midLetter = colIndexToLetter(midCol);
  const rightStartLetter = colCount > midCol ? colIndexToLetter(midCol + 1) : '';

  const styleMetaRow = (rowNum: number, leftText: string, rightText: string) => {
    const row = ws.getRow(rowNum);
    row.height = 19;
    if (rightStartLetter) {
      ws.mergeCells(`A${rowNum}:${midLetter}${rowNum}`);
      ws.mergeCells(`${rightStartLetter}${rowNum}:${lastColLetter}${rowNum}`);
      const lc = ws.getCell(`A${rowNum}`);
      lc.value = leftText;
      lc.font = { name: 'Calibri', size: 9.5, color: { argb: NAVY } };
      lc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CREAM } };
      lc.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      lc.border = THIN_BORDER;

      const rc = ws.getCell(`${rightStartLetter}${rowNum}`);
      rc.value = rightText;
      rc.font = { name: 'Calibri', size: 9.5, bold: rowNum === 4, color: { argb: NAVY } };
      rc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CREAM } };
      rc.alignment = { vertical: 'middle', horizontal: 'right', indent: 1 };
      rc.border = THIN_BORDER;
    } else {
      ws.mergeCells(`A${rowNum}:${lastColLetter}${rowNum}`);
      const c = ws.getCell(`A${rowNum}`);
      c.value = `${leftText}  |  ${rightText}`;
      c.font = { name: 'Calibri', size: 9.5, color: { argb: NAVY } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CREAM } };
      c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      c.border = THIN_BORDER;
    }
  };

  styleMetaRow(
    3,
    `Periodo: ${metadata?.periodo || 'Vigente'}   ·   Fuente: ${metadata?.fuente || 'RIS San Ignacio'}`,
    `Generado: ${new Date().toLocaleString('es-PE')}`
  );
  styleMetaRow(
    4,
    `Filtros: ${metadata?.filtros || 'Todos los registros'}`,
    `Total registros: ${rows.length.toLocaleString('es-PE')}`
  );

  // Row 5: Spacer
  ws.getRow(5).height = 8;

  // Row 6: Table Header Row
  const headerRowNum = 6;
  const headerRow = ws.getRow(headerRowNum);
  headerRow.height = 28;

  const colMaxLen = finalHeaders.map((h) => formatHeaderLabel(h).length);
  const summableCols: number[] = [];

  finalHeaders.forEach((h, idx) => {
    const colNum = idx + 1;
    const cell = headerRow.getCell(colNum);
    const label = formatHeaderLabel(h);
    cell.value = label;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: WHITE } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY_MID } };
    cell.border = HEADER_BORDERS;
    cell.alignment = {
      vertical: 'middle',
      horizontal:
        INDEX_HEADER_RE.test(h.trim()) || TEXT_CODE_HEADER_RE.test(h.trim()) || PCT_HEADER_RE.test(h.trim())
          ? 'center'
          : SUMMABLE_HEADER_RE.test(h.trim())
          ? 'right'
          : 'left',
      wrapText: true,
    };

    if (SUMMABLE_HEADER_RE.test(h.trim()) && !PCT_HEADER_RE.test(h.trim())) {
      summableCols.push(colNum);
    }
  });

  // Data Rows (Nominal & Bordered)
  const firstDataRowNum = headerRowNum + 1;
  const sampleLimit = Math.min(rows.length, 400);

  rows.forEach((rawRow, rowIdx) => {
    const rNum = firstDataRowNum + rowIdx;
    const row = ws.getRow(rNum);
    const isEven = rowIdx % 2 === 1;
    const baseFill: ExcelJS.Fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: isEven ? ZEBRA : WHITE },
    };

    let maxLineCount = 1;

    finalHeaders.forEach((h, colIdx) => {
      const colNum = colIdx + 1;
      const cell = row.getCell(colNum);

      const isGeneratedIndex = !hasIndexCol && colIdx === 0;
      let val: unknown = isGeneratedIndex ? rowIdx + 1 : rawRow[h];
      if (val === null || val === undefined) val = '';

      const isCode = TEXT_CODE_HEADER_RE.test(h.trim());
      const isIdx = INDEX_HEADER_RE.test(h.trim());
      const isNumCol = SUMMABLE_HEADER_RE.test(h.trim()) && !PCT_HEADER_RE.test(h.trim());
      const isPctCol = PCT_HEADER_RE.test(h.trim());

      if (isCode && val !== '') {
        cell.value = String(val);
        cell.numFmt = '@';
      } else if (typeof val === 'number') {
        cell.value = val;
        if (isPctCol) {
          cell.numFmt = val > 1 ? '0.0"%"' : '0.0%';
        } else {
          cell.numFmt = '#,##0';
        }
      } else if (typeof val === 'string' && isNumCol && /^-?\d+$/.test(val.trim())) {
        cell.value = Number(val.trim());
        cell.numFmt = '#,##0';
      } else {
        cell.value = String(val);
      }

      const semantic = getSemanticStyle(h, val);
      cell.fill = semantic
        ? { type: 'pattern', pattern: 'solid', fgColor: { argb: semantic.fill } }
        : baseFill;
      cell.font = {
        name: 'Calibri',
        size: 9.5,
        bold: Boolean(semantic?.bold || isGeneratedIndex || (isNumCol && h.toLowerCase() === 'total')),
        color: { argb: semantic?.color || 'FF1E293B' },
      };
      cell.border = THIN_BORDER;
      cell.alignment = {
        vertical: 'middle',
        horizontal: isIdx || isCode || isPctCol || semantic ? 'center' : isNumCol ? 'right' : 'left',
        wrapText: !isIdx && !isCode && !isNumCol,
      };

      if (rowIdx < sampleLimit) {
        const strLen = String(cell.value ?? '').length;
        if (strLen > colMaxLen[colIdx]) colMaxLen[colIdx] = strLen;
      }
      const strVal = String(cell.value ?? '');
      if (strVal.length > 48 && !isIdx && !isNumCol) {
        maxLineCount = Math.max(maxLineCount, Math.min(3, Math.ceil(strVal.length / 46)));
      }
    });

    row.height = maxLineCount > 1 ? 15 * maxLineCount + 6 : 20;
  });

  const lastDataRowNum = firstDataRowNum + rows.length - 1;

  // Enable AutoFilter on table header + data
  ws.autoFilter = `A${headerRowNum}:${lastColLetter}${lastDataRowNum}`;

  // Set repeat header row for printing
  ws.pageSetup.printTitlesRow = `${headerRowNum}:${headerRowNum}`;

  // Totals Summary Row (real Excel SUM formulas for numeric count columns)
  if (summableCols.length > 0) {
    const totalRowNum = lastDataRowNum + 1;
    const totalRow = ws.getRow(totalRowNum);
    totalRow.height = 24;

    finalHeaders.forEach((_h, colIdx) => {
      const colNum = colIdx + 1;
      const cell = totalRow.getCell(colNum);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
      cell.border = TOTAL_BORDERS;
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: NAVY } };

      if (summableCols.includes(colNum)) {
        const colL = colIndexToLetter(colNum);
        cell.value = { formula: `SUM(${colL}${firstDataRowNum}:${colL}${lastDataRowNum})` };
        cell.numFmt = '#,##0';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }
    });

    // Label in the first non-summable column (or merge leading non-summable cols)
    const firstSummable = Math.min(...summableCols);
    if (firstSummable > 2) {
      const endLabelCol = colIndexToLetter(firstSummable - 1);
      ws.mergeCells(`A${totalRowNum}:${endLabelCol}${totalRowNum}`);
    }
    const labelCell = totalRow.getCell(1);
    labelCell.value = `TOTAL GENERAL (${rows.length.toLocaleString('es-PE')} registros)`;
    labelCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    labelCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: NAVY } };
  }

  // Auto-fit column widths smartly
  finalHeaders.forEach((h, idx) => {
    const col = ws.getColumn(idx + 1);
    if (INDEX_HEADER_RE.test(h.trim()) && h.trim().length <= 6) {
      col.width = Math.max(8, colMaxLen[idx] + 3);
    } else if (TEXT_CODE_HEADER_RE.test(h.trim())) {
      col.width = Math.min(20, Math.max(12, colMaxLen[idx] + 4));
    } else if (SUMMABLE_HEADER_RE.test(h.trim())) {
      col.width = Math.min(20, Math.max(12, colMaxLen[idx] + 5));
    } else {
      col.width = Math.min(48, Math.max(14, colMaxLen[idx] + 5));
    }
  });

  // Trigger browser download
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${sanitizeFileName(fileName) || 'reporte'}.xlsx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
