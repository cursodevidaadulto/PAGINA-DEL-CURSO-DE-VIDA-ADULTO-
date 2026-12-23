import snapshotRaw from '../data/sirSanIgnacioSnapshot.json';
import {
  SirChartPoint,
  SirCmiMetric,
  SirCmiResponse,
  SirFichaTecnica,
  SirFilterHierarchyRow,
  SirFiltrosResponse,
  SirIndicatorSummary,
  SirTrendPoint,
} from '../types';

const SIR_DIRECT_BASE = 'https://sir.diresacajamarca.gob.pe/tablero_mando/api';
const ALLORIGINS_RAW_BASE = 'https://api.allorigins.win/raw?url=';
const ALLORIGINS_GET_BASE = 'https://api.allorigins.win/get?url=';
const CACHE_TTL_MS = 5 * 60 * 1000;

interface CompactEessSnapshot {
  r: Record<string, [number, number, number]>;
  rad: [number, number, number, number][];
  comp: [number, number, number, number][];
  lst: [number, number, number, number][];
}

interface SirSnapshotData {
  source: string;
  fetchedAt: string;
  anio: string;
  mesReciente: string;
  procesoControl: {
    FECHA_PROCESO?: string;
    ESTADO?: string;
    NOMBRE_PROCEDIMIENTO?: string;
    ANIO?: number;
    MES?: number;
  };
  provincia: string;
  filtrosRows: SirFilterHierarchyRow[];
  provincial: {
    resumen: SirIndicatorSummary[];
    cmi: SirCmiResponse;
    graficaMicrored: Record<string, SirChartPoint[]>;
    graficaDistrito: Record<string, SirChartPoint[]>;
    graficaEess: Record<string, SirChartPoint[]>;
    tendencia: Record<string, SirTrendPoint[]>;
  };
  microredes: Record<
    string,
    {
      resumen: SirIndicatorSummary[];
      cmi: SirCmiResponse;
      tendencia: Record<string, SirTrendPoint[]>;
    }
  >;
  distritos: Record<
    string,
    {
      resumen: SirIndicatorSummary[];
      cmi: SirCmiResponse;
    }
  >;
  eess: Record<string, CompactEessSnapshot>;
  fichas: Record<string, SirFichaTecnica>;
}

const SNAPSHOT = snapshotRaw as unknown as SirSnapshotData;

function formatCutDateShort(raw?: string): string {
  if (!raw) return '22/12/2026';
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return raw;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export const SIR_SNAPSHOT_SOURCE_LABEL = `SIR DIRESA Cajamarca (Corte oficial ${formatCutDateShort(
  SNAPSHOT.procesoControl?.FECHA_PROCESO
)})`;

export function getSirSnapshotMetadata(): {
  source: string;
  fetchedAt: string;
  fechaProceso: string;
  anio: string;
  mesReciente: string;
  microredesCount: number;
  eessCount: number;
} {
  const microredesCount = new Set(
    (SNAPSHOT.filtrosRows || []).map((r) => String(r.MICRORED || '').trim()).filter(Boolean)
  ).size;
  const eessCount = new Set(
    (SNAPSHOT.filtrosRows || []).map((r) => String(r.RENIPRESS || '').trim()).filter(Boolean)
  ).size;
  return {
    source: SIR_SNAPSHOT_SOURCE_LABEL,
    fetchedAt: SNAPSHOT.fetchedAt,
    fechaProceso: SNAPSHOT.procesoControl?.FECHA_PROCESO || SNAPSHOT.fetchedAt,
    anio: SNAPSHOT.anio || '2026',
    mesReciente: SNAPSHOT.mesReciente || '12',
    microredesCount,
    eessCount,
  };
}

let directCorsBlocked = false;
let proxyTemporarilyDownUntil = 0;

const sirCache = new Map<
  string,
  { expiresAt: number; source: string; fetchedAt: string; data: unknown }
>();

export interface SirQueryParams {
  curso?: string;
  subcurso?: string;
  anio?: string;
  mes?: string;
  provincia?: string;
  distrito?: string;
  red?: string;
  microred?: string;
  renipress?: string;
  ipress?: string;
  ris?: string;
  zona?: string;
  puerta_entrada?: string;
  puerta?: string;
  categoria?: string;
  grupo_etario?: string;
  indicador?: string;
  nivel?: string;
}

function cleanFilterVal(val?: string): string {
  const s = String(val || '').trim();
  if (!s) return '';
  if (['TODOS', 'TODAS', 'TODO', 'ALL', 'NA', 'N/A', '-'].includes(s.toUpperCase())) return '';
  return s;
}

function buildQuery(params: SirQueryParams): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const s = cleanFilterVal(String(v));
    if (!s) continue;
    sp.set(k, s);
  }
  return sp.toString();
}

