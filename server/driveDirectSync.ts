import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as XLSX from 'xlsx';

export type DirectSyncModuleKey = 'pacientes' | 'calidad' | 'morbilidades';

export interface DriveFolderFileEntry {
  id: string;
  name: string;
  lastModifiedLabel: string;
  mimeType: string;
  targetModule: DirectSyncModuleKey | 'indicadores' | 'general';
}

export interface DirectSyncModuleResult {
  module: DirectSyncModuleKey;
  status: 'pending' | 'downloading' | 'processing' | 'published' | 'unchanged' | 'error';
  fileName: string;
  driveFileId: string;
  rowCount: number;
  establishmentCount: number;
  microredCount: number;
  errorCount: number;
  updatedAt: string;
  message: string;
  durationMs: number;
}

export interface DirectSyncState {
  running: boolean;
  folderId: string;
  startedAt: string | null;
  finishedAt: string | null;
  currentModule: DirectSyncModuleKey | null;
  currentStep: string;
  percent: number;
  modules: Record<DirectSyncModuleKey, DirectSyncModuleResult>;
}

export interface ParsedDirectDataset {
  module: DirectSyncModuleKey;
  fileName: string;
  fileHash: string;
  rowCount: number;
  duplicateCount: number;
  errorCount: number;
  establishmentCount: number;
  microredCount: number;
  columnHeaders: string[];
  publicRows: Record<string, unknown>[];
  nominalRows: Record<string, unknown>[];
  summary: Record<string, unknown>;
  period: string;
  validationNotes: string;
}

const MONTH_NAMES_ES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function normText(v: unknown): string {
  return String(v ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function normalizeMicrored(raw: unknown): string {
  const t = normText(raw);
  if (!t || t.includes('ninguna')) return 'Externos';
  if (t.includes('huarango')) return 'Huarango';
  if (t.includes('jose') || t.includes('lourdes')) return 'San José de Lourdes';
  if (t.includes('coipa')) return 'La Coipa';
  if (t.includes('tamborapa')) return 'Tamborapa';
  if (t.includes('ignacio')) return 'San Ignacio';
  if (t.includes('chirinos')) return 'Chirinos';
  if (t.includes('namballe')) return 'Namballe';
  if (t.includes('extern')) return 'Externos';
  return String(raw).trim().slice(0, 60);
}

function formatExcelDate(val: unknown): string {
  if (val === undefined || val === null || val === '') return '';
  if (typeof val === 'number' && val > 1000 && val < 80000) {
    const utcDays = Math.floor(val - 25569);
    const d = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 10);
    }
  }
  const str = String(val).trim();
  const ddmmyyyy = str.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (ddmmyyyy) {
    const day = ddmmyyyy[1].padStart(2, '0');
    const month = ddmmyyyy[2].padStart(2, '0');
    const year = ddmmyyyy[3].length === 2 ? `20${ddmmyyyy[3]}` : ddmmyyyy[3];
    return `${year}-${month}-${day}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  return str.slice(0, 24);
}

function classifyAgeGroup(age: number | null): string {
  if (age === null || Number.isNaN(age)) return 'Sin dato';
  if (age < 30) return '<30';
  if (age <= 34) return '30-34';
  if (age <= 39) return '35-39';
  if (age <= 44) return '40-44';
  if (age <= 49) return '45-49';
  if (age <= 54) return '50-54';
  if (age <= 59) return '55-59';
  return '60+';
}

function classifyDriveModule(name: string): DirectSyncModuleKey | 'indicadores' | 'general' {
  const n = normText(name);
  if (n.includes('seguimiento') || n.includes('nominal') || n.includes('paciente') || n.includes('padron')) {
    return 'pacientes';
  }
  if (n.includes('calidad') || n.includes('observacion') || n.includes('auditoria') || n.includes('consistencia')) {
    return 'calidad';
  }
  if (n.includes('morb') || n.includes('alerta') || n.includes('cie10') || n.includes('cie-10') || n.includes('diagnostico')) {
    return 'morbilidades';
  }
  if (n.includes('indicador') || n.includes('cobertura') || n.includes('meta')) {
    return 'indicadores';
  }
  return 'general';
}

function isSpreadsheetFileName(name: string, mimeType = ''): boolean {
  const n = name.toLowerCase();
  const m = mimeType.toLowerCase();
  return (
    n.endsWith('.xlsx') ||
    n.endsWith('.xls') ||
    n.endsWith('.csv') ||
    m.includes('spreadsheet') ||
    m.includes('excel')
  );
}

function toNum(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const num = Number(v.replace(/[%,\s]/g, '').trim());
    if (Number.isFinite(num)) return num;
  }
  return fallback;
}

function hasVal(v: unknown): boolean {
  return v !== undefined && v !== null && String(v).trim() !== '';
}

function semaforoFromPct(pct: number): 'verde' | 'ambar' | 'naranja' | 'rojo' {
  if (pct >= 80) return 'verde';
  if (pct >= 50) return 'ambar';
  if (pct >= 15) return 'naranja';
  return 'rojo';
}

function createInitialModuleResult(mod: DirectSyncModuleKey): DirectSyncModuleResult {
  return {
    module: mod,
    status: 'pending',
    fileName: '',
    driveFileId: '',
    rowCount: 0,
    establishmentCount: 0,
    microredCount: 0,
    errorCount: 0,
    updatedAt: '',
    message: 'Pendiente de sincronización',
    durationMs: 0,
  };
}

export function createInitialDirectSyncState(folderId: string): DirectSyncState {
  return {
    running: false,
    folderId,
    startedAt: null,
    finishedAt: null,
    currentModule: null,
    currentStep: 'En espera',
    percent: 0,
    modules: {
      pacientes: createInitialModuleResult('pacientes'),
      calidad: createInitialModuleResult('calidad'),
      morbilidades: createInitialModuleResult('morbilidades'),
    },
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...(init || {}), signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Tiempo de espera agotado (${Math.round(timeoutMs / 1000)}s) al conectar con Google Drive.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function listDriveFolderFiles(
  folderId: string,
  driveAccessToken?: string
): Promise<DriveFolderFileEntry[]> {
  const safeFolderId = folderId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeFolderId) {
    throw new Error('ID de carpeta de Google Drive inválido.');
  }

  // 1. Official Google Drive API v3 when OAuth token is provided
  if (driveAccessToken) {
    try {
      const q = encodeURIComponent(`'${safeFolderId}' in parents and trashed = false`);
      const fields = encodeURIComponent('files(id,name,mimeType,modifiedTime)');
      const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true`;
      const res = await fetchWithTimeout(
        url,
        { headers: { Authorization: `Bearer ${driveAccessToken}` } },
        15_000
      );
      if (res.ok) {
        const data = (await res.json()) as {
          files?: { id: string; name: string; mimeType?: string; modifiedTime?: string }[];
        };
        const files = (data.files || []).map((f) => ({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType || 'application/octet-stream',
          lastModifiedLabel: f.modifiedTime || '',
          targetModule: classifyDriveModule(f.name),
        }));
        if (files.length > 0) return files;
      }
    } catch {
      // Fall through to public folder view if folder is shared publicly
    }
  }

  // 2. Direct public shared-folder listing via Google Drive embeddedfolderview
  const viewUrl = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(safeFolderId)}#list`;
  const res = await fetchWithTimeout(viewUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 15_000);
  if (!res.ok) {
    throw new Error(
      `No se pudo listar la carpeta de Google Drive (${res.status}). Verifique que la carpeta tenga acceso de lectura o conecte su cuenta de Google.`
    );
  }
  const html = await res.text();
  const entries: DriveFolderFileEntry[] = [];
  const entryRegex = /id="entry-([a-zA-Z0-9_-]{10,})"[\s\S]*?class="flip-entry-title">([^<]+)<\/div>[\s\S]*?(?:class="flip-entry-last-modified"><div>([^<]*)<\/div>)?/g;
  let match: RegExpExecArray | null;
  const seen = new Set<string>();

  while ((match = entryRegex.exec(html)) !== null) {
    const id = match[1];
    if (seen.has(id)) continue;
    seen.add(id);
    const name = decodeHtmlEntities(match[2].trim());
    const lastModifiedLabel = decodeHtmlEntities((match[3] || '').trim());
    entries.push({
      id,
      name,
      mimeType: name.toLowerCase().endsWith('.xlsx')
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : name.toLowerCase().endsWith('.pdf')
        ? 'application/pdf'
        : 'application/octet-stream',
      lastModifiedLabel,
      targetModule: classifyDriveModule(name),
    });
  }

  // Secondary fallback pattern if Drive HTML layout omits id="entry-..."
  if (entries.length === 0) {
    const linkRegex = /href="https:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,})\/[^"]*"[^>]*>[\s\S]*?class="flip-entry-title">([^<]+)<\/div>/g;
    while ((match = linkRegex.exec(html)) !== null) {
      const id = match[1];
      if (seen.has(id)) continue;
      seen.add(id);
      const name = decodeHtmlEntities(match[2].trim());
      entries.push({
        id,
        name,
        mimeType: name.toLowerCase().endsWith('.xlsx')
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'application/octet-stream',
        lastModifiedLabel: '',
        targetModule: classifyDriveModule(name),
      });
    }
  }

  if (entries.length === 0) {
    throw new Error(
      'No se encontraron archivos visibles en la carpeta de Google Drive. Verifique los permisos compartidos o conecte su cuenta de Google.'
    );
  }

  return entries;
}

