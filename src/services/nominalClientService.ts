import * as XLSX from 'xlsx';
import { SEGUIMIENTO_ACTIVITY_COLUMNS } from '../data/seguimientoColumns';
import {
  FollowupStatus,
  NominalFollowupRecord,
  NominalManifest,
  NominalRecord,
  SemaforoKey,
} from '../types';
import { CORE_ACTIVITIES } from './driveDirectParser';
import { fetchNominalModuleData } from './firestoreService';

const MONTH_SHORT_ES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

const BITSTRING_TO_COL_KEY: Record<number, string[]> = {
  0: ['val_clin'],
  1: ['exa_lab'],
  2: ['pres_art'],
  3: ['cons_evs'],
  4: ['eval_nut'],
  5: ['eval_oral'],
  6: ['cons_sm'],
  7: ['tam_vif'],
  8: ['tam_ad'],
  9: ['tam_td'],
  10: ['ag_visual'],
  11: ['tam_vih'],
  12: ['vph', 'ivaa', 'pap', 'mama', 'prostata', 'colon', 'piel'],
};

export interface NominalQueryOptions {
  page?: number;
  limit?: number;
  search?: string;
  microred?: string;
  ipress?: string;
  dni?: string;
  genero?: string;
  mesCumple?: string;
  condicion?: string;
  tipoError?: string;
  personal?: string;
  bdayWindow?: 'hoy' | '7' | '15';
  bdayPage?: number;
  bdayLimit?: number;
}