async function fetchTextWithTimeout(url: string, timeoutMs: number): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function parseSirEnvelope<T>(rawText: string): T {
  const parsed = JSON.parse(rawText) as {
    ok?: boolean;
    data?: unknown;
    error?: string;
  };
  if (parsed && typeof parsed === 'object' && parsed.ok === false) {
    throw new Error(parsed.error || 'SIR DIRESA Cajamarca devolvió una respuesta inválida.');
  }
  if (parsed && typeof parsed === 'object' && 'data' in parsed && parsed.data !== undefined) {
    return parsed.data as T;
  }
  return parsed as unknown as T;
}

async function fetchSirViaAllOrigins(targetUrl: string): Promise<{ text: string; source: string }> {
  const encoded = encodeURIComponent(targetUrl);

  // Fast timeout so fallback to verified official snapshot happens promptly
  try {
    const rawText = await fetchTextWithTimeout(`${ALLORIGINS_RAW_BASE}${encoded}`, 4_500);
    if (rawText && rawText.trim().length > 0) {
      JSON.parse(rawText);
      return { text: rawText, source: 'SIR DIRESA Cajamarca (En vivo vía AllOrigins)' };
    }
  } catch {
    // Try wrapped /get endpoint once
  }

  const wrappedText = await fetchTextWithTimeout(`${ALLORIGINS_GET_BASE}${encoded}`, 4_500);
  const wrapper = JSON.parse(wrappedText) as { contents?: string };
  if (typeof wrapper?.contents === 'string' && wrapper.contents.trim().length > 0) {
    JSON.parse(wrapper.contents);
    return { text: wrapper.contents, source: 'SIR DIRESA Cajamarca (En vivo vía AllOrigins)' };
  }
  throw new Error('Proxy CORS no disponible.');
}

async function fetchSirJson<T>(
  endpoint: string
): Promise<{ source: string; fetchedAt: string; data: T; live: boolean }> {
  const targetUrl = `${SIR_DIRECT_BASE}${endpoint}`;

  const cached = sirCache.get(targetUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      source: cached.source,
      fetchedAt: cached.fetchedAt,
      data: cached.data as T,
      live: true,
    };
  }

  let rawText: string | null = null;
  let source = 'SIR DIRESA Cajamarca (En vivo)';

  // 1. Direct fetch attempt (short timeout, remember CORS block per session)
  if (!directCorsBlocked) {
    try {
      rawText = await fetchTextWithTimeout(targetUrl, 3_500);
    } catch (err) {
      if (err instanceof TypeError) {
        directCorsBlocked = true;
      }
      rawText = null;
    }
  }

  // 2. Automatic CORS proxy fallback via allorigins.win (with brief circuit breaker on timeout)
  if (rawText === null && Date.now() > proxyTemporarilyDownUntil) {
    try {
      const proxied = await fetchSirViaAllOrigins(targetUrl);
      rawText = proxied.text;
      source = proxied.source;
    } catch {
      // Back off proxy retries for 60s so filter switches stay instantaneous using official snapshot
      proxyTemporarilyDownUntil = Date.now() + 60_000;
      throw new Error('SIR_LIVE_UNAVAILABLE');
    }
  }

  if (rawText === null) {
    throw new Error('SIR_LIVE_UNAVAILABLE');
  }

  const unwrapped = parseSirEnvelope<T>(rawText);
  const fetchedAt = new Date().toISOString();

  sirCache.set(targetUrl, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    source,
    fetchedAt,
    data: unwrapped,
  });

  return {
    source,
    fetchedAt,
    data: unwrapped,
    live: true,
  };
}

// --- Real Official Snapshot Helpers (San Ignacio 2026: 7 microredes, 87 Establecimientos de Salud) ---