export async function downloadDriveFileToTemp(
  file: DriveFolderFileEntry,
  driveAccessToken?: string
): Promise<{ tempPath: string; fileHash: string; sizeBytes: number }> {
  const safeId = file.id.replace(/[^a-zA-Z0-9_-]/g, '');
  const tempPath = path.join(os.tmpdir(), `ris_drive_${safeId}_${Date.now()}.xlsx`);

  let url = `https://drive.google.com/uc?export=download&confirm=t&id=${encodeURIComponent(safeId)}`;
  let headers: Record<string, string> = { 'User-Agent': 'Mozilla/5.0' };

  if (driveAccessToken) {
    if (file.mimeType === 'application/vnd.google-apps.spreadsheet') {
      url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(safeId)}/export?mimeType=${encodeURIComponent(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      )}`;
    } else {
      url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(safeId)}?alt=media&supportsAllDrives=true`;
    }
    headers = { Authorization: `Bearer ${driveAccessToken}` };
  }

  const res = await fetchWithTimeout(url, { headers }, 90_000);
  if (!res.ok) {
    throw new Error(`No se pudo descargar "${file.name}" desde Google Drive (HTTP ${res.status}).`);
  }

  const arrBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrBuf);
  if (buffer.length < 500) {
    throw new Error(`El archivo descargado "${file.name}" está vacío o no es accesible.`);
  }

  // Detect HTML login/error page masquerading as 200 OK
  const headStr = buffer.subarray(0, 64).toString('utf8').toLowerCase();
  if (headStr.includes('<!doctype') || headStr.includes('<html')) {
    throw new Error(
      `Google Drive solicitó autenticación para descargar "${file.name}". Conecte su cuenta de Google o habilite lectura por enlace.`
    );
  }

  const fileHash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 48);
  fs.writeFileSync(tempPath, buffer);
  return { tempPath, fileHash, sizeBytes: buffer.length };
}

// =========================================================================
// 1. MORBILIDADES PARSER (Alertas de Morbilidad Adulto.xlsx + CIE-10 generic)
// =========================================================================
function readWorkbookFromFile(filePath: string): XLSX.WorkBook {
  const fileBuffer = fs.readFileSync(filePath);
  return XLSX.read(fileBuffer, { type: 'buffer', dense: true });
}