function normStr(v: unknown): string {
  return String(v ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function isEmptyFilter(val?: string): boolean {
  if (!val) return true;
  const n = normStr(val);
  return !n || n === 'todos' || n === 'todas' || n === 'all';
}

function classifyPatientCondition(row: Record<string, unknown>): 'CUMPLE' | 'NO CUMPLE' | 'SIN ATENCIONES' {
  const cp = normStr(row.cp ?? row.condicionPaquete ?? row.condicion_paquete ?? '');
  const re = Number(row.re ?? row.actividadesRealizadas ?? row.actividades_realizadas ?? 0);
  const pc = Number(row.pc ?? row.porcentajeCumplimiento ?? 0);
  const cv = (row.cv && typeof row.cv === 'object' ? row.cv : {}) as Record<string, string>;
  const hasAnyCell = Object.keys(cv).length > 0;

  if (cp === 'cumple' || cp.includes('complet') || pc >= 100) {
    return 'CUMPLE';
  }
  if (re === 0 && !hasAnyCell && (cp.includes('sin') || cp === '' || cp.includes('pend'))) {
    return 'SIN ATENCIONES';
  }
  if (re === 0 && !hasAnyCell) {
    return 'SIN ATENCIONES';
  }
  return 'NO CUMPLE';
}

function parseMonthFromDateStr(str: string): number | null {
  if (!str) return null;
  const s = str.trim();
  const ddmmyyyy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (ddmmyyyy) {
    const m = Number(ddmmyyyy[2]);
    if (m >= 1 && m <= 12) return m;
  }
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const m = Number(iso[2]);
    if (m >= 1 && m <= 12) return m;
  }
  return null;
}

function computeDaysUntilBirthday(
  fechaNac: string
): { diasRestantes: number; edadCumplir: number; diaMesCumple: string } | null {
  if (!fechaNac) return null;
  let y = 0;
  let m = 0;
  let d = 0;

  const iso = fechaNac.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dmy = fechaNac.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (iso) {
    y = Number(iso[1]);
    m = Number(iso[2]);
    d = Number(iso[3]);
  } else if (dmy) {
    d = Number(dmy[1]);
    m = Number(dmy[2]);
    y = Number(dmy[3]);
  } else {
    return null;
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let nextBday = new Date(today.getFullYear(), m - 1, d);
  if (nextBday < today) {
    nextBday = new Date(today.getFullYear() + 1, m - 1, d);
  }
  const diffDays = Math.round((nextBday.getTime() - today.getTime()) / 86_400_000);
  const edadCumplir = y > 1900 ? nextBday.getFullYear() - y : 0;
  const diaMesCumple = `${String(d).padStart(2, '0')} ${MONTH_SHORT_ES[m - 1]}`;
  return { diasRestantes: diffDays, edadCumplir, diaMesCumple };
}

function expandPatientRow(raw: NominalRecord, nro: number): NominalFollowupRecord {
  const rec = raw as Record<string, unknown>;
  const isCompact = 'mr' in rec || 'ip' in rec || 'n' in rec || 'cp' in rec;

  if (!isCompact) {
    return {
      nro,
      dni: String(rec.dni ?? rec.DNI ?? '—'),
      apellidosNombres: String(rec.apellidosNombres ?? rec.apellidos_nombres ?? rec.paciente ?? 'Paciente'),
      genero: String(rec.genero ?? rec.GENERO ?? 'No especificado'),
      edad: Number(rec.edad ?? rec.EDAD ?? 0),
      fechaNacimiento: String(rec.fechaNacimiento ?? rec.fecha_nacimiento ?? '—'),
      mesCumpleanos: String(rec.mesCumpleanos ?? rec.mes_cumpleanos ?? 'Sin dato'),
      direccion: String(rec.direccion ?? rec.DIRECCION ?? ''),
      microred: String(rec.microred ?? rec.MICRORED ?? 'San Ignacio'),
      establecimiento: String(rec.establecimiento ?? rec.ipress ?? '—'),
      condicionPaquete: String(rec.condicionPaquete ?? rec.condicion_paquete ?? 'NO CUMPLE'),
      actividadesProgramadas: Number(rec.actividadesProgramadas ?? 12),
      actividadesRealizadas: Number(rec.actividadesRealizadas ?? 0),
      actividadesPendientes: Number(rec.actividadesPendientes ?? 0),
      listaPendientes: String(rec.listaPendientes ?? ''),
      listaRealizadas: String(rec.listaRealizadas ?? ''),
      porcentajeCumplimiento: Number(rec.porcentajeCumplimiento ?? 0),
      estadoSeguimiento: (rec.estadoSeguimiento as FollowupStatus) || 'Pendiente',
      semaforo: (rec.semaforo as SemaforoKey) || 'rojo',
    };
  }

  const gRaw = String(rec.g ?? '').toUpperCase();
  const genero = gRaw === 'F' ? 'Femenino' : gRaw === 'M' ? 'Masculino' : 'No especificado';
  const af = String(rec.af ?? '');
  const cvRaw = rec.cv && typeof rec.cv === 'object' ? (rec.cv as Record<string, string>) : {};
  const actividadesDetalle: Record<string, boolean> = {};

  for (let idx = 0; idx < CORE_ACTIVITIES.length; idx++) {
    const done = af[idx] === '1';
    const mappedKeys = BITSTRING_TO_COL_KEY[idx] || [];
    for (const k of mappedKeys) actividadesDetalle[k] = done;
  }
  const hasCancer = af[CORE_ACTIVITIES.length] === '1';
  if (hasCancer) {
    actividadesDetalle['vph'] = Boolean(cvRaw['41']);
    actividadesDetalle['ivaa'] = Boolean(cvRaw['42']);
    actividadesDetalle['pap'] = Boolean(cvRaw['43']);
    actividadesDetalle['mama'] = Boolean(cvRaw['44']);
    actividadesDetalle['prostata'] = Boolean(cvRaw['45']);
    actividadesDetalle['colon'] = Boolean(cvRaw['46']);
    actividadesDetalle['piel'] = Boolean(cvRaw['47']);
  }

  // Also ensure any column that has a value in cv marks its key as done
  for (const col of SEGUIMIENTO_ACTIVITY_COLUMNS) {
    if (cvRaw[String(col.col)]) {
      actividadesDetalle[col.key] = true;
    }
  }

  return {
    nro,
    dni: String(rec.dni ?? '—'),
    apellidosNombres: String(rec.n ?? 'Paciente'),
    genero,
    edad: Number(rec.e ?? 0),
    fechaNacimiento: String(rec.fn ?? '—'),
    mesCumpleanos: String(rec.mc ?? 'Sin dato'),
    direccion: String(rec.d ?? ''),
    microred: String(rec.mr ?? 'San Ignacio'),
    establecimiento: String(rec.ip ?? '—'),
    condicionPaquete: String(rec.cp ?? 'NO CUMPLE'),
    actividadesProgramadas: Number(rec.pr ?? CORE_ACTIVITIES.length),
    actividadesRealizadas: Number(rec.re ?? 0),
    actividadesPendientes: Number(rec.pe ?? 0),
    listaPendientes: String(rec.lp ?? ''),
    listaRealizadas: String(rec.lr ?? ''),
    porcentajeCumplimiento: Number(rec.pc ?? 0),
    estadoSeguimiento: (rec.es as FollowupStatus) || 'Pendiente',
    semaforo: (rec.sm as SemaforoKey) || 'rojo',
    actividadesDetalle,
    actividadesValores: cvRaw,
  };
}

function filterPatients(rows: NominalRecord[], options?: NominalQueryOptions): NominalRecord[] {
  if (!options) return rows;
  const microredF = isEmptyFilter(options.microred) ? '' : normStr(options.microred);
  const ipressF = isEmptyFilter(options.ipress) ? '' : normStr(options.ipress);
  const dniF = (options.dni || '').trim().toLowerCase();
  const searchF = isEmptyFilter(options.search) ? '' : normStr(options.search);
  const generoF = isEmptyFilter(options.genero) ? '' : normStr(options.genero);
  const mesCumpleF = isEmptyFilter(options.mesCumple) ? '' : normStr(options.mesCumple);
  const condicionF = isEmptyFilter(options.condicion) ? '' : normStr(options.condicion);

  return rows.filter((raw) => {
    const r = raw as Record<string, unknown>;
    const mr = normStr(r.mr ?? r.microred);
    if (microredF && mr !== microredF) return false;

    const ip = normStr(r.ip ?? r.establecimiento ?? r.ipress);
    if (ipressF && ip !== ipressF) return false;

    const dni = String(r.dni ?? r.DNI ?? '').toLowerCase();
    if (dniF && !dni.includes(dniF)) return false;

    if (searchF) {
      const name = normStr(r.n ?? r.apellidosNombres ?? r.apellidos_nombres ?? r.paciente);
      if (!name.includes(searchF) && !dni.includes(searchF)) return false;
    }

    if (generoF) {
      const gRaw = normStr(r.g ?? r.genero ?? r.GENERO);
      const isF = gRaw.startsWith('f');
      const isM = gRaw.startsWith('m') || gRaw.startsWith('h');
      if (generoF.startsWith('f') && !isF) return false;
      if ((generoF.startsWith('m') || generoF.startsWith('h')) && !isM) return false;
    }

    if (mesCumpleF) {
      const mc = normStr(r.mc ?? r.mesCumpleanos ?? r.mes_cumpleanos);
      if (mc !== mesCumpleF) return false;
    }

    if (condicionF) {
      const cond = classifyPatientCondition(r);
      const condNorm = normStr(cond);
      if (condicionF.includes('sin') && condNorm !== 'sin atenciones') return false;
      if (condicionF.includes('no') && condNorm !== 'no cumple') return false;
      if (!condicionF.includes('no') && !condicionF.includes('sin') && condicionF.includes('cumpl') && condNorm !== 'cumple') {
        return false;
      }
    }

    return true;
  });
}

export async function queryPacientesNominalFromFirestore(options?: NominalQueryOptions): Promise<{
  manifest: NominalManifest | null;
  rows: NominalFollowupRecord[];
  total: number;
  page: number;
  totalPages: number;
  stats: {
    total: number;
    semaforoCounts: Record<string, number>;
    conditionCounts: {
      cumple: number;
      noCumple: number;
      sinAtenciones: number;
    };
    monthlySeries: {
      mes: string;
      iniciados: number;
      ejecutados: number;
      cumplieron: number;
    }[];
    componentCoverage: {
      label: string;
      cantidad: number;
      pct: number;
    }[];
    porMicrored: {
      microred: string;
      microredShort: string;
      total: number;
      cumple: number;
      noCumple: number;
      sinAtenciones: number;
      pctCumple: number;
    }[];
    birthdayAlerts: {
      total: number;
      hoy: number;
      prox7Dias: number;
      sinCumplir: number;
      window: 'hoy' | '7' | '15';
      filteredTotal: number;
      page: number;
      totalPages: number;
      items: (NominalFollowupRecord & {
        diasRestantes: number;
        edadCumplir: number;
        diaMesCumple: string;
        condicionSeguimiento: 'CUMPLE' | 'NO CUMPLE' | 'SIN ATENCIONES';
      })[];
    };
  };
}> {
  const { manifest, rows: allRows } = await fetchNominalModuleData('pacientes');
  const filtered = filterPatients(allRows, options);
  const total = filtered.length;

  const pageSize = Math.max(1, Math.min(200, Number(options?.limit || 50)));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(totalPages, Number(options?.page || 1)));
  const startIdx = (page - 1) * pageSize;
  const pageSlice = filtered
    .slice(startIdx, startIdx + pageSize)
    .map((r, i) => expandPatientRow(r, startIdx + i + 1));

  const semaforoCounts: Record<string, number> = { verde: 0, ambar: 0, naranja: 0, rojo: 0 };
  const conditionCounts = { cumple: 0, noCumple: 0, sinAtenciones: 0 };
  const monthlyIniciados = new Array<number>(12).fill(0);
  const monthlyEjecutados = new Array<number>(12).fill(0);
  const monthlyCumplieron = new Array<number>(12).fill(0);
  const compCounts = new Map<string, number>();
  const mrStats = new Map<
    string,
    { microred: string; total: number; cumple: number; noCumple: number; sinAtenciones: number }
  >();

  const bdayCandidates: {
    raw: NominalRecord;
    diasRestantes: number;
    edadCumplir: number;
    diaMesCumple: string;
    condicionSeguimiento: 'CUMPLE' | 'NO CUMPLE' | 'SIN ATENCIONES';
  }[] = [];
  let bdayHoy = 0;
  let bday7 = 0;
  let bdaySinCumplir = 0;

  for (let i = 0; i < filtered.length; i++) {
    const r = filtered[i] as Record<string, unknown>;
    const sem = String(r.sm ?? r.semaforo ?? 'rojo');
    semaforoCounts[sem] = (semaforoCounts[sem] || 0) + 1;

    const cond = classifyPatientCondition(r);
    if (cond === 'CUMPLE') conditionCounts.cumple++;
    else if (cond === 'NO CUMPLE') conditionCounts.noCumple++;
    else conditionCounts.sinAtenciones++;

    const mr = String(r.mr ?? r.microred ?? 'Externos');
    const mrEntry = mrStats.get(mr) || {
      microred: mr,
      total: 0,
      cumple: 0,
      noCumple: 0,
      sinAtenciones: 0,
    };
    mrEntry.total++;
    if (cond === 'CUMPLE') mrEntry.cumple++;
    else if (cond === 'NO CUMPLE') mrEntry.noCumple++;
    else mrEntry.sinAtenciones++;
    mrStats.set(mr, mrEntry);

    // Monthly series from cv["8"] (PAI Ini), cv["9"] (PAI Eje)
    const cv = (r.cv && typeof r.cv === 'object' ? r.cv : {}) as Record<string, string>;
    const iniM = parseMonthFromDateStr(cv['8'] || '');
    const ejeM = parseMonthFromDateStr(cv['9'] || '');
    if (iniM) monthlyIniciados[iniM - 1]++;
    if (ejeM) {
      monthlyEjecutados[ejeM - 1]++;
      if (cond === 'CUMPLE') monthlyCumplieron[ejeM - 1]++;
    } else if (cond === 'CUMPLE' && iniM) {
      monthlyCumplieron[iniM - 1]++;
    }

    // Component coverage from bitstring `af`
    const af = String(r.af ?? '');
    if (af) {
      for (let idx = 0; idx < CORE_ACTIVITIES.length; idx++) {
        if (af[idx] === '1') {
          const lbl = CORE_ACTIVITIES[idx].label;
          compCounts.set(lbl, (compCounts.get(lbl) || 0) + 1);
        }
      }
      if (af[CORE_ACTIVITIES.length] === '1') {
        compCounts.set('Tamizaje Cáncer', (compCounts.get('Tamizaje Cáncer') || 0) + 1);
      }
    }

    // Birthday alerts (next 15 days)
    const fn = String(r.fn ?? r.fechaNacimiento ?? '');
    const bday = computeDaysUntilBirthday(fn);
    if (bday && bday.diasRestantes >= 0 && bday.diasRestantes <= 15) {
      if (bday.diasRestantes === 0) bdayHoy++;
      if (bday.diasRestantes <= 7) bday7++;
      if (cond !== 'CUMPLE') bdaySinCumplir++;
      bdayCandidates.push({
        raw: filtered[i],
        diasRestantes: bday.diasRestantes,
        edadCumplir: bday.edadCumplir,
        diaMesCumple: bday.diaMesCumple,
        condicionSeguimiento: cond,
      });
    }
  }

  const bdayWindow = options?.bdayWindow || '15';
  const maxDays = bdayWindow === 'hoy' ? 0 : bdayWindow === '7' ? 7 : 15;
  const bdayFiltered = bdayCandidates
    .filter((b) => b.diasRestantes <= maxDays)
    .sort((a, b) => a.diasRestantes - b.diasRestantes || (a.condicionSeguimiento === 'CUMPLE' ? 1 : -1));

  const bdayLimit = Math.max(1, Math.min(60, Number(options?.bdayLimit || 24)));
  const bdayTotalPages = Math.max(1, Math.ceil(bdayFiltered.length / bdayLimit));
  const bdayPage = Math.max(1, Math.min(bdayTotalPages, Number(options?.bdayPage || 1)));
  const bdayStart = (bdayPage - 1) * bdayLimit;
  const bdayItems = bdayFiltered.slice(bdayStart, bdayStart + bdayLimit).map((item, idx) => ({
    ...expandPatientRow(item.raw, bdayStart + idx + 1),
    diasRestantes: item.diasRestantes,
    edadCumplir: item.edadCumplir,
    diaMesCumple: item.diaMesCumple,
    condicionSeguimiento: item.condicionSeguimiento,
  }));

  const monthlySeries = MONTH_SHORT_ES.map((mes, idx) => ({
    mes,
    iniciados: monthlyIniciados[idx],
    ejecutados: monthlyEjecutados[idx],
    cumplieron: monthlyCumplieron[idx],
  }));

  const componentCoverage = [
    ...CORE_ACTIVITIES.map((a) => {
      const cantidad = compCounts.get(a.label) || 0;
      return {
        label: a.label,
        cantidad,
        pct: total > 0 ? Number(((cantidad / total) * 100).toFixed(1)) : 0,
      };
    }),
    {
      label: 'Tamizaje Cáncer',
      cantidad: compCounts.get('Tamizaje Cáncer') || 0,
      pct: total > 0 ? Number((((compCounts.get('Tamizaje Cáncer') || 0) / total) * 100).toFixed(1)) : 0,
    },
  ].sort((a, b) => b.pct - a.pct);

  const porMicrored = Array.from(mrStats.values())
    .map((m) => ({
      microred: m.microred,
      microredShort: m.microred.replace('San José de Lourdes', 'S.J. Lourdes').replace('San Ignacio', 'S. Ignacio'),
      total: m.total,
      cumple: m.cumple,
      noCumple: m.noCumple,
      sinAtenciones: m.sinAtenciones,
      pctCumple: m.total > 0 ? Number(((m.cumple / m.total) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.pctCumple - a.pctCumple);

  return {
    manifest,
    rows: pageSlice,
    total,
    page,
    totalPages,
    stats: {
      total,
      semaforoCounts,
      conditionCounts,
      monthlySeries,
      componentCoverage,
      porMicrored,
      birthdayAlerts: {
        total: bdayCandidates.length,
        hoy: bdayHoy,
        prox7Dias: bday7,
        sinCumplir: bdaySinCumplir,
        window: bdayWindow,
        filteredTotal: bdayFiltered.length,
        page: bdayPage,
        totalPages: bdayTotalPages,
        items: bdayItems,
      },
    },
  };
}

export async function queryCalidadNominalFromFirestore(options?: NominalQueryOptions): Promise<{
  manifest: NominalManifest | null;
  rows: NominalRecord[];
  total: number;
  page: number;
  totalPages: number;
  profesionales: string[];
  stats: {
    total: number;
    severityCounts: Record<string, number>;
    pacientesAfectados: number;
    personalConErrores: number;
    establecimientos: number;
  };
}> {
  const { manifest, rows: allRows } = await fetchNominalModuleData('calidad');

  // Exclude conformes strictly
  const onlyErrors = allRows.filter(
    (r) =>
      String(r.estado_subsanacion || '').toLowerCase() !== 'conforme' &&
      String(r.nivel_gravedad || '').toLowerCase() !== 'conforme' &&
      String(r.tipo_error || '').toLowerCase() !== 'sin observación' &&
      String(r.tipo_error || '').toLowerCase() !== 'sin observacion'
  );

  const profSet = new Set<string>();
  for (const r of onlyErrors) {
    const p = String(r.nombre_personal ?? '').trim();
    if (p) profSet.add(p);
  }
  const profesionales = Array.from(profSet).sort((a, b) => a.localeCompare(b, 'es'));

  const microredF = isEmptyFilter(options?.microred) ? '' : normStr(options?.microred);
  const ipressF = isEmptyFilter(options?.ipress) ? '' : normStr(options?.ipress);
  const errorF = isEmptyFilter(options?.tipoError) ? '' : normStr(options?.tipoError);
  const persF = isEmptyFilter(options?.personal) ? '' : normStr(options?.personal);

  const filtered = onlyErrors.filter((r) => {
    if (microredF && normStr(r.microred) !== microredF) return false;
    if (ipressF && normStr(r.establecimiento) !== ipressF) return false;
    if (errorF && normStr(r.tipo_error) !== errorF) return false;
    if (persF && normStr(r.nombre_personal) !== persF) return false;
    return true;
  });

  const severityCounts: Record<string, number> = {};
  const pacSet = new Set<string>();
  const persSet = new Set<string>();
  const estSet = new Set<string>();

  for (const r of filtered) {
    const sev = String(r.nivel_gravedad || 'Leve');
    severityCounts[sev] = (severityCounts[sev] || 0) + 1;
    const pacKey = String(r.dni_paciente || r.nombre_paciente || '').trim();
    if (pacKey && pacKey !== '—') pacSet.add(pacKey);
    const persKey = String(r.dni_personal || r.nombre_personal || '').trim();
    if (persKey && persKey !== '—') persSet.add(persKey);
    const est = String(r.establecimiento || '').trim();
    if (est) estSet.add(est);
  }

  const total = filtered.length;
  const pageSize = Math.max(1, Math.min(200, Number(options?.limit || 50)));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(totalPages, Number(options?.page || 1)));
  const start = (page - 1) * pageSize;

  return {
    manifest,
    rows: filtered.slice(start, start + pageSize),
    total,
    page,
    totalPages,
    profesionales,
    stats: {
      total,
      severityCounts,
      pacientesAfectados: pacSet.size,
      personalConErrores: persSet.size,
      establecimientos: estSet.size,
    },
  };
}

export async function exportFilteredPacientesExcel(options?: NominalQueryOptions): Promise<void> {
  const { rows: allRows } = await fetchNominalModuleData('pacientes');
  const filtered = filterPatients(allRows, options);
  if (!filtered.length) {
    throw new Error('No hay pacientes con los filtros seleccionados para exportar.');
  }

  const exportRows = filtered.map((raw, idx) => {
    const p = expandPatientRow(raw, idx + 1);
    const rowObj: Record<string, string | number> = {
      Nro: p.nro,
      Microred: p.microred,
      'Establecimiento de Salud': p.establecimiento,
      DNI: p.dni,
      'Apellidos y Nombres': p.apellidosNombres,
      Dirección: p.direccion,
      'Fecha de Nacimiento': p.fechaNacimiento,
      Edad: p.edad,
      Género: p.genero,
      'Mes de Cumpleaños': p.mesCumpleanos,
      'Condición del Paquete': p.condicionPaquete,
      '% Avance': p.porcentajeCumplimiento,
      Realizadas: p.actividadesRealizadas,
      Pendientes: p.actividadesPendientes,
    };
    for (const col of SEGUIMIENTO_ACTIVITY_COLUMNS) {
      rowObj[col.shortLabel] = p.actividadesValores?.[String(col.col)] || '';
    }
    rowObj['Observaciones / Pendientes'] = p.listaPendientes;
    return rowObj;
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(exportRows);
  XLSX.utils.book_append_sheet(wb, ws, 'Seguimiento_Nominal');
  XLSX.writeFile(wb, `RIS_San_Ignacio_Seguimiento_Nominal_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export async function exportFilteredCalidadExcel(options?: NominalQueryOptions): Promise<void> {
  const res = await queryCalidadNominalFromFirestore({ ...options, page: 1, limit: 200 });
  const { rows: allRows } = await fetchNominalModuleData('calidad');
  const microredF = isEmptyFilter(options?.microred) ? '' : normStr(options?.microred);
  const ipressF = isEmptyFilter(options?.ipress) ? '' : normStr(options?.ipress);
  const errorF = isEmptyFilter(options?.tipoError) ? '' : normStr(options?.tipoError);
  const persF = isEmptyFilter(options?.personal) ? '' : normStr(options?.personal);

  const filtered = allRows.filter((r) => {
    const isErr =
      String(r.estado_subsanacion || '').toLowerCase() !== 'conforme' &&
      String(r.nivel_gravedad || '').toLowerCase() !== 'conforme';
    if (!isErr) return false;
    if (microredF && normStr(r.microred) !== microredF) return false;
    if (ipressF && normStr(r.establecimiento) !== ipressF) return false;
    if (errorF && normStr(r.tipo_error) !== errorF) return false;
    if (persF && normStr(r.nombre_personal) !== persF) return false;
    return true;
  });

  if (!filtered.length && !res.rows.length) {
    throw new Error('No hay observaciones con los filtros seleccionados para exportar.');
  }

  const exportRows = filtered.map((r, idx) => ({
    Nro: idx + 1,
    Fecha: String(r.fecha_deteccion ?? ''),
    Microred: String(r.microred ?? ''),
    'Establecimiento de Salud': String(r.establecimiento ?? ''),
    Profesional: String(r.nombre_personal ?? ''),
    'DNI Personal': String(r.dni_personal ?? ''),
    Profesión: String(r.profesion ?? ''),
    UPS: String(r.ups ?? ''),
    'DNI Paciente': String(r.dni_paciente ?? ''),
    Paciente: String(r.nombre_paciente ?? ''),
    Lote: String(r.lote ?? ''),
    Hoja: String(r.hoja ?? ''),
    Registro: String(r.registro ?? ''),
    Observación: String(r.tipo_error ?? ''),
    Gravedad: String(r.nivel_gravedad ?? ''),
  }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(exportRows);
  XLSX.utils.book_append_sheet(wb, ws, 'Control_Calidad_HIS');
  XLSX.writeFile(wb, `RIS_San_Ignacio_Nominal_Observaciones_${new Date().toISOString().slice(0, 10)}.xlsx`);
}