function expandCmiTuples(
  tuples: [number, number, number, number][],
  templates: SirCmiMetric[]
): SirCmiMetric[] {
  const byId = new Map(templates.map((t) => [Number(t.ID_INDICADOR), t]));
  return tuples.map(([id, meta, avance, cobertura]) => {
    const tpl = byId.get(Number(id));
    return {
      ID_INDICADOR: id,
      ETIQUETA: tpl?.ETIQUETA,
      NOMBRE_INDICADOR: tpl?.NOMBRE_INDICADOR || tpl?.INDICADOR || `Indicador ${id}`,
      META: meta,
      AVANCE: avance,
      SALDO: Math.max(0, meta - avance),
      COBERTURA: cobertura,
    };
  });
}

function resolveSnapshotResumen(params: SirQueryParams): SirIndicatorSummary[] {
  const mr = cleanFilterVal(params.microred).toUpperCase();
  const dist = cleanFilterVal(params.distrito).toUpperCase();
  const ren = cleanFilterVal(params.renipress || params.ipress);
  const mesStr = cleanFilterVal(params.mes);
  const mesNum = mesStr ? Number(mesStr) : 0;

  let base: SirIndicatorSummary[] = SNAPSHOT.provincial.resumen;

  if (ren && SNAPSHOT.eess[ren]) {
    const eessMap = SNAPSHOT.eess[ren].r;
    base = SNAPSHOT.provincial.resumen.map((tpl) => {
      const tuple = eessMap[String(tpl.ID_INDICADOR)];
      const meta = tuple ? tuple[0] : 0;
      const avance = tuple ? tuple[1] : 0;
      const cobertura = tuple ? tuple[2] : 0;
      return {
        ...tpl,
        META: meta,
        AVANCE: avance,
        COBERTURA: cobertura,
      };
    });
  } else if (mr && SNAPSHOT.microredes[mr]) {
    base = SNAPSHOT.microredes[mr].resumen;
  } else if (dist && SNAPSHOT.distritos[dist]) {
    base = SNAPSHOT.distritos[dist].resumen;
  }

  // If a specific month (1..12) is requested and we have the real monthly series, return exact month value
  if (!ren && mesNum >= 1 && mesNum <= 12) {
    const tendMap =
      mr && SNAPSHOT.microredes[mr]
        ? SNAPSHOT.microredes[mr].tendencia
        : SNAPSHOT.provincial.tendencia;
    return base.map((item) => {
      const series = tendMap[String(item.ID_INDICADOR)] || [];
      const point = series.find((p) => Number(p.MES) === mesNum);
      if (!point) return item;
      return {
        ...item,
        META: Number(point.META || item.META || 0),
        AVANCE: Number(point.AVANCE || 0),
        COBERTURA: Number(point.COBERTURA || 0),
      };
    });
  }

  return base;
}