export function parseMorbilidadesWorkbook(
  filePath: string,
  fileName: string,
  fileHash: string
): ParsedDirectDataset {
  const wb = readWorkbookFromFile(filePath);
  const preferredSheet =
    wb.SheetNames.find((s) => normText(s).includes('seguimiento_alerta')) ||
    wb.SheetNames.find((s) => normText(s).includes('morb')) ||
    wb.SheetNames[0];
  const ws = wb.Sheets[preferredSheet];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
  if (!rawRows.length) {
    throw new Error('La hoja de morbilidades no contiene registros.');
  }

  const headers = Object.keys(rawRows[0] || {});
  const isAlertaFormat = headers.some((h) => normText(h) === 'alerta') && headers.some((h) => normText(h) === 'valor');

  const aggMap = new Map<
    string,
    {
      codigoCie: string;
      diagnostico: string;
      categoria: string;
      microred: string;
      ipress: string;
      masculino: number;
      femenino: number;
      total: number;
      mes?: number;
      anio?: number;
    }
  >();

  const porAlerta = new Map<string, { codigo: string; nombre: string; total: number; ipressSet: Set<string> }>();
  const porMicrored = new Map<string, { microred: string; total: number; ipressSet: Set<string> }>();
  const porMes = new Map<string, { key: string; mesNum: number; mes: string; anio: number; total: number }>();
  const porIpress = new Map<string, { ipress: string; microred: string; total: number; alertaCounts: Record<string, number> }>();
  const establishments = new Set<string>();
  const microredes = new Set<string>();
  let latestPeriod = new Date().toISOString().slice(0, 7);
  let latestFechaProceso = '';

  if (isAlertaFormat) {
    for (const r of rawRows) {
      const val = toNum(r['VALOR'] ?? r['valor'], 0);
      if (val <= 0) continue;
      const idAlerta = String(r['ID_ALERTA'] ?? 'ALR').trim();
      const alerta = String(r['Alerta'] ?? 'ALERTA').trim().toUpperCase();
      const mesNum = Math.max(1, Math.min(12, Math.round(toNum(r['MES'], 1))));
      const anio = Math.round(toNum(r['ANIO'], new Date().getFullYear()));
      const microred = normalizeMicrored(r['MICRORED'] ?? r['microred']);
      const ipress = String(r['Nombre_Establecimiento'] ?? r['IPRESS'] ?? `C.S. ${microred}`).trim().slice(0, 120);
      const fechaProc = formatExcelDate(r['FECHA_PROCESO']);
      if (fechaProc && fechaProc > latestFechaProceso) latestFechaProceso = fechaProc;

      const periodCandidate = `${anio}-${String(mesNum).padStart(2, '0')}`;
      if (periodCandidate > latestPeriod || latestPeriod === new Date().toISOString().slice(0, 7)) {
        latestPeriod = periodCandidate;
      }

      establishments.add(ipress);
      microredes.add(microred);

      const key = `${microred}__${ipress}__${idAlerta}__${mesNum}`;
      const existing = aggMap.get(key);
      if (existing) {
        existing.total += val;
      } else {
        aggMap.set(key, {
          codigoCie: `ALR-${idAlerta}`,
          diagnostico: alerta,
          categoria: 'Alerta de Morbilidad',
          microred,
          ipress,
          masculino: 0,
          femenino: 0,
          total: val,
          mes: mesNum,
          anio,
        });
      }

      const alEntry = porAlerta.get(alerta) || { codigo: idAlerta, nombre: alerta, total: 0, ipressSet: new Set<string>() };
      alEntry.total += val;
      alEntry.ipressSet.add(ipress);
      porAlerta.set(alerta, alEntry);

      const mrEntry = porMicrored.get(microred) || { microred, total: 0, ipressSet: new Set<string>() };
      mrEntry.total += val;
      mrEntry.ipressSet.add(ipress);
      porMicrored.set(microred, mrEntry);

      const mKey = `${anio}-${String(mesNum).padStart(2, '0')}`;
      const mEntry = porMes.get(mKey) || { key: mKey, mesNum, mes: MONTH_NAMES_ES[mesNum - 1] || `Mes ${mesNum}`, anio, total: 0 };
      mEntry.total += val;
      porMes.set(mKey, mEntry);

      const ipKey = `${microred}__${ipress}`;
      const ipEntry = porIpress.get(ipKey) || { ipress, microred, total: 0, alertaCounts: {} };
      ipEntry.total += val;
      ipEntry.alertaCounts[alerta] = (ipEntry.alertaCounts[alerta] || 0) + val;
      porIpress.set(ipKey, ipEntry);
    }
  } else {
    // Classic CIE-10 spreadsheet fallback
    for (const r of rawRows) {
      const microred = normalizeMicrored(r['MICRORED'] ?? r['Microred'] ?? r['microred']);
      const ipress = String(r['IPRESS'] ?? r['Nombre_Establecimiento'] ?? r['Establecimiento'] ?? `C.S. ${microred}`).trim().slice(0, 120);
      const codigoCie = String(r['codigo'] ?? r['CODIGO'] ?? r['CIE10'] ?? r['cie10'] ?? 'Z000').trim().toUpperCase().slice(0, 20);
      const diagnostico = String(r['diagnostico'] ?? r['DIAGNOSTICO'] ?? r['Descripcion'] ?? 'Atención adulto').trim().slice(0, 160);
      const masc = toNum(r['masculino'] ?? r['MASCULINO'] ?? r['varones'], -1);
      const fem = toNum(r['femenino'] ?? r['FEMENINO'] ?? r['mujeres'], -1);
      const totalRaw = toNum(r['total'] ?? r['TOTAL'] ?? r['VALOR'] ?? r['casos'], 0);
      const masculino = masc >= 0 ? masc : 0;
      const femenino = fem >= 0 ? fem : 0;
      const total = totalRaw > 0 ? totalRaw : Math.max(1, masculino + femenino);

      establishments.add(ipress);
      microredes.add(microred);
      const key = `${microred}__${ipress}__${codigoCie}`;
      const existing = aggMap.get(key);
      if (existing) {
        existing.masculino += masculino;
        existing.femenino += femenino;
        existing.total += total;
      } else {
        aggMap.set(key, {
          codigoCie,
          diagnostico,
          categoria: 'Morbilidad CIE-10',
          microred,
          ipress,
          masculino,
          femenino,
          total,
        });
      }
      const alEntry = porAlerta.get(diagnostico) || { codigo: codigoCie, nombre: diagnostico, total: 0, ipressSet: new Set<string>() };
      alEntry.total += total;
      alEntry.ipressSet.add(ipress);
      porAlerta.set(diagnostico, alEntry);

      const mrEntry = porMicrored.get(microred) || { microred, total: 0, ipressSet: new Set<string>() };
      mrEntry.total += total;
      mrEntry.ipressSet.add(ipress);
      porMicrored.set(microred, mrEntry);
    }
  }

  const publicRows = Array.from(aggMap.values()).sort((a, b) => b.total - a.total);
  const totalCasos = publicRows.reduce((s, r) => s + r.total, 0);
  const rankingIpress = Array.from(porIpress.values())
    .sort((a, b) => b.total - a.total)
    .slice(0, 25)
    .map((e, i) => ({
      posicion: i + 1,
      ipress: e.ipress,
      microred: e.microred,
      total: e.total,
      principalAlerta: Object.entries(e.alertaCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || '—',
    }));

  return {
    module: 'morbilidades',
    fileName,
    fileHash,
    rowCount: rawRows.length,
    duplicateCount: 0,
    errorCount: 0,
    establishmentCount: establishments.size,
    microredCount: microredes.size,
    columnHeaders: headers.slice(0, 30),
    publicRows: publicRows as unknown as Record<string, unknown>[],
    nominalRows: [],
    period: latestPeriod,
    summary: {
      formato: isAlertaFormat ? 'alertas' : 'cie10',
      totalCasos,
      diagnosticosDistintos: porAlerta.size,
      fechaProcesoDrive: latestFechaProceso || null,
      porAlerta: Array.from(porAlerta.values())
        .sort((a, b) => b.total - a.total)
        .map((a) => ({
          codigo: a.codigo,
          nombre: a.nombre,
          total: a.total,
          ipressAfectadas: a.ipressSet.size,
          pct: totalCasos > 0 ? Number(((a.total / totalCasos) * 100).toFixed(1)) : 0,
        })),
      porMicrored: Array.from(porMicrored.values())
        .sort((a, b) => b.total - a.total)
        .map((m) => ({
          microred: m.microred,
          total: m.total,
          ipressCount: m.ipressSet.size,
          pct: totalCasos > 0 ? Number(((m.total / totalCasos) * 100).toFixed(1)) : 0,
        })),
      porMes: Array.from(porMes.values()).sort((a, b) => a.key.localeCompare(b.key)),
      rankingIpress,
    },
    validationNotes: isAlertaFormat
      ? `Alertas de Morbilidad actualizadas desde Drive: ${totalCasos.toLocaleString('es-PE')} casos en ${porAlerta.size} alertas y ${establishments.size} Establecimientos de Salud.`
      : `Morbilidades CIE-10: ${publicRows.length} agrupaciones desde ${rawRows.length} registros.`,
  };
}

// =========================================================================
// 2. CONTROL DE CALIDAD PARSER (Control de Calidad Adulto (Observaciones).xlsx)
// =========================================================================
function classifyQualitySeverity(obsText: string): 'Crítico' | 'Alto' | 'Moderado' | 'Leve' | 'Conforme' {
  const t = normText(obsText);
  if (!t || t === 'conforme' || t.includes('sin observacion') || t.includes('sin error')) {
    return 'Conforme';
  }
  if (
    t.includes('fecha') ||
    t.includes('duplic') ||
    t.includes('edad no permitida') ||
    t.includes('dni') ||
    t.includes('no se utiliza')
  ) {
    return 'Crítico';
  }
  if (
    t.includes('verificar') ||
    t.includes('valor lab') ||
    t.includes('corregir') ||
    t.includes('debe tener') ||
    t.includes('inconsis')
  ) {
    return 'Alto';
  }
  if (t.includes('falta peso') || t.includes('falta talla') || t.includes('falta')) {
    return 'Moderado';
  }
  return 'Leve';
}

export function parseCalidadWorkbook(
  filePath: string,
  fileName: string,
  fileHash: string
): ParsedDirectDataset {
  const wb = readWorkbookFromFile(filePath);
  const preferredSheet =
    wb.SheetNames.find((s) => normText(s).includes('v_control_calidad')) ||
    wb.SheetNames.find((s) => normText(s).includes('calidad')) ||
    wb.SheetNames[0];
  const ws = wb.Sheets[preferredSheet];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
  if (!rawRows.length) {
    throw new Error('La hoja de control de calidad no contiene registros.');
  }

  const headers = Object.keys(rawRows[0] || {});
  const hasObsUnicaCol = headers.some((h) => normText(h) === 'obs_unica');
  const establishments = new Set<string>();
  const microredes = new Set<string>();

  const ipressMap = new Map<
    string,
    {
      microred: string;
      ipress: string;
      registrosEvaluados: number;
      conformes: number;
      observados: number;
      obsUnicas: number;
      tasaConformidad: number;
      principalObservacion: string;
      errorCounts: Record<string, number>;
      severidadCounts: Record<string, number>;
      profesionCounts: Record<string, number>;
    }
  >();

  const errorTypeCounts = new Map<string, number>();
  const severityCounts: Record<string, number> = {
    Crítico: 0,
    Alto: 0,
    Moderado: 0,
    Leve: 0,
    Conforme: 0,
  };
  const microredStats = new Map<string, { microred: string; observados: number; unicas: number; conformes: number; ipressSet: Set<string>; critAlt: number }>();
  const dailyMap = new Map<string, number>();
  const weekMap = new Map<string, number>();
  const profMap = new Map<string, number>();
  const upsMap = new Map<string, number>();
  const ageMap = new Map<string, number>();
  const staffSet = new Set<string>();
  const patientSet = new Set<string>();
  let totalObsUnicas = 0;
  let totalConformes = 0;
  let totalObservados = 0;
  let latestPeriod = new Date().toISOString().slice(0, 7);
  let horaActualizacion = '';

  const nominalRows: Record<string, unknown>[] = [];

  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i];
    if (!horaActualizacion && hasVal(r['Hora Actualizacion'])) {
      horaActualizacion = formatExcelDate(r['Hora Actualizacion']) || String(r['Hora Actualizacion']).slice(0, 20);
    }

    const obsRaw = String(r['OBSERVACIÓN'] ?? r['OBSERVACION'] ?? r['Tipo_Error'] ?? r['Observacion'] ?? '').trim();
    const tipoError = obsRaw || 'Sin observación';
    const severity = classifyQualitySeverity(tipoError);
    const isError = severity !== 'Conforme';
    const obsUnica = hasObsUnicaCol ? toNum(r['OBS_UNICA'], 0) : isError ? 1 : 0;

    // Strictly include ONLY unique observations when OBS_UNICA column exists
    if (hasObsUnicaCol && isError && obsUnica <= 0) {
      continue;
    }

    const microred = normalizeMicrored(r['Descripcion_MicroRed'] ?? r['MICRORED'] ?? r['Microred']);
    const ipress = String(r['Nombre_Establecimiento'] ?? r['IPRESS'] ?? r['Establecimiento'] ?? `C.S. ${microred}`).trim().slice(0, 120);
    const fechaAtencion = formatExcelDate(r['Fecha_Atencion'] ?? r['Fecha_Registro'] ?? r['Fecha']);
    const anio = r['Anio'] ? String(r['Anio']).trim() : '';
    const mes = r['Mes'] ? String(r['Mes']).trim().padStart(2, '0') : '';
    const periodo =
      /^\d{4}-\d{2}/.test(fechaAtencion)
        ? fechaAtencion.slice(0, 7)
        : anio && mes
        ? `${anio}-${mes}`
        : latestPeriod;
    if (/^\d{4}-\d{2}$/.test(periodo)) latestPeriod = periodo;

    const edadNum = hasVal(r['Edad_Reg'] ?? r['EDAD'] ?? r['Edad']) ? toNum(r['Edad_Reg'] ?? r['EDAD'] ?? r['Edad'], -1) : -1;
    const grupoEdad = edadNum >= 0 && edadNum <= 115 ? classifyAgeGroup(edadNum) : 'Sin dato';
    const profesion = String(r['Descripcion_Profesion'] ?? 'NO ESPECIFICADO').trim().slice(0, 80) || 'NO ESPECIFICADO';
    const ups = String(r['Descripcion_Ups'] ?? 'NO ESPECIFICADO').trim().slice(0, 80) || 'NO ESPECIFICADO';
    const semana = String(r['SEMANA_MES'] ?? 'SIN SEMANA').trim().slice(0, 40) || 'SIN SEMANA';

    const dniPersonal = String(r['Numero_Documento_Personal'] ?? r['DNI_Personal'] ?? '—').trim().slice(0, 20);
    const nombrePersonal = String(r['PROFESIONAL'] ?? r['Nombre_Personal'] ?? 'No especificado').trim().slice(0, 120);
    const dniPaciente = String(r['Numero_Documento_Paciente'] ?? r['DNI_Paciente'] ?? '—').trim().slice(0, 20);
    const nombrePaciente = String(r['PACIENTE'] ?? r['Nombre_Paciente'] ?? 'Paciente').trim().slice(0, 120);
    const lote = String(r['Lote'] ?? '—').trim().slice(0, 24);
    const hoja = String(r['Num_Pag'] ?? r['Hoja'] ?? '—').trim().slice(0, 16);
    const registro = String(r['Num_Reg'] ?? r['Registro'] ?? i + 1).trim().slice(0, 24);
    const codigoItem = String(r['Codigo_Item'] ?? '').trim().slice(0, 24);
    const descItem = String(r['Descripcion_Item'] ?? '').trim().slice(0, 120);
    const valorLab = String(r['Valor_Lab'] ?? '').trim().slice(0, 24);

    establishments.add(ipress);
    microredes.add(microred);
    severityCounts[severity] = (severityCounts[severity] || 0) + 1;

    if (isError) {
      totalObservados++;
      totalObsUnicas++;
      errorTypeCounts.set(tipoError, (errorTypeCounts.get(tipoError) || 0) + 1);
      if (dniPersonal !== '—' || nombrePersonal !== 'No especificado') {
        staffSet.add(dniPersonal !== '—' ? dniPersonal : nombrePersonal);
      }
      if (dniPaciente !== '—' || nombrePaciente !== 'Paciente') {
        patientSet.add(dniPaciente !== '—' ? dniPaciente : nombrePaciente);
      }
      if (fechaAtencion) {
        dailyMap.set(fechaAtencion, (dailyMap.get(fechaAtencion) || 0) + 1);
      }
      weekMap.set(semana, (weekMap.get(semana) || 0) + 1);
      profMap.set(profesion, (profMap.get(profesion) || 0) + 1);
      upsMap.set(ups, (upsMap.get(ups) || 0) + 1);
      ageMap.set(grupoEdad, (ageMap.get(grupoEdad) || 0) + 1);
    } else {
      totalConformes++;
    }

    const mrEntry = microredStats.get(microred) || {
      microred,
      observados: 0,
      unicas: 0,
      conformes: 0,
      ipressSet: new Set<string>(),
      critAlt: 0,
    };
    mrEntry.ipressSet.add(ipress);
    if (isError) {
      mrEntry.observados++;
      mrEntry.unicas++;
      if (severity === 'Crítico' || severity === 'Alto') mrEntry.critAlt++;
    } else {
      mrEntry.conformes++;
    }
    microredStats.set(microred, mrEntry);

    const ipKey = `${microred}__${ipress}`;
    const ipEntry = ipressMap.get(ipKey) || {
      microred,
      ipress,
      registrosEvaluados: 0,
      conformes: 0,
      observados: 0,
      obsUnicas: 0,
      tasaConformidad: 100,
      principalObservacion: 'Sin observaciones',
      errorCounts: {},
      severidadCounts: {},
      profesionCounts: {},
    };
    ipEntry.registrosEvaluados++;
    if (isError) {
      ipEntry.observados++;
      ipEntry.obsUnicas++;
      ipEntry.errorCounts[tipoError] = (ipEntry.errorCounts[tipoError] || 0) + 1;
      ipEntry.severidadCounts[severity] = (ipEntry.severidadCounts[severity] || 0) + 1;
      ipEntry.profesionCounts[profesion] = (ipEntry.profesionCounts[profesion] || 0) + 1;
    } else {
      ipEntry.conformes++;
    }
    ipressMap.set(ipKey, ipEntry);

    // Compact nominal record (unique observation only)
    nominalRows.push({
      fecha_deteccion: fechaAtencion || 'Sin fecha',
      periodo,
      microred,
      establecimiento: ipress,
      dni_personal: dniPersonal,
      nombre_personal: nombrePersonal,
      profesion,
      ups,
      semana,
      dni_paciente: dniPaciente,
      nombre_paciente: nombrePaciente,
      edad_paciente: edadNum >= 0 ? edadNum : '',
      lote,
      hoja,
      registro,
      codigo_item: codigoItem,
      descripcion_item: descItem,
      valor_lab: valorLab,
      tipo_error: tipoError,
      descripcion_observacion: descItem ? `${tipoError} · ${codigoItem} ${descItem}` : tipoError,
      nivel_gravedad: severity,
      estado_subsanacion: isError ? 'Pendiente' : 'Conforme',
    });
  }

  const publicRows = Array.from(ipressMap.values())
    .map((e) => {
      const topErr = Object.entries(e.errorCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Sin observaciones';
      const tasa = e.registrosEvaluados > 0 ? Number(((e.conformes / e.registrosEvaluados) * 100).toFixed(1)) : 0;
      return {
        microred: e.microred,
        ipress: e.ipress,
        registrosEvaluados: e.registrosEvaluados,
        conformes: e.conformes,
        observados: e.observados,
        obsUnicas: e.obsUnicas,
        tasaConformidad: tasa,
        principalObservacion: topErr,
        criticosAltos: (e.severidadCounts['Crítico'] || 0) + (e.severidadCounts['Alto'] || 0),
        moderados: e.severidadCounts['Moderado'] || 0,
        porProfesionMap: e.profesionCounts,
      };
    })
    .sort((a, b) => b.observados - a.observados);

  const topErrorTypes = Array.from(errorTypeCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([tipo, cantidad]) => ({
      tipo,
      cantidad,
      pct: totalObservados > 0 ? Number(((cantidad / totalObservados) * 100).toFixed(1)) : 0,
      gravedad: classifyQualitySeverity(tipo),
    }));

  const porMicrored = Array.from(microredStats.values())
    .sort((a, b) => b.observados - a.observados)
    .map((m) => ({
      microred: m.microred,
      observados: m.observados,
      obsUnicas: m.unicas,
      conformes: m.conformes,
      criticosAltos: m.critAlt,
      ipressCount: m.ipressSet.size,
      pct: totalObservados > 0 ? Number(((m.observados / totalObservados) * 100).toFixed(1)) : 0,
    }));

  const dailyEvolution = Array.from(dailyMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([fecha, errores]) => ({ fecha, errores }));

  const ageGroupOrder = ['30-34', '35-39', '40-44', '45-49', '50-54', '55-59', '<30', '60+', 'Sin dato'];
  const ageGroupCounts = ageGroupOrder
    .map((grp) => ({ grupo: grp, cantidad: ageMap.get(grp) || 0 }))
    .filter((g) => g.cantidad > 0);

  const weekOrder = ['PRIMERA SEMANA', 'SEGUNDA SEMANA', 'TERCERA SEMANA', 'CUARTA SEMANA', 'QUINTA SEMANA'];
  const porSemana = Array.from(weekMap.entries())
    .sort((a, b) => {
      const ia = weekOrder.indexOf(a[0]);
      const ib = weekOrder.indexOf(b[0]);
      if (ia >= 0 && ib >= 0) return ia - ib;
      return a[0].localeCompare(b[0]);
    })
    .map(([semana, cantidad]) => ({ semana, cantidad }));

  const porProfesion = Array.from(profMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([profesion, cantidad]) => ({
      profesion,
      cantidad,
      pct: totalObservados > 0 ? Number(((cantidad / totalObservados) * 100).toFixed(1)) : 0,
    }));

  const porUps = Array.from(upsMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([ups, cantidad]) => ({
      ups,
      cantidad,
      pct: totalObservados > 0 ? Number(((cantidad / totalObservados) * 100).toFixed(1)) : 0,
    }));

  const top3Sum = publicRows.slice(0, 3).reduce((s, r) => s + r.observados, 0);
  const totalEvaluados = totalObservados + totalConformes;

  return {
    module: 'calidad',
    fileName,
    fileHash,
    rowCount: totalObservados,
    duplicateCount: Math.max(0, rawRows.length - totalEvaluados),
    errorCount: totalObservados,
    establishmentCount: establishments.size,
    microredCount: microredes.size,
    columnHeaders: headers.slice(0, 40),
    publicRows: publicRows as unknown as Record<string, unknown>[],
    nominalRows,
    period: latestPeriod,
    summary: {
      totalEvaluados,
      totalObservados,
      totalObsUnicas: totalObsUnicas || totalObservados,
      totalConformes,
      tasaConformidad: totalEvaluados > 0 ? Number(((totalConformes / totalEvaluados) * 100).toFixed(1)) : 0,
      pacientesAfectados: patientSet.size,
      personalConErrores: staffSet.size,
      concentracionTop3Pct: totalObservados > 0 ? Number(((top3Sum / totalObservados) * 100).toFixed(1)) : 0,
      horaActualizacionDrive: horaActualizacion || null,
      filasOrigen: rawRows.length,
      soloObservacionesUnicas: hasObsUnicaCol,
      severityCounts,
      topErrorTypes,
      porMicrored,
      dailyEvolution,
      ageGroupCounts,
      porSemana,
      porProfesion,
      porUps,
    },
    validationNotes: `Control de Calidad actualizado desde Drive: ${totalObservados.toLocaleString('es-PE')} observaciones únicas en ${establishments.size} Establecimientos de Salud.`,
  };
}

// =========================================================================
// 3. SEGUIMIENTO NOMINAL PARSER (Seguimiento Nominal Adulto 2026.xlsx, 53k+ rows)
// =========================================================================
const CORE_ACTIVITIES: { col: number; key: string; label: string }[] = [
  { col: 10, key: 'vc_fr', label: 'Valoración Clínica' },
  { col: 11, key: 'exa_lab', label: 'Examen de Laboratorio' },
  { col: 13, key: 'pres_art', label: 'Presión Arterial' },
  { col: 16, key: 'cons_evs', label: 'Consejería EVS' },
  { col: 17, key: 'eval_nut', label: 'Evaluación Nutricional' },
  { col: 21, key: 'eval_oral', label: 'Salud Bucal (Oral)' },
  { col: 28, key: 'cons_sm', label: 'Consejería Salud Mental' },
  { col: 29, key: 'tam_vif', label: 'Tamizaje VIF' },
  { col: 30, key: 'tam_ad', label: 'Tamizaje Alcohol/Drogas' },
  { col: 31, key: 'tam_td', label: 'Tamizaje Depresión' },
  { col: 32, key: 'ag_visual', label: 'Evaluación Ocular' },
  { col: 49, key: 'tam_vih', label: 'Tamizaje VIH / Sífilis' },
];