function resolveSnapshotCmi(params: SirQueryParams): SirCmiResponse {
  const mr = cleanFilterVal(params.microred).toUpperCase();
  const dist = cleanFilterVal(params.distrito).toUpperCase();
  const ren = cleanFilterVal(params.renipress || params.ipress);
  const mesStr = cleanFilterVal(params.mes);
  const mesNum = mesStr ? Number(mesStr) : 0;

  let cmi: SirCmiResponse = SNAPSHOT.provincial.cmi;

  if (ren && SNAPSHOT.eess[ren]) {
    const entry = SNAPSHOT.eess[ren];
    const provCmi = SNAPSHOT.provincial.cmi;
    const rad = expandCmiTuples(entry.rad || [], provCmi.radiales || []);
    const comp = expandCmiTuples(entry.comp || [], provCmi.componentes || []);
    const lst = expandCmiTuples(entry.lst || [], provCmi.lista || []);
    const vel = (provCmi.velocimetros || []).map((v) => {
      const found = entry.r[String(v.ID_INDICADOR)];
      if (!found) return { ...v, META: 0, AVANCE: 0, SALDO: 0, COBERTURA: 0 };
      return {
        ...v,
        META: found[0],
        AVANCE: found[1],
        SALDO: Math.max(0, found[0] - found[1]),
        COBERTURA: found[2],
      };
    });
    return {
      lista: lst,
      velocimetros: vel,
      radiales: rad,
      componentes: comp,
    };
  }

  if (mr && SNAPSHOT.microredes[mr]) {
    cmi = SNAPSHOT.microredes[mr].cmi;
  } else if (dist && SNAPSHOT.distritos[dist]) {
    cmi = SNAPSHOT.distritos[dist].cmi;
  }

  if (mesNum >= 1 && mesNum <= 12) {
    const tendMap =
      mr && SNAPSHOT.microredes[mr]
        ? SNAPSHOT.microredes[mr].tendencia
        : SNAPSHOT.provincial.tendencia;
    const applyMonth = (arr: SirCmiMetric[]) =>
      arr.map((it) => {
        const series = tendMap[String(it.ID_INDICADOR)] || [];
        const pt = series.find((p) => Number(p.MES) === mesNum);
        if (!pt) return it;
        const meta = Number(pt.META || it.META || 0);
        const avance = Number(pt.AVANCE || 0);
        return {
          ...it,
          META: meta,
          AVANCE: avance,
          SALDO: Math.max(0, meta - avance),
          COBERTURA: Number(pt.COBERTURA || 0),
        };
      });
    return {
      lista: applyMonth(cmi.lista || []),
      velocimetros: applyMonth(cmi.velocimetros || []),
      radiales: applyMonth(cmi.radiales || []),
      componentes: applyMonth(cmi.componentes || []),
    };
  }

  return {
    lista: cmi.lista || [],
    velocimetros: cmi.velocimetros || [],
    radiales: cmi.radiales || [],
    componentes: cmi.componentes || [],
  };
}

function resolveSnapshotGrafica(params: SirQueryParams): SirChartPoint[] {
  const indId = cleanFilterVal(params.indicador) || '600';
  const rawNivel = cleanFilterVal(params.nivel).toLowerCase();
  const nivel = rawNivel === 'ipress' ? 'eess' : rawNivel || 'microred';
  const mr = cleanFilterVal(params.microred).toUpperCase();
  const dist = cleanFilterVal(params.distrito).toUpperCase();
  const ren = cleanFilterVal(params.renipress || params.ipress);

  if (nivel === 'distrito') {
    const list = SNAPSHOT.provincial.graficaDistrito[indId] || [];
    return dist ? list.filter((p) => String(p.ETIQUETA || '').toUpperCase() === dist) : list;
  }

  if (nivel === 'eess') {
    let list = SNAPSHOT.provincial.graficaEess[indId] || [];
    if (ren) {
      return list.filter((p) => String(p.CLAVE || '').trim() === ren);
    }
    if (mr || dist) {
      const allowedRens = new Set(
        SNAPSHOT.filtrosRows
          .filter(
            (r) =>
              (!mr || String(r.MICRORED || '').toUpperCase() === mr) &&
              (!dist || String(r.DISTRITO || '').toUpperCase() === dist)
          )
          .map((r) => String(r.RENIPRESS || '').trim())
      );
      list = list.filter((p) => allowedRens.has(String(p.CLAVE || '').trim()));
    }
    return list;
  }

  if (nivel === 'zona' || nivel === 'puerta' || nivel === 'ris') {
    const keyField =
      nivel === 'zona'
        ? 'zona_sanitaria'
        : nivel === 'puerta'
        ? 'ipress_pta_entrada'
        : 'ris_nombre';
    const groups = new Map<string, { meta: number; avance: number }>();
    for (const r of SNAPSHOT.filtrosRows) {
      if (mr && String(r.MICRORED || '').toUpperCase() !== mr) continue;
      if (dist && String(r.DISTRITO || '').toUpperCase() !== dist) continue;
      if (ren && String(r.RENIPRESS || '').trim() !== ren) continue;
      const gKey = String((r as unknown as Record<string, unknown>)[keyField] || 'Sin asignar').trim();
      const eessTuple = SNAPSHOT.eess[String(r.RENIPRESS || '').trim()]?.r[indId];
      if (!eessTuple) continue;
      const prev = groups.get(gKey) || { meta: 0, avance: 0 };
      prev.meta += Number(eessTuple[0] || 0);
      prev.avance += Number(eessTuple[1] || 0);
      groups.set(gKey, prev);
    }
    return Array.from(groups.entries())
      .map(([ETIQUETA, v]) => ({
        ETIQUETA,
        CLAVE: null,
        META: v.meta,
        AVANCE: v.avance,
        COBERTURA: v.meta > 0 ? Number(((v.avance / v.meta) * 100).toFixed(2)) : 0,
      }))
      .sort((a, b) => b.COBERTURA - a.COBERTURA);
  }

  // Default: microred
  const list = SNAPSHOT.provincial.graficaMicrored[indId] || [];
  if (mr) {
    return list.filter((p) => String(p.ETIQUETA || '').toUpperCase() === mr);
  }
  return list;
}