export function parseSeguimientoWorkbook(
  filePath: string,
  fileName: string,
  fileHash: string
): ParsedDirectDataset {
  const wb = readWorkbookFromFile(filePath);
  const preferredSheet =
    wb.SheetNames.find((s) => normText(s).includes('seguimiento')) ||
    wb.SheetNames[0];
  const ws = wb.Sheets[preferredSheet];
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });

  // Detect header row dynamically (in Seguimiento Nominal Adulto 2026.xlsx it is row 13!)
  let headerRowIdx = 0;
  let maxFilled = 0;
  for (let i = 0; i < Math.min(25, aoa.length); i++) {
    const row = aoa[i] || [];
    const filled = row.filter((c) => hasVal(c)).length;
    const joined = row.map((c) => normText(c)).join(' ');
    if (joined.includes('dni') && (joined.includes('microred') || joined.includes('apellidos'))) {
      headerRowIdx = i;
      break;
    }
    if (filled > maxFilled) {
      maxFilled = filled;
      headerRowIdx = i;
    }
  }

  const headerRow = (aoa[headerRowIdx] || []).map((h) => String(h ?? '').trim());
  const normHeaders = headerRow.map((h) => normText(h));
  const findCol = (candidates: string[], fallback = -1): number => {
    for (const c of candidates) {
      const exact = normHeaders.findIndex((h) => h === c);
      if (exact >= 0) return exact;
    }
    for (const c of candidates) {
      const part = normHeaders.findIndex((h) => h.includes(c));
      if (part >= 0) return part;
    }
    return fallback;
  };

  // Detect "Actualizado:" metadata date in rows 0..headerRowIdx
  let actualizadoDrive = '';
  for (let i = 0; i < headerRowIdx; i++) {
    const row = aoa[i] || [];
    for (let j = 0; j < row.length - 1; j++) {
      if (normText(row[j]).includes('actualizado') && hasVal(row[j + 1])) {
        actualizadoDrive = formatExcelDate(row[j + 1]);
        break;
      }
    }
    if (actualizadoDrive) break;
  }

  const colMicrored = findCol(['microred'], 0);
  const colIpress = findCol(['es_atencion', 'establecimiento', 'ipress', 'eess'], 1);
  const colDni = findCol(['dni', 'documento'], 2);
  const colNombre = findCol(['apellidos_nombres', 'nombres', 'paciente'], 3);
  const colDireccion = findCol(['direccion', 'domicilio'], 4);
  const colFechaNac = findCol(['fecha_nacimiento', 'fec_nac'], 5);
  const colEdad = findCol(['edad'], 6);
  const colGenero = findCol(['genero', 'sexo'], 7);
  const colCumple = findCol(['cumplimiento_paquete', 'cumplimiento', 'condicion'], 56);
  const colObs = findCol(['observaciones', 'pendiente'], 57);
  const colMesCumple = findCol(['mes cumpleanos', 'mes cumple'], 58);

  const actCols = CORE_ACTIVITIES.map((a) => {
    const detected = normHeaders.findIndex((h) => h.includes(a.key.replace('_', ' ')) || h === `f_${a.key}`);
    return {
      ...a,
      idx: detected >= 0 ? detected : a.col < headerRow.length ? a.col : -1,
    };
  }).filter((a) => a.idx >= 0);

  const colCancer = [41, 42, 43, 44, 45, 46, 47].filter((i) => i < headerRow.length);

  const establishments = new Set<string>();
  const microredes = new Set<string>();

  const ipressMap = new Map<
    string,
    {
      microred: string;
      ipress: string;
      adultosAtendidos: number;
      paqueteCompleto: number;
      paqueteParcial: number;
      enRiesgo: number;
      sinAvance: number;
      pctSum: number;
      tamizajeEnt: number;
      saludMental: number;
      laboratorio: number;
      saludBucal: number;
      saludOcular: number;
      tamizajeVih: number;
      consejeriaEvs: number;
      cancer: number;
    }
  >();

  const mrMap = new Map<
    string,
    {
      microred: string;
      total: number;
      verde: number;
      ambar: number;
      naranja: number;
      rojo: number;
      pctSum: number;
    }
  >();

  const activityTotals: Record<string, number> = {};
  for (const a of actCols) activityTotals[a.key] = 0;
  let totalCancer = 0;

  const semaforoCounts = { verde: 0, ambar: 0, naranja: 0, rojo: 0 };
  const genderCounts: Record<string, number> = { Femenino: 0, Masculino: 0, 'No especificado': 0 };
  const ageMap = new Map<string, number>();
  const birthMonthCounts: Record<string, number> = {};

  const nominalRows: Record<string, unknown>[] = [];
  let totalRows = 0;
  let pctGlobalSum = 0;

  for (let i = headerRowIdx + 1; i < aoa.length; i++) {
    const r = aoa[i];
    if (!r || (!hasVal(r[colMicrored]) && !hasVal(r[colDni]))) continue;
    const rawMrNorm = normText(r[colMicrored]);
    const rawDniNorm = normText(r[colDni]);
    const rawNameNorm = normText(r[colNombre]);
    if (
      rawDniNorm === 'dni' ||
      rawDniNorm === 'documento' ||
      rawMrNorm === 'microred' ||
      rawNameNorm.includes('apellidos_nombres')
    ) {
      continue;
    }

    totalRows++;
    const microred = normalizeMicrored(r[colMicrored]);
    const ipress = String(r[colIpress] ?? `C.S. ${microred}`).trim().slice(0, 100) || `C.S. ${microred}`;
    const dni = String(r[colDni] ?? '—').trim().slice(0, 16);
    const nombre = String(r[colNombre] ?? 'Paciente').trim().slice(0, 110);
    const direccion = String(r[colDireccion] ?? '').trim().slice(0, 100);
    const fechaNac = formatExcelDate(r[colFechaNac]);
    const edad = Math.max(0, Math.round(toNum(r[colEdad], 0)));
    const rawGen = String(r[colGenero] ?? '').trim().toUpperCase();
    const genero = rawGen.startsWith('F') ? 'Femenino' : rawGen.startsWith('M') || rawGen.startsWith('H') ? 'Masculino' : 'No especificado';

    const mesNum = colMesCumple >= 0 ? Math.round(toNum(r[colMesCumple], 0)) : 0;
    const mesCumple =
      mesNum >= 1 && mesNum <= 12
        ? MONTH_NAMES_ES[mesNum - 1]
        : /^\d{4}-\d{2}/.test(fechaNac)
        ? MONTH_NAMES_ES[Number(fechaNac.slice(5, 7)) - 1] || 'Sin dato'
        : 'Sin dato';

    const cumpleRaw = String(r[colCumple] ?? '').trim().toUpperCase();
    const obsRaw = String(r[colObs] ?? '').trim();

    // Count completed core activities and build compact bitstring matching CORE_ACTIVITIES + cancer
    let doneCount = 0;
    const doneKeys: string[] = [];
    const actFlagsMap: Record<string, boolean> = {};
    let hasEnt = false;
    let hasSm = false;
    let hasLab = false;
    let hasOral = false;
    let hasOcular = false;
    let hasVih = false;
    let hasEvs = false;

    for (const a of actCols) {
      const done = hasVal(r[a.idx]);
      actFlagsMap[a.key] = done;
      if (done) {
        doneCount++;
        activityTotals[a.key] = (activityTotals[a.key] || 0) + 1;
        doneKeys.push(a.label);
        if (a.key === 'vc_fr' || a.key === 'pres_art') hasEnt = true;
        if (a.key === 'cons_sm' || a.key === 'tam_vif' || a.key === 'tam_ad' || a.key === 'tam_td') hasSm = true;
        if (a.key === 'exa_lab') hasLab = true;
        if (a.key === 'eval_oral') hasOral = true;
        if (a.key === 'ag_visual') hasOcular = true;
        if (a.key === 'tam_vih') hasVih = true;
        if (a.key === 'cons_evs') hasEvs = true;
      }
    }

    const hasCancer = colCancer.some((idx) => hasVal(r[idx]));
    if (hasCancer) totalCancer++;
    const actBitstring =
      CORE_ACTIVITIES.map((a) => (actFlagsMap[a.key] ? '1' : '0')).join('') +
      (hasCancer ? '1' : '0');

    // Capture sparse non-empty values for ALL 48 columns (8..55) from Seguimiento Nominal Adulto 2026.xlsx
    // Exact value (non-date) columns in Excel: 14 (Sistolica), 15 (V_Diastolica), 18 (Riesgo), 33 (O_Derecho), 34 (O_Izquierdo), 38 (Codigo/Método PF)
    const VALUE_COLS = new Set([14, 15, 18, 33, 34, 38]);
    const cellValues: Record<string, string> = {};
    for (let c = 8; c <= 55 && c < r.length; c++) {
      const rawCell = r[c];
      if (!hasVal(rawCell)) continue;
      if (VALUE_COLS.has(c)) {
        if (typeof rawCell === 'number') {
          cellValues[String(c)] = Number.isInteger(rawCell) ? String(rawCell) : String(Number(rawCell.toFixed(2)));
        } else {
          cellValues[String(c)] = String(rawCell).trim().slice(0, 32);
        }
      } else if (rawCell instanceof Date && !Number.isNaN(rawCell.getTime())) {
        const dStr = rawCell.toISOString().slice(0, 10);
        cellValues[String(c)] = `${dStr.slice(8, 10)}/${dStr.slice(5, 7)}/${dStr.slice(0, 4)}`;
      } else if (typeof rawCell === 'number' && rawCell > 30000 && rawCell < 80000) {
        const dStr = formatExcelDate(rawCell);
        if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
          cellValues[String(c)] = `${dStr.slice(8, 10)}/${dStr.slice(5, 7)}/${dStr.slice(0, 4)}`;
        } else {
          cellValues[String(c)] = dStr;
        }
      } else {
        const str = String(rawCell).trim();
        const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (isoMatch) {
          cellValues[String(c)] = `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
        } else {
          cellValues[String(c)] = str.slice(0, 32);
        }
      }
    }

    const totalProg = Math.max(1, actCols.length);
    const isCumple = cumpleRaw === 'CUMPLE' || cumpleRaw.includes('COMPLET');
    const pct = isCumple ? 100 : Number(((doneCount / totalProg) * 100).toFixed(1));
    const pendCount = isCumple ? 0 : Math.max(0, totalProg - doneCount);

    let estado: 'Cumplimiento completo' | 'Cumplimiento parcial' | 'En riesgo de incumplimiento' | 'Pendiente';
    let semKey: 'verde' | 'ambar' | 'naranja' | 'rojo';
    if (isCumple || pct >= 100) {
      estado = 'Cumplimiento completo';
      semKey = 'verde';
    } else if (pct >= 50) {
      estado = 'Cumplimiento parcial';
      semKey = 'ambar';
    } else if (pct > 0) {
      estado = 'En riesgo de incumplimiento';
      semKey = 'naranja';
    } else {
      estado = 'Pendiente';
      semKey = 'rojo';
    }

    semaforoCounts[semKey]++;
    pctGlobalSum += pct;
    genderCounts[genero] = (genderCounts[genero] || 0) + 1;
    const grp = classifyAgeGroup(edad || null);
    ageMap.set(grp, (ageMap.get(grp) || 0) + 1);
    birthMonthCounts[mesCumple] = (birthMonthCounts[mesCumple] || 0) + 1;

    establishments.add(ipress);
    microredes.add(microred);

    const mrEntry = mrMap.get(microred) || { microred, total: 0, verde: 0, ambar: 0, naranja: 0, rojo: 0, pctSum: 0 };
    mrEntry.total++;
    mrEntry[semKey]++;
    mrEntry.pctSum += pct;
    mrMap.set(microred, mrEntry);

    const ipKey = `${microred}__${ipress}`;
    const ipEntry = ipressMap.get(ipKey) || {
      microred,
      ipress,
      adultosAtendidos: 0,
      paqueteCompleto: 0,
      paqueteParcial: 0,
      enRiesgo: 0,
      sinAvance: 0,
      pctSum: 0,
      tamizajeEnt: 0,
      saludMental: 0,
      laboratorio: 0,
      saludBucal: 0,
      saludOcular: 0,
      tamizajeVih: 0,
      consejeriaEvs: 0,
      cancer: 0,
    };
    ipEntry.adultosAtendidos++;
    ipEntry.pctSum += pct;
    if (semKey === 'verde') ipEntry.paqueteCompleto++;
    else if (semKey === 'ambar') ipEntry.paqueteParcial++;
    else if (semKey === 'naranja') ipEntry.enRiesgo++;
    else ipEntry.sinAvance++;
    if (hasEnt) ipEntry.tamizajeEnt++;
    if (hasSm) ipEntry.saludMental++;
    if (hasLab) ipEntry.laboratorio++;
    if (hasOral) ipEntry.saludBucal++;
    if (hasOcular) ipEntry.saludOcular++;
    if (hasVih) ipEntry.tamizajeVih++;
    if (hasEvs) ipEntry.consejeriaEvs++;
    if (hasCancer) ipEntry.cancer++;
    ipressMap.set(ipKey, ipEntry);

    // Compact nominal record (keeps JSON lean & super fast to filter/paginate 53,066 rows!)
    nominalRows.push({
      dni,
      n: nombre,
      g: genero === 'Femenino' ? 'F' : genero === 'Masculino' ? 'M' : '',
      e: edad,
      fn: fechaNac,
      mc: mesCumple,
      d: direccion,
      mr: microred,
      ip: ipress,
      cp: isCumple ? 'CUMPLE' : cumpleRaw || 'NO CUMPLE',
      pr: totalProg,
      re: isCumple ? totalProg : doneCount,
      pe: pendCount,
      lp: isCumple ? 'Ninguna' : (obsRaw || 'Actividades pendientes').slice(0, 180),
      lr: doneKeys.join(', '),
      af: actBitstring,
      ...(Object.keys(cellValues).length > 0 ? { cv: cellValues } : {}),
      pc: pct,
      es: estado,
      sm: semKey,
    });
  }

  const publicRows = Array.from(ipressMap.values())
    .map((e) => {
      const pctCumplimiento = e.adultosAtendidos > 0 ? Number((e.pctSum / e.adultosAtendidos).toFixed(1)) : 0;
      const pctCompleto = e.adultosAtendidos > 0 ? Number(((e.paqueteCompleto / e.adultosAtendidos) * 100).toFixed(1)) : 0;
      return {
        microred: e.microred,
        ipress: e.ipress,
        adultosAtendidos: e.adultosAtendidos,
        paqueteCompleto: e.paqueteCompleto,
        paqueteIniciado: e.paqueteParcial,
        paqueteParcial: e.paqueteParcial,
        enRiesgo: e.enRiesgo,
        sinAvance: e.sinAvance,
        pendientesSeguimiento: e.paqueteParcial + e.enRiesgo + e.sinAvance,
        pctCumplimiento,
        pctCompleto,
        semaforo: semaforoFromPct(pctCumplimiento),
        tamizajeEnt: e.tamizajeEnt,
        saludMental: e.saludMental,
        laboratorio: e.laboratorio,
        saludBucal: e.saludBucal,
        saludOcular: e.saludOcular,
        tamizajeVih: e.tamizajeVih,
        consejeriaEvs: e.consejeriaEvs,
        cancer: e.cancer,
      };
    })
    .sort((a, b) => b.pctCumplimiento - a.pctCumplimiento);

  const porMicrored = Array.from(mrMap.values())
    .map((m) => ({
      microred: m.microred,
      total: m.total,
      verde: m.verde,
      ambar: m.ambar,
      naranja: m.naranja,
      rojo: m.rojo,
      pctCumplimiento: m.total > 0 ? Number((m.pctSum / m.total).toFixed(1)) : 0,
      pctCompleto: m.total > 0 ? Number(((m.verde / m.total) * 100).toFixed(1)) : 0,
      semaforo: semaforoFromPct(m.total > 0 ? (m.pctSum / m.total) : 0),
    }))
    .sort((a, b) => b.pctCumplimiento - a.pctCumplimiento);

  const actividadesCobertura = [
    ...actCols.map((a) => ({
      key: a.key,
      label: a.label,
      cantidad: activityTotals[a.key] || 0,
      pct: totalRows > 0 ? Number((((activityTotals[a.key] || 0) / totalRows) * 100).toFixed(1)) : 0,
      semaforo: semaforoFromPct(totalRows > 0 ? ((activityTotals[a.key] || 0) / totalRows) * 100 : 0),
    })),
    {
      key: 'cancer',
      label: 'Tamizaje Cáncer (VPH/IVAA/PAP/Mama/Próstata)',
      cantidad: totalCancer,
      pct: totalRows > 0 ? Number(((totalCancer / totalRows) * 100).toFixed(1)) : 0,
      semaforo: semaforoFromPct(totalRows > 0 ? (totalCancer / totalRows) * 100 : 0),
    },
  ].sort((a, b) => b.pct - a.pct);

  const ageOrder = ['30-34', '35-39', '40-44', '45-49', '50-54', '55-59', '<30', '60+', 'Sin dato'];
  const porGrupoEdad = ageOrder
    .map((grupo) => ({ grupo, cantidad: ageMap.get(grupo) || 0 }))
    .filter((g) => g.cantidad > 0);

  const porMesCumple = MONTH_NAMES_ES.map((mes) => ({
    mes,
    cantidad: birthMonthCounts[mes] || 0,
  }));

  const promedioAvance = totalRows > 0 ? Number((pctGlobalSum / totalRows).toFixed(1)) : 0;
  const period = actualizadoDrive && /^\d{4}-\d{2}/.test(actualizadoDrive)
    ? actualizadoDrive.slice(0, 7)
    : new Date().toISOString().slice(0, 7);

  return {
    module: 'pacientes',
    fileName,
    fileHash,
    rowCount: totalRows,
    duplicateCount: 0,
    errorCount: 0,
    establishmentCount: establishments.size,
    microredCount: microredes.size,
    columnHeaders: headerRow.slice(0, 60),
    publicRows: publicRows as unknown as Record<string, unknown>[],
    nominalRows,
    period,
    summary: {
      schemaVersion: 2,
      adultosAtendidos: totalRows,
      paquetesCompletos: semaforoCounts.verde,
      promedioAvance,
      actualizadoDrive: actualizadoDrive || null,
      semaforoCounts,
      porMicrored,
      porGenero: genderCounts,
      porGrupoEdad,
      porMesCumple,
      actividadesCobertura,
      compactFormat: true,
    },
    validationNotes: `Seguimiento Nominal actualizado desde Drive: ${totalRows.toLocaleString('es-PE')} adultos en ${establishments.size} Establecimientos de Salud (${semaforoCounts.verde.toLocaleString('es-PE')} completos, ${promedioAvance}% avance promedio).`,
  };
}

export function parseWorkbookForModule(
  module: DirectSyncModuleKey,
  filePath: string,
  fileName: string,
  fileHash: string
): ParsedDirectDataset {
  if (module === 'morbilidades') return parseMorbilidadesWorkbook(filePath, fileName, fileHash);
  if (module === 'calidad') return parseCalidadWorkbook(filePath, fileName, fileHash);
  return parseSeguimientoWorkbook(filePath, fileName, fileHash);
}