function resolveSnapshotTendencia(params: SirQueryParams): SirTrendPoint[] {
  const indId = cleanFilterVal(params.indicador) || '600';
  const mr = cleanFilterVal(params.microred).toUpperCase();
  if (mr && SNAPSHOT.microredes[mr]?.tendencia?.[indId]) {
    return SNAPSHOT.microredes[mr].tendencia[indId];
  }
  return SNAPSHOT.provincial.tendencia[indId] || [];
}

// --- Public Synchronous Snapshot Getters (for instant zero-blank initial render) ---

export function getInitialSirSnapshot(params: SirQueryParams = {}): {
  source: string;
  fetchedAt: string;
  fechaProceso: string;
  anio: string;
  filtros: SirFiltrosResponse;
  resumen: SirIndicatorSummary[];
  cmi: SirCmiResponse;
  grafica: SirChartPoint[];
  tendencia: SirTrendPoint[];
} {
  return {
    source: SIR_SNAPSHOT_SOURCE_LABEL,
    fetchedAt: SNAPSHOT.fetchedAt,
    fechaProceso: SNAPSHOT.procesoControl?.FECHA_PROCESO || SNAPSHOT.fetchedAt,
    anio: SNAPSHOT.anio || '2026',
    filtros: { rows: SNAPSHOT.filtrosRows || [] },
    resumen: resolveSnapshotResumen(params),
    cmi: resolveSnapshotCmi(params),
    grafica: resolveSnapshotGrafica(params),
    tendencia: resolveSnapshotTendencia(params),
  };
}

export function getSnapshotIndicatorRowsForFirestore(): Array<{
  indicadorId: string;
  indicador: string;
  microred: string;
  ipress: string;
  numerador: number;
  denominador: number;
  metaPct: number;
  avancePct: number;
  estado: 'Óptimo' | 'En proceso' | 'Riesgo';
}> {
  const out: Array<{
    indicadorId: string;
    indicador: string;
    microred: string;
    ipress: string;
    numerador: number;
    denominador: number;
    metaPct: number;
    avancePct: number;
    estado: 'Óptimo' | 'En proceso' | 'Riesgo';
  }> = [];

  for (const ind of SNAPSHOT.provincial.resumen) {
    const meta = Number(ind.META || 0);
    const avance = Number(ind.AVANCE || 0);
    const pct = Number(ind.COBERTURA ?? (meta > 0 ? (avance / meta) * 100 : 0));
    const target = 75;
    out.push({
      indicadorId: String(ind.ID_INDICADOR),
      indicador: String(ind.NOMBRE_INDICADOR || '').replace(/\r?\n/g, ' ').trim(),
      microred: 'CONSOLIDADO SAN IGNACIO',
      ipress: 'Consolidado Provincia San Ignacio',
      numerador: avance,
      denominador: meta,
      metaPct: target,
      avancePct: Number(pct.toFixed(2)),
      estado: pct >= target ? 'Óptimo' : pct >= target * 0.7 ? 'En proceso' : 'Riesgo',
    });

    const mrList = SNAPSHOT.provincial.graficaMicrored[String(ind.ID_INDICADOR)] || [];
    for (const gm of mrList) {
      const mMeta = Number(gm.META || 0);
      const mAvance = Number(gm.AVANCE || 0);
      const mPct = Number(gm.COBERTURA ?? (mMeta > 0 ? (mAvance / mMeta) * 100 : 0));
      out.push({
        indicadorId: String(ind.ID_INDICADOR),
        indicador: String(ind.NOMBRE_INDICADOR || '').replace(/\r?\n/g, ' ').trim(),
        microred: String(gm.ETIQUETA || 'SAN IGNACIO'),
        ipress: `Consolidado Microred ${String(gm.ETIQUETA || '')}`,
        numerador: mAvance,
        denominador: mMeta,
        metaPct: target,
        avancePct: Number(mPct.toFixed(2)),
        estado: mPct >= target ? 'Óptimo' : mPct >= target * 0.7 ? 'En proceso' : 'Riesgo',
      });
    }
  }
  return out;
}

// --- Official SIR API Functions (Live direct → AllOrigins CORS proxy → Official real snapshot) ---

export async function fetchSirFiltros(): Promise<{
  source: string;
  fetchedAt: string;
  data: SirFiltrosResponse;
  isLive?: boolean;
}> {
  try {
    const res = await fetchSirJson<SirFiltrosResponse>('/filtros');
    return { source: res.source, fetchedAt: res.fetchedAt, data: res.data, isLive: true };
  } catch {
    return {
      source: SIR_SNAPSHOT_SOURCE_LABEL,
      fetchedAt: SNAPSHOT.fetchedAt,
      data: { rows: SNAPSHOT.filtrosRows || [] },
      isLive: false,
    };
  }
}

export async function fetchSirPeriodoReciente(): Promise<{
  source: string;
  fetchedAt: string;
  data: { ANIO?: number; MES?: number; anio?: number; mes?: number };
  isLive?: boolean;
}> {
  try {
    const res = await fetchSirJson<{ ANIO?: number; MES?: number; anio?: number; mes?: number }>(
      '/periodo_reciente'
    );
    return { source: res.source, fetchedAt: res.fetchedAt, data: res.data, isLive: true };
  } catch {
    return {
      source: SIR_SNAPSHOT_SOURCE_LABEL,
      fetchedAt: SNAPSHOT.fetchedAt,
      data: {
        ANIO: Number(SNAPSHOT.anio || 2026),
        MES: Number(SNAPSHOT.mesReciente || 12),
      },
      isLive: false,
    };
  }
}

export async function fetchSirProcesoControl(
  anio: string,
  mes: string,
  curso = '5'
): Promise<{
  source: string;
  fetchedAt: string;
  data: {
    FECHA_PROCESO?: string;
    ESTADO?: string;
    fecha_proceso?: string;
    estado?: string;
    NOMBRE_PROCEDIMIENTO?: string;
  };
  isLive?: boolean;
}> {
  const qs = buildQuery({
    anio,
    mes: mes && mes.toUpperCase() !== 'TODOS' ? mes : undefined,
    curso,
  });
  try {
    const res = await fetchSirJson<{
      FECHA_PROCESO?: string;
      ESTADO?: string;
      fecha_proceso?: string;
      estado?: string;
      NOMBRE_PROCEDIMIENTO?: string;
    }>(`/proceso_control?${qs}`);
    return { source: res.source, fetchedAt: res.fetchedAt, data: res.data, isLive: true };
  } catch {
    return {
      source: SIR_SNAPSHOT_SOURCE_LABEL,
      fetchedAt: SNAPSHOT.fetchedAt,
      data: {
        FECHA_PROCESO: SNAPSHOT.procesoControl?.FECHA_PROCESO || SNAPSHOT.fetchedAt,
        ESTADO: SNAPSHOT.procesoControl?.ESTADO || 'OK',
        NOMBRE_PROCEDIMIENTO: SNAPSHOT.procesoControl?.NOMBRE_PROCEDIMIENTO,
      },
      isLive: false,
    };
  }
}

export async function fetchSirResumen(
  params: SirQueryParams
): Promise<{ source: string; fetchedAt: string; data: SirIndicatorSummary[]; isLive?: boolean }> {
  const qs = buildQuery({ curso: '5', ...params });
  try {
    const res = await fetchSirJson<SirIndicatorSummary[] | { rows?: SirIndicatorSummary[] }>(
      `/resumen?${qs}`
    );
    const rows = Array.isArray(res.data) ? res.data : res.data?.rows || [];
    if (rows.length > 0) {
      return { source: res.source, fetchedAt: res.fetchedAt, data: rows, isLive: true };
    }
  } catch {
    // Seamless fallback to verified official San Ignacio 2026 snapshot
  }
  return {
    source: SIR_SNAPSHOT_SOURCE_LABEL,
    fetchedAt: SNAPSHOT.fetchedAt,
    data: resolveSnapshotResumen(params),
    isLive: false,
  };
}

export async function fetchSirCmi(
  params: SirQueryParams
): Promise<{ source: string; fetchedAt: string; data: SirCmiResponse; isLive?: boolean }> {
  const qs = buildQuery({ curso: '5', ...params });
  try {
    const res = await fetchSirJson<SirCmiResponse>(`/cmi?${qs}`);
    const data: SirCmiResponse = {
      lista: Array.isArray(res.data?.lista) ? res.data.lista : [],
      velocimetros: Array.isArray(res.data?.velocimetros) ? res.data.velocimetros : [],
      radiales: Array.isArray(res.data?.radiales) ? res.data.radiales : [],
      componentes: Array.isArray(res.data?.componentes) ? res.data.componentes : [],
    };
    if (data.lista.length > 0 || data.radiales.length > 0 || data.velocimetros.length > 0) {
      return { source: res.source, fetchedAt: res.fetchedAt, data, isLive: true };
    }
  } catch {
    // Seamless fallback to verified official San Ignacio 2026 snapshot
  }
  return {
    source: SIR_SNAPSHOT_SOURCE_LABEL,
    fetchedAt: SNAPSHOT.fetchedAt,
    data: resolveSnapshotCmi(params),
    isLive: false,
  };
}

export async function fetchSirGrafica(
  params: SirQueryParams
): Promise<{ source: string; fetchedAt: string; data: SirChartPoint[]; isLive?: boolean }> {
  const qs = buildQuery({ curso: '5', ...params });
  try {
    const res = await fetchSirJson<SirChartPoint[] | { rows?: SirChartPoint[] }>(
      `/grafica?${qs}`
    );
    const rows = Array.isArray(res.data) ? res.data : res.data?.rows || [];
    if (rows.length > 0) {
      return { source: res.source, fetchedAt: res.fetchedAt, data: rows, isLive: true };
    }
  } catch {
    // Seamless fallback to verified official San Ignacio 2026 snapshot
  }
  return {
    source: SIR_SNAPSHOT_SOURCE_LABEL,
    fetchedAt: SNAPSHOT.fetchedAt,
    data: resolveSnapshotGrafica(params),
    isLive: false,
  };
}

export async function fetchSirTendencia(
  params: SirQueryParams
): Promise<{ source: string; fetchedAt: string; data: SirTrendPoint[]; isLive?: boolean }> {
  const qs = buildQuery({ curso: '5', ...params });
  try {
    const res = await fetchSirJson<SirTrendPoint[] | { rows?: SirTrendPoint[] }>(
      `/tendencia?${qs}`
    );
    const rows = Array.isArray(res.data) ? res.data : res.data?.rows || [];
    if (rows.length > 0) {
      return { source: res.source, fetchedAt: res.fetchedAt, data: rows, isLive: true };
    }
  } catch {
    // Seamless fallback to verified official San Ignacio 2026 snapshot
  }
  return {
    source: SIR_SNAPSHOT_SOURCE_LABEL,
    fetchedAt: SNAPSHOT.fetchedAt,
    data: resolveSnapshotTendencia(params),
    isLive: false,
  };
}

export async function fetchSirFicha(
  indicadorId: string
): Promise<{ source: string; fetchedAt: string; data: SirFichaTecnica; isLive?: boolean }> {
  try {
    const res = await fetchSirJson<SirFichaTecnica | SirFichaTecnica[]>(
      `/ficha?indicador=${encodeURIComponent(indicadorId)}`
    );
    const item = Array.isArray(res.data) ? res.data[0] || {} : res.data || {};
    if (Object.keys(item).length > 0) {
      return { source: res.source, fetchedAt: res.fetchedAt, data: item, isLive: true };
    }
  } catch {
    // Seamless fallback to verified official ficha técnica
  }
  return {
    source: SIR_SNAPSHOT_SOURCE_LABEL,
    fetchedAt: SNAPSHOT.fetchedAt,
    data: SNAPSHOT.fichas[String(indicadorId)] || {},
    isLive: false,
  };
}
