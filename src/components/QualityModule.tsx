import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardCheck,
  Download,
  Filter,
  Medal,
  ShieldAlert,
  Sparkles,
  Stethoscope,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { fetchPublicBatchRows } from '../services/firestoreService';
import {
  downloadPublicCalidadNominalExcel,
  fetchPublicCalidadNominalDataset,
  fetchServerPublicDataset,
} from '../services/adminApiService';
import {
  AdminSessionState,
  ContentDocumentItem,
  DriveDocumentItem,
  MICROREDES_RIS,
  NominalRecord,
  PublicManifest,
  QualitySeverity,
  QualitySummaryRow,
  UserProfile,
} from '../types';

interface QualityModuleProps {
  manifest?: PublicManifest;
  user: UserProfile | null;
  adminSession: AdminSessionState;
  onOpenAuth: () => void;
  driveFiles: DriveDocumentItem[];
  manualDocs: ContentDocumentItem[];
  onPreviewFile: (file: DriveDocumentItem) => void;
}

interface SummaryErrorType {
  tipo: string;
  cantidad: number;
  pct: number;
  gravedad?: QualitySeverity;
}

interface SummaryMicrored {
  microred: string;
  observados: number;
  obsUnicas: number;
  conformes: number;
  criticosAltos: number;
  ipressCount: number;
  pct: number;
}

interface SummaryDaily {
  fecha: string;
  errores: number;
}

interface SummaryWeek {
  semana: string;
  cantidad: number;
}

interface SummaryProfession {
  profesion: string;
  cantidad: number;
  pct: number;
}

interface SummaryUps {
  ups: string;
  cantidad: number;
  pct: number;
}

interface SummaryAge {
  grupo: string;
  cantidad: number;
}

const SEVERITY_COLORS: Record<string, string> = {
  Crítico: '#DC2626',
  Alto: '#F07832',
  Moderado: '#F59E0B',
  Leve: '#3B82F6',
  Conforme: '#10B981',
};

const DYNAMIC_CHART_COLORS = [
  '#102A43', // Azul Marino Profundo
  '#0F766E', // Verde Azulado Clínico
  '#D97736', // Terracota Institucional
  '#335C81', // Azul Acero
  '#4A7C7E', // Salvia Petróleo
  '#B8863B', // Ocre Suave
  '#5B6E82', // Gris Pizarra Azulado
  '#2E6F65', // Verde Bosque Suave
  '#7A6F5D', // Topo Cálido
  '#64748B', // Pizarra Neutro
];

const AGE_PIE_COLORS = [
  '#102A43',
  '#0F766E',
  '#D97736',
  '#335C81',
  '#4A7C7E',
  '#B8863B',
  '#5B6E82',
  '#64748B',
];

function getSeverityBadge(sev: string): string {
  const s = (sev || '').toLowerCase();
  if (s === 'crítico' || s === 'critico') return 'bg-red-100 text-red-800 border-red-200';
  if (s === 'alto') return 'bg-orange-100 text-orange-800 border-orange-200';
  if (s === 'moderado') return 'bg-amber-100 text-amber-800 border-amber-200';
  return 'bg-blue-100 text-blue-800 border-blue-200';
}

function medalStyle(pos: number): string {
  if (pos === 1) return 'bg-amber-400 text-[#102A43] ring-2 ring-amber-200';
  if (pos === 2) return 'bg-slate-300 text-[#102A43] ring-2 ring-slate-200';
  if (pos === 3) return 'bg-[#F07832] text-white ring-2 ring-[#F07832]/30';
  return 'bg-[#102A43]/8 text-[#102A43]';
}

function formatMicroredLabel(mr: string): string {
  if (!mr) return '';
  if (/^externos?$/i.test(mr.trim())) return 'No pertenece a Red';
  return mr;
}

function formatDayOnly(dateStr: string): string {
  if (!dateStr) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  if (m) return String(Number(m[3]));
  const parts = dateStr.trim().split('-');
  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    if (/^\d{1,2}$/.test(last)) return String(Number(last));
  }
  return dateStr;
}

const NOMINAL_PAGE_SIZE = 20;

export const QualityModule: React.FC<QualityModuleProps> = ({
  manifest,
}) => {
  const [summaryRows, setSummaryRows] = useState<QualitySummaryRow[]>([]);
  const [localManifest, setLocalManifest] = useState<PublicManifest | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);

  // Filters
  const [filterMicrored, setFilterMicrored] = useState('Todas');
  const [filterIpress, setFilterIpress] = useState('Todos');
  const [filterTipoError, setFilterTipoError] = useState('Todos');
  const [filterProfesional, setFilterProfesional] = useState('Todos');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Nominal unique observations (publicly visible to all users)
  const [nominalRows, setNominalRows] = useState<NominalRecord[]>([]);
  const [nominalTotal, setNominalTotal] = useState(0);
  const [nominalTotalPages, setNominalTotalPages] = useState(1);
  const [nominalPage, setNominalPage] = useState(1);
  const [profesionalOptions, setProfesionalOptions] = useState<string[]>([]);
  const [nominalStats, setNominalStats] = useState<{
    severityCounts?: Record<string, number>;
    pacientesAfectados?: number;
    personalConErrores?: number;
    establecimientos?: number;
  }>({});
  const [loadingNominal, setLoadingNominal] = useState(false);
  const [nominalError, setNominalError] = useState('');
  const [exportingNominalExcel, setExportingNominalExcel] = useState(false);

  // Load public summary (fast server dataset first)
  useEffect(() => {
    let active = true;
    async function load() {
      setLoadingSummary(true);
      try {
        const srv = await fetchServerPublicDataset<QualitySummaryRow>('calidad_resumen');
        if (active && srv.rows?.length) {
          setSummaryRows(srv.rows);
          if (srv.manifest) setLocalManifest(srv.manifest);
          return;
        }
        if (manifest?.batchIds?.length) {
          const rows = await fetchPublicBatchRows<QualitySummaryRow>(manifest);
          if (active && rows.length) {
            setSummaryRows(rows);
            return;
          }
        }
        if (active) setSummaryRows([]);
      } catch {
        if (active) setSummaryRows([]);
      } finally {
        if (active) setLoadingSummary(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [manifest]);

  // Reset nominal page whenever filters change
  useEffect(() => {
    setNominalPage(1);
  }, [filterMicrored, filterIpress, filterTipoError, filterProfesional]);

  // Fetch public nominal unique observations (visible to everyone, strictly excludes zeros/conformes)
  useEffect(() => {
    let active = true;
    async function loadNominal() {
      setLoadingNominal(true);
      setNominalError('');
      try {
        const res = await fetchPublicCalidadNominalDataset({
          page: nominalPage,
          limit: NOMINAL_PAGE_SIZE,
          microred: filterMicrored,
          ipress: filterIpress,
          tipoError: filterTipoError,
          personal: filterProfesional,
        });
        if (!active) return;
        const rows = (res.rows || []).filter(
          (r) =>
            String(r.estado_subsanacion || '').toLowerCase() !== 'conforme' &&
            String(r.nivel_gravedad || '').toLowerCase() !== 'conforme' &&
            String(r.tipo_error || '').toLowerCase() !== 'sin observación' &&
            String(r.tipo_error || '').toLowerCase() !== 'sin observacion'
        );
        setNominalRows(rows);
        setNominalTotal(Number(res.total ?? rows.length));
        setNominalTotalPages(Math.max(1, Number(res.totalPages ?? 1)));
        if (Array.isArray(res.profesionales)) {
          setProfesionalOptions(res.profesionales);
        }
        setNominalStats(res.stats || {});
      } catch (err) {
        if (!active) return;
        setNominalRows([]);
        setNominalError(
          err instanceof Error
            ? err.message
            : 'No se pudo cargar el detalle nominal de observaciones.'
        );
      } finally {
        if (active) setLoadingNominal(false);
      }
    }
    loadNominal();
    return () => {
      active = false;
    };
  }, [
    nominalPage,
    filterMicrored,
    filterIpress,
    filterTipoError,
    filterProfesional,
  ]);

  const effectiveManifest = localManifest || manifest || null;
  const rawSummary = (effectiveManifest?.summary || {}) as Record<string, unknown>;

  const richSummary = useMemo(() => {
    const severityCounts = (rawSummary.severityCounts as Record<string, number>) || {};
    const topErrorTypes = (rawSummary.topErrorTypes as SummaryErrorType[]) || [];
    const porMicrored = (rawSummary.porMicrored as SummaryMicrored[]) || [];
    const dailyEvolution = (rawSummary.dailyEvolution as SummaryDaily[]) || [];
    const ageGroupCounts = (rawSummary.ageGroupCounts as SummaryAge[]) || [];
    const porSemana = (rawSummary.porSemana as SummaryWeek[]) || [];
    const porProfesion = (rawSummary.porProfesion as SummaryProfession[]) || [];
    const porUps = (rawSummary.porUps as SummaryUps[]) || [];

    const totalEvaluados = Number(rawSummary.totalEvaluados || 0);
    const totalObservados = Number(rawSummary.totalObservados || 0);
    const totalObsUnicas = Number(rawSummary.totalObsUnicas || totalObservados);
    const totalConformes = Number(rawSummary.totalConformes || 0);
    const tasaConformidad = Number(rawSummary.tasaConformidad || 0);
    const pacientesAfectados = Number(rawSummary.pacientesAfectados || 0);
    const personalConErrores = Number(rawSummary.personalConErrores || 0);
    const concentracionTop3Pct = Number(rawSummary.concentracionTop3Pct || 0);
    const horaActualizacionDrive = rawSummary.horaActualizacionDrive
      ? String(rawSummary.horaActualizacionDrive)
      : '';

    const criticosAltosTotal =
      Number(severityCounts['Crítico'] || 0) + Number(severityCounts['Alto'] || 0);

    const severitySlices = ['Crítico', 'Alto', 'Moderado', 'Leve', 'Conforme']
      .map((name) => ({
        name,
        value: Number(severityCounts[name] || 0),
        color: SEVERITY_COLORS[name],
      }))
      .filter((s) => s.value > 0);

    const peakDay = dailyEvolution.reduce(
      (max, curr) => (curr.errores > max.errores ? curr : max),
      { fecha: '—', errores: 0 }
    );

    return {
      totalEvaluados,
      totalObservados,
      totalObsUnicas,
      totalConformes,
      tasaConformidad,
      pacientesAfectados,
      personalConErrores,
      concentracionTop3Pct,
      horaActualizacionDrive,
      criticosAltosTotal,
      severityCounts,
      severitySlices,
      topErrorTypes,
      porMicrored,
      dailyEvolution,
      peakDay,
      ageGroupCounts,
      porSemana,
      porProfesion,
      porUps,
    };
  }, [rawSummary]);

  const ipressOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of summaryRows) {
      if (filterMicrored === 'Todas' || r.microred === filterMicrored) {
        if (r.ipress) set.add(r.ipress);
      }
    }
    return ['Todos', ...Array.from(set).sort()];
  }, [summaryRows, filterMicrored]);

  const errorTypeOptions = useMemo(() => {
    const set = new Set<string>();
    for (const t of richSummary.topErrorTypes) set.add(t.tipo);
    for (const r of summaryRows) {
      if (r.principalObservacion && r.principalObservacion !== 'Sin observaciones') {
        set.add(r.principalObservacion);
      }
    }
    return ['Todos', ...Array.from(set).sort()];
  }, [richSummary.topErrorTypes, summaryRows]);

  const filteredSummaryRows = useMemo(() => {
    const list: QualitySummaryRow[] = [];
    for (const r of summaryRows) {
      if (filterMicrored !== 'Todas' && r.microred !== filterMicrored) continue;
      if (filterIpress !== 'Todos' && r.ipress !== filterIpress) continue;
      if (
        filterTipoError !== 'Todos' &&
        !r.principalObservacion.toLowerCase().includes(filterTipoError.toLowerCase())
      ) {
        continue;
      }
      list.push(r);
    }

    list.sort((a, b) => b.observados - a.observados);
    return list;
  }, [summaryRows, filterMicrored, filterIpress, filterTipoError]);

  const summaryKpis = useMemo(() => {
    const isUnfiltered =
      filterMicrored === 'Todas' &&
      filterIpress === 'Todos' &&
      filterTipoError === 'Todos' &&
      filterProfesional === 'Todos';
    const hasNominalFilter = !isUnfiltered;
    const evaluados = filteredSummaryRows.reduce((s, r) => s + r.registrosEvaluados, 0);
    const observados = filteredSummaryRows.reduce((s, r) => s + r.observados, 0);
    const obsUnicas = filteredSummaryRows.reduce((s, r) => s + (r.obsUnicas ?? r.observados), 0);
    const critAlt = filteredSummaryRows.reduce((s, r) => s + (r.criticosAltos ?? 0), 0);
    const moderados = filteredSummaryRows.reduce((s, r) => s + (r.moderados ?? 0), 0);
    const top3Sum = filteredSummaryRows.slice(0, 3).reduce((s, r) => s + r.observados, 0);
    const concTop3 = observados > 0 ? Number(((top3Sum / observados) * 100).toFixed(1)) : 0;

    const nominalCritAlt =
      Number(nominalStats.severityCounts?.['Crítico'] || 0) +
      Number(nominalStats.severityCounts?.['Alto'] || 0);

    return {
      evaluados: isUnfiltered && richSummary.totalEvaluados ? richSummary.totalEvaluados : evaluados,
      observados:
        hasNominalFilter && nominalTotal >= 0
          ? nominalTotal
          : isUnfiltered && richSummary.totalObservados
          ? richSummary.totalObservados
          : observados,
      obsUnicas:
        hasNominalFilter && nominalTotal >= 0
          ? nominalTotal
          : isUnfiltered && richSummary.totalObsUnicas
          ? richSummary.totalObsUnicas
          : obsUnicas,
      criticosAltos:
        hasNominalFilter && nominalStats.severityCounts
          ? nominalCritAlt
          : isUnfiltered && richSummary.criticosAltosTotal
          ? richSummary.criticosAltosTotal
          : critAlt,
      moderados,
      ipressCount:
        hasNominalFilter && nominalStats.establecimientos !== undefined
          ? nominalStats.establecimientos
          : filteredSummaryRows.length,
      concentracionTop3: isUnfiltered && richSummary.concentracionTop3Pct ? richSummary.concentracionTop3Pct : concTop3,
    };
  }, [
    filteredSummaryRows,
    filterMicrored,
    filterIpress,
    filterTipoError,
    filterProfesional,
    richSummary,
    nominalTotal,
    nominalStats,
  ]);

  // Factual automated analysis highlights (public-safe, zero PII)
  const intelligentInsights = useMemo(() => {
    const highlights: string[] = [];
    const recommendations: string[] = [];
    const topErr = richSummary.topErrorTypes[0];
    const topMr = richSummary.porMicrored[0];
    const topIpress = [...summaryRows].sort((a, b) => b.observados - a.observados)[0];

    if (topErr) {
      highlights.push(
        `Error más frecuente: "${topErr.tipo}" concentra ${topErr.cantidad.toLocaleString('es-PE')} registros (${topErr.pct}% del total de observaciones).`
      );
      if (topErr.tipo.toUpperCase().includes('PESO') || topErr.tipo.toUpperCase().includes('TALLA')) {
        recommendations.push(
          'Reforzar el registro obligatorio de medidas antropométricas (peso y talla) en triaje antes del cierre de hoja HIS.'
        );
      }
    }
    if (topMr && topIpress) {
      highlights.push(
        `Incidencia territorial: La Microred ${topMr.microred} reúne ${topMr.observados.toLocaleString('es-PE')} observaciones (${topMr.pct}%), encabezada por ${topIpress.ipress} (${topIpress.observados.toLocaleString('es-PE')}).`
      );
    }
    if (richSummary.totalObservados > 0) {
      highlights.push(
        `Conteo depurado: Todas las cifras, gráficos y rankings contabilizan exclusivamente las ${richSummary.totalObservados.toLocaleString('es-PE')} observaciones únicas (sin duplicar ítems de la misma hoja HIS).`
      );
    }
    if (richSummary.peakDay.errores > 0) {
      highlights.push(
        `Pico diario registrado el día ${formatDayOnly(richSummary.peakDay.fecha)} con ${richSummary.peakDay.errores.toLocaleString('es-PE')} observaciones.`
      );
    }
    if (richSummary.porProfesion[0]) {
      highlights.push(
        `Grupo profesional con más observaciones: ${richSummary.porProfesion[0].profesion} (${richSummary.porProfesion[0].pct}%).`
      );
    }
    if (richSummary.criticosAltosTotal > 0) {
      recommendations.push(
        `Priorizar la subsanación inmediata de ${richSummary.criticosAltosTotal.toLocaleString('es-PE')} registros de severidad Crítica o Alta (edad no permitida, inconsistencias de valor LAB y verificaciones).`
      );
    }
    if (topIpress) {
      recommendations.push(
        `Focalizar asistencia técnica en ${topIpress.ipress} y los 3 primeros Establecimientos de Salud del ranking, que agrupan el ${summaryKpis.concentracionTop3}% de las observaciones.`
      );
    }
    return { highlights, recommendations };
  }, [richSummary, summaryRows, summaryKpis.concentracionTop3]);

  // Dynamic interpretations for every chart & ranking card
  const chartAnalyses = useMemo(() => {
    const totalObs = richSummary.totalObservados || summaryKpis.observados;

    // 1. Top 10 Tipos de Error
    let topErrors = '';
    if (richSummary.topErrorTypes.length > 0) {
      const e1 = richSummary.topErrorTypes[0];
      const e2 = richSummary.topErrorTypes[1];
      const top3Pct = richSummary.topErrorTypes
        .slice(0, 3)
        .reduce((s, e) => s + (Number(e.pct) || 0), 0)
        .toFixed(1);
      topErrors = e2
        ? `"${e1.tipo}" lidera con ${e1.cantidad.toLocaleString('es-PE')} registros (${e1.pct}%), seguido de "${e2.tipo}" (${e2.pct}%). Los 3 primeros errores concentran el ${top3Pct}% del total.`
        : `"${e1.tipo}" concentra ${e1.cantidad.toLocaleString('es-PE')} registros (${e1.pct}%) del total de observaciones.`;
    }

    // 2. Distribución por Severidad
    let severity = '';
    if (richSummary.severitySlices.length > 0) {
      const denom = richSummary.totalEvaluados || totalObs || 1;
      const critAltPct = ((richSummary.criticosAltosTotal / denom) * 100).toFixed(1);
      const topSlice = [...richSummary.severitySlices].sort((a, b) => b.value - a.value)[0];
      severity = `${topSlice.name} es el nivel predominante con ${topSlice.value.toLocaleString('es-PE')} casos; los registros Críticos y Altos representan el ${critAltPct}% y exigen subsanación prioritaria.`;
    }

    // 3. Evolución Diaria
    let daily = '';
    if (richSummary.dailyEvolution.length > 0 && richSummary.peakDay.errores > 0) {
      const avg = Math.round(
        richSummary.dailyEvolution.reduce((s, d) => s + d.errores, 0) /
          richSummary.dailyEvolution.length
      );
      const minDay = richSummary.dailyEvolution.reduce(
        (min, d) => (d.errores < min.errores ? d : min),
        richSummary.dailyEvolution[0]
      );
      daily = `El día ${formatDayOnly(richSummary.peakDay.fecha)} alcanzó el pico máximo (${richSummary.peakDay.errores.toLocaleString('es-PE')} obs.), frente a un promedio de ${avg.toLocaleString('es-PE')} por día y mínimo de ${minDay.errores.toLocaleString('es-PE')} el día ${formatDayOnly(minDay.fecha)}.`;
    }

    // 4. Por Semana
    let weekly = '';
    if (richSummary.porSemana.length > 0) {
      const peakW = richSummary.porSemana.reduce(
        (max, w) => (w.cantidad > max.cantidad ? w : max),
        richSummary.porSemana[0]
      );
      const wTotal = richSummary.porSemana.reduce((s, w) => s + w.cantidad, 0) || 1;
      const pct = ((peakW.cantidad / wTotal) * 100).toFixed(1);
      weekly = `${peakW.semana} concentra el mayor volumen con ${peakW.cantidad.toLocaleString('es-PE')} observaciones (${pct}% del mes), marcando el tramo de mayor riesgo de digitación.`;
    }

    // 5. Top Profesiones
    let professions = '';
    if (richSummary.porProfesion.length > 0) {
      const p1 = richSummary.porProfesion[0];
      const top2Pct = richSummary.porProfesion
        .slice(0, 2)
        .reduce((s, p) => s + (Number(p.pct) || 0), 0)
        .toFixed(1);
      professions = `${p1.profesion} registra la mayor incidencia (${p1.cantidad.toLocaleString('es-PE')} obs., ${p1.pct}%). Los 2 primeros grupos concentran el ${top2Pct}%, orientando las capacitaciones HIS.`;
    }

    // 6. Grupos de Edad
    let ages = '';
    if (richSummary.ageGroupCounts.length > 0) {
      const g1 = [...richSummary.ageGroupCounts].sort((a, b) => b.cantidad - a.cantidad)[0];
      const aTotal = richSummary.ageGroupCounts.reduce((s, g) => s + g.cantidad, 0) || 1;
      const pct = ((g1.cantidad / aTotal) * 100).toFixed(1);
      ages = `El grupo ${g1.grupo} acumula la mayor cantidad de observaciones (${g1.cantidad.toLocaleString('es-PE')}, ${pct}%), reflejando dónde se concentra el mayor flujo de atención adulta.`;
    }

    // 7. Ranking Top 3 Establecimientos de Salud
    let top3Ipress = '';
    if (filteredSummaryRows.length > 0) {
      const first = filteredSummaryRows[0];
      top3Ipress = `${first.ipress} lidera con ${first.observados.toLocaleString('es-PE')} observaciones y los 3 primeros Establecimientos de Salud reúnen el ${summaryKpis.concentracionTop3}% de la carga, siendo prioridad para asistencia técnica.`;
    }

    // 8. UPS
    let ups = '';
    if (richSummary.porUps.length > 0) {
      const u1 = richSummary.porUps[0];
      ups = `El servicio de ${u1.ups} concentra ${u1.cantidad.toLocaleString('es-PE')} observaciones (${u1.pct}%), representando el principal punto crítico de registro.`;
    }

    return { topErrors, severity, daily, weekly, professions, ages, top3Ipress, ups };
  }, [richSummary, filteredSummaryRows, summaryKpis.observados, summaryKpis.concentracionTop3]);

  const resetAllFilters = () => {
    setFilterMicrored('Todas');
    setFilterIpress('Todos');
    setFilterTipoError('Todos');
    setFilterProfesional('Todos');
  };

  const handleExportNominalExcel = async () => {
    setExportingNominalExcel(true);
    try {
      await downloadPublicCalidadNominalExcel({
        microred: filterMicrored,
        ipress: filterIpress,
        tipoError: filterTipoError,
        personal: filterProfesional,
      });
    } catch (err) {
      setNominalError(
        err instanceof Error ? err.message : 'No se pudo exportar el Excel nominal.'
      );
    } finally {
      setExportingNominalExcel(false);
    }
  };

  const hasData = summaryRows.length > 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="card-premium rounded-2xl p-5 sm:p-6 text-center">
        <h1 className="font-display text-xl sm:text-2xl font-bold text-[#102A43]">
          Control de Calidad HIS
        </h1>
      </div>

      {/* Filters Panel */}
      <section className="card-premium rounded-2xl p-4 sm:p-5 space-y-3 no-print">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-bold text-[#102A43]">
            <Filter className="w-4 h-4 text-[#F07832]" />
            <span>Filtros Dinámicos por Microred, Establecimiento de Salud, Error HIS y Profesional</span>
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              className="md:hidden inline-flex items-center gap-1 ml-1 px-2.5 py-1 rounded-lg bg-[#F8F7F2] border border-[#102A43]/15 text-[11.5px] font-semibold text-[#102A43] cursor-pointer"
            >
              <span>{mobileFiltersOpen ? 'Ocultar' : 'Mostrar'}</span>
              {mobileFiltersOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
          <button
            type="button"
            onClick={resetAllFilters}
            className="text-[12px] font-semibold text-[#F07832] hover:underline cursor-pointer"
          >
            Restablecer filtros
          </button>
        </div>

        <div className={`${mobileFiltersOpen ? 'grid' : 'hidden md:grid'} grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5`}>
          <select
            value={filterMicrored}
            onChange={(e) => {
              setFilterMicrored(e.target.value);
              setFilterIpress('Todos');
              setFilterProfesional('Todos');
            }}
            className="px-3 py-2 text-[12.5px] bg-white border border-[#102A43]/15 rounded-xl font-semibold text-[#102A43]"
          >
            <option value="Todas">Microred</option>
            {MICROREDES_RIS.map((mr) => (
              <option key={mr} value={mr}>
                {mr}
              </option>
            ))}
            <option value="Externos">No pertenece a Red</option>
          </select>

          <select
            value={filterIpress}
            onChange={(e) => {
              setFilterIpress(e.target.value);
              setFilterProfesional('Todos');
            }}
            className="px-3 py-2 text-[12.5px] bg-white border border-[#102A43]/15 rounded-xl font-semibold text-[#102A43]"
          >
            {ipressOptions.map((eess) => (
              <option key={eess} value={eess}>
                {eess === 'Todos' ? 'Establecimiento de Salud' : eess}
              </option>
            ))}
          </select>

          <select
            value={filterTipoError}
            onChange={(e) => setFilterTipoError(e.target.value)}
            className="px-3 py-2 text-[12.5px] bg-white border border-[#102A43]/15 rounded-xl font-semibold text-[#102A43]"
          >
            {errorTypeOptions.map((err) => (
              <option key={err} value={err}>
                {err === 'Todos' ? 'Tipo de error' : err}
              </option>
            ))}
          </select>

          <select
            value={filterProfesional}
            onChange={(e) => setFilterProfesional(e.target.value)}
            className="px-3 py-2 text-[12.5px] bg-white border border-[#102A43]/15 rounded-xl font-semibold text-[#102A43]"
          >
            <option value="Todos">Profesional</option>
            {profesionalOptions.map((prof) => (
              <option key={prof} value={prof}>
                {prof}
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* Dashboard y Ranking */}
      {loadingSummary ? (
        <div className="card-premium rounded-2xl p-10 text-center text-[#102A43]/65 text-sm">
          Cargando dashboard de Control de Calidad HIS...
          </div>
        ) : !hasData ? (
          <div className="card-premium rounded-2xl p-10 text-center">
            <ClipboardCheck className="w-10 h-10 text-[#102A43]/25 mx-auto mb-3" />
            <h2 className="font-display text-lg font-bold text-[#102A43]">
              Sin auditoría de Control de Calidad cargada aún
            </h2>
            <p className="text-[13.5px] text-[#102A43]/65 mt-1 max-w-lg mx-auto">
              El administrador puede sincronizar el archivo de Control de Calidad directamente desde
              Google Drive en el módulo de Administración.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* 6 Uniform Centered KPI Cards */}
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5 items-stretch">
              <div className="rounded-2xl p-4 bg-gradient-to-br from-[#102A43] to-[#1A4266] text-white shadow-md flex flex-col items-center justify-between text-center min-h-[122px]">
                <div className="w-full flex items-center justify-center gap-1.5 min-h-[28px]">
                  <AlertTriangle className="w-3.5 h-3.5 text-[#F07832] shrink-0" />
                  <span className="text-[10.5px] font-bold uppercase tracking-wide text-slate-200 leading-tight">
                    Total Observaciones
                  </span>
                </div>
                <p className="font-mono-tabular text-2xl sm:text-[28px] leading-none font-extrabold my-2">
                  {summaryKpis.observados.toLocaleString('es-PE')}
                </p>
                <span className="text-[11px] text-slate-300/80 min-h-[16px]">&nbsp;</span>
              </div>

              <div className="card-premium rounded-2xl p-4 border-l-4 border-l-red-500 flex flex-col items-center justify-between text-center min-h-[122px]">
                <div className="w-full flex items-center justify-center gap-1.5 min-h-[28px]">
                  <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                  <span className="text-[10.5px] font-bold uppercase tracking-wide text-[#102A43]/70 leading-tight">
                    Críticos + Altos
                  </span>
                </div>
                <p className="font-mono-tabular text-2xl sm:text-[28px] leading-none font-extrabold text-red-600 my-2">
                  {summaryKpis.criticosAltos.toLocaleString('es-PE')}
                </p>
                <span className="text-[11px] text-[#102A43]/60 min-h-[16px]">
                  Prioridad inmediata
                </span>
              </div>

              <div className="card-premium rounded-2xl p-4 border-l-4 border-l-[#F07832] flex flex-col items-center justify-between text-center min-h-[122px]">
                <div className="w-full flex items-center justify-center gap-1.5 min-h-[28px]">
                  <ClipboardCheck className="w-3.5 h-3.5 text-[#F07832] shrink-0" />
                  <span className="text-[10.5px] font-bold uppercase tracking-wide text-[#102A43]/70 leading-tight">
                    Moderados + Leves
                  </span>
                </div>
                <p className="font-mono-tabular text-2xl sm:text-[28px] leading-none font-extrabold text-[#F07832] my-2">
                  {Math.max(0, summaryKpis.observados - summaryKpis.criticosAltos).toLocaleString('es-PE')}
                </p>
                <span className="text-[11px] text-[#102A43]/60 min-h-[16px]">
                  Subsanación rutinaria
                </span>
              </div>

              <div className="card-premium rounded-2xl p-4 border-l-4 border-l-[#0F9D8F] flex flex-col items-center justify-between text-center min-h-[122px]">
                <div className="w-full flex items-center justify-center gap-1.5 min-h-[28px]">
                  <Building2 className="w-3.5 h-3.5 text-[#0B7A6F] shrink-0" />
                  <span className="text-[10.5px] font-bold uppercase tracking-wide text-[#102A43]/70 leading-tight">
                    Establecimientos de Salud Observados
                  </span>
                </div>
                <p className="font-mono-tabular text-2xl sm:text-[28px] leading-none font-extrabold text-[#102A43] my-2">
                  {summaryKpis.ipressCount.toLocaleString('es-PE')}
                </p>
                <span className="text-[11px] text-[#102A43]/60 min-h-[16px]">
                  Top 3 concentra {summaryKpis.concentracionTop3}%
                </span>
              </div>

              <div className="card-premium rounded-2xl p-4 border-l-4 border-l-amber-500 flex flex-col items-center justify-between text-center min-h-[122px]">
                <div className="w-full flex items-center justify-center gap-1.5 min-h-[28px]">
                  <Users className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span className="text-[10.5px] font-bold uppercase tracking-wide text-[#102A43]/70 leading-tight">
                    Pacientes Afectados
                  </span>
                </div>
                <p className="font-mono-tabular text-2xl sm:text-[28px] leading-none font-extrabold text-[#102A43] my-2">
                  {(
                    (filterMicrored !== 'Todas' ||
                      filterIpress !== 'Todos' ||
                      filterTipoError !== 'Todos' ||
                      filterProfesional !== 'Todos') &&
                    nominalStats.pacientesAfectados !== undefined
                      ? nominalStats.pacientesAfectados
                      : richSummary.pacientesAfectados
                  ).toLocaleString('es-PE')}
                </p>
                <span className="text-[11px] text-[#102A43]/60 min-h-[16px]">&nbsp;</span>
              </div>

              <div className="card-premium rounded-2xl p-4 border-l-4 border-l-emerald-600 flex flex-col items-center justify-between text-center min-h-[122px]">
                <div className="w-full flex items-center justify-center gap-1.5 min-h-[28px]">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span className="text-[10.5px] font-bold uppercase tracking-wide text-[#102A43]/70 leading-tight">
                    Personal Observado
                  </span>
                </div>
                <p className="font-mono-tabular text-2xl sm:text-[28px] leading-none font-extrabold text-[#102A43] my-2">
                  {(
                    (filterMicrored !== 'Todas' ||
                      filterIpress !== 'Todos' ||
                      filterTipoError !== 'Todos' ||
                      filterProfesional !== 'Todos') &&
                    nominalStats.personalConErrores !== undefined
                      ? nominalStats.personalConErrores
                      : richSummary.personalConErrores
                  ).toLocaleString('es-PE')}
                </p>
                <span className="text-[11px] text-[#102A43]/60 min-h-[16px]">
                  Profesionales con observaciones
                </span>
              </div>
            </div>

            {/* Banner de Análisis del Control de Calidad */}
            <section className="rounded-2xl bg-gradient-to-br from-[#102A43] via-[#153554] to-[#0B1F33] text-white p-5 sm:p-6 shadow-lg border border-[#102A43]">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-xl bg-[#F07832] text-white flex items-center justify-center shrink-0">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-display text-base sm:text-lg font-bold">
                    ANÁLISIS DEL CONTROL DE CALIDAD
                  </h2>
                  <p className="text-[12px] text-[#7FE3D8]">
                    Síntesis ejecutiva basada en{' '}
                    {richSummary.totalObservados.toLocaleString('es-PE')} observaciones registradas
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 text-[13px]">
                <div className="lg:col-span-7 bg-white/8 rounded-xl p-4 border border-white/10 space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#F07832]">
                    Hallazgos Principales
                  </p>
                  <ul className="space-y-1.5 text-slate-100/95 leading-relaxed">
                    {intelligentInsights.highlights.map((h, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <span className="text-[#F07832] font-bold">•</span>
                        <span>{h}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="lg:col-span-5 bg-white/8 rounded-xl p-4 border border-white/10 space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                    Acciones Recomendadas
                  </p>
                  <ul className="space-y-1.5 text-slate-100/95 leading-relaxed">
                    {intelligentInsights.recommendations.map((rec, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                        <span>{rec}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </section>

            {/* Row 1 Charts: Top Errors + Severity Donut */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
              <div className="xl:col-span-8 card-premium rounded-2xl p-5">
                <div className="mb-3">
                  <h3 className="font-display text-base font-bold text-[#102A43]">
                    Top 10 Tipos de Error / Observación HIS
                  </h3>
                </div>
                <div className="h-[340px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={richSummary.topErrorTypes.slice(0, 10)}
                      layout="vertical"
                      margin={{ top: 5, right: 56, left: 10, bottom: 5 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                      <XAxis type="number" tick={{ fontSize: 11.5, fill: '#102A43' }} />
                      <YAxis
                        type="category"
                        dataKey="tipo"
                        width={185}
                        tick={{ fontSize: 11, fill: '#102A43', fontWeight: 600 }}
                        tickFormatter={(v: string) => (v.length > 28 ? `${v.slice(0, 26)}…` : v)}
                      />
                      <Tooltip
                        formatter={(value: unknown) => [Number(value).toLocaleString('es-PE'), 'Observaciones']}
                        contentStyle={{ borderRadius: '12px', border: '1px solid #CBD5E1', fontSize: '12.5px' }}
                      />
                      <Bar
                        dataKey="cantidad"
                        radius={[0, 6, 6, 0]}
                        cursor="pointer"
                        onClick={(bar) => {
                          const p = (bar as unknown as { payload?: { tipo?: string } })?.payload;
                          if (p?.tipo) setFilterTipoError(String(p.tipo));
                        }}
                      >
                        {richSummary.topErrorTypes.slice(0, 10).map((entry, idx) => (
                          <Cell
                            key={`${entry.tipo}_${idx}`}
                            fill={DYNAMIC_CHART_COLORS[idx % DYNAMIC_CHART_COLORS.length]}
                          />
                        ))}
                        <LabelList
                          dataKey="cantidad"
                          position="right"
                          formatter={(v: unknown) => Number(v).toLocaleString('es-PE')}
                          style={{ fontSize: 11, fontWeight: 700, fill: '#102A43' }}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {chartAnalyses.topErrors && (
                  <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                      <Sparkles className="w-3.5 h-3.5" />
                    </span>
                    <p className="text-[12.5px] leading-relaxed text-[#102A43] font-medium">
                      {chartAnalyses.topErrors}
                    </p>
                  </div>
                )}
              </div>

              <div className="xl:col-span-4 card-premium rounded-2xl p-5 flex flex-col">
                <h3 className="font-display text-base font-bold text-[#102A43] mb-3">
                  Distribución por Severidad
                </h3>
                <div className="h-[240px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={richSummary.severitySlices}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={44}
                        outerRadius={72}
                        paddingAngle={2}
                        label={({ value }) => Number(value).toLocaleString('es-PE')}
                        labelLine={{ stroke: '#94A3B8', strokeWidth: 1 }}
                      >
                        {richSummary.severitySlices.map((s) => (
                          <Cell key={s.name} fill={s.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(val: unknown) => Number(val).toLocaleString('es-PE')}
                        contentStyle={{ borderRadius: '12px', fontSize: '12.5px' }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="space-y-1.5 mt-auto pt-2">
                  {richSummary.severitySlices.map((s) => {
                    const pct = richSummary.totalEvaluados > 0
                      ? ((s.value / richSummary.totalEvaluados) * 100).toFixed(1)
                      : '0.0';
                    return (
                      <div key={s.name} className="flex items-center justify-between text-[12.5px]">
                        <span className="inline-flex items-center gap-2 font-semibold text-[#102A43]">
                          <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: s.color }} />
                          {s.name}
                        </span>
                        <span className="font-mono-tabular font-bold text-[#102A43]">
                          {s.value.toLocaleString('es-PE')} <span className="text-[#102A43]/55 font-normal">({pct}%)</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
                {chartAnalyses.severity && (
                  <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                      <Sparkles className="w-3.5 h-3.5" />
                    </span>
                    <p className="text-[12.5px] leading-relaxed text-[#102A43] font-medium">
                      {chartAnalyses.severity}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Row 2 Chart: Daily Evolution (Full Width) */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
              <div className="xl:col-span-12 card-premium rounded-2xl p-5">
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div>
                    <h3 className="font-display text-base font-bold text-[#102A43]">
                      Evolución Diaria de Observaciones
                    </h3>
                    <p className="text-[12px] text-[#102A43]/60">
                      {richSummary.peakDay.errores > 0
                        ? `Pico máximo: Día ${formatDayOnly(richSummary.peakDay.fecha)} (${richSummary.peakDay.errores.toLocaleString('es-PE')} obs.)`
                        : 'Distribución por día de atención'}
                    </p>
                  </div>
                  <Calendar className="w-4 h-4 text-[#F07832] shrink-0 mt-1" />
                </div>
                <div className="h-[290px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={richSummary.dailyEvolution} margin={{ top: 24, right: 12, left: 0, bottom: 12 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                      <XAxis
                        dataKey="fecha"
                        tick={{ fontSize: 11, fill: '#102A43', fontWeight: 600 }}
                        tickFormatter={(v: string) => formatDayOnly(v)}
                      />
                      <YAxis tick={{ fontSize: 11.5, fill: '#102A43' }} />
                      <Tooltip
                        labelFormatter={(lbl) => `Día ${formatDayOnly(String(lbl))}`}
                        formatter={(value: unknown) => [Number(value).toLocaleString('es-PE'), 'Observaciones']}
                        contentStyle={{ borderRadius: '12px', fontSize: '12.5px' }}
                      />
                      <Bar dataKey="errores" radius={[4, 4, 0, 0]}>
                        {richSummary.dailyEvolution.map((entry) => (
                          <Cell
                            key={entry.fecha}
                            fill={
                              entry.fecha === richSummary.peakDay.fecha
                                ? '#F07832'
                                : '#1E4E79'
                            }
                          />
                        ))}
                        <LabelList
                          dataKey="errores"
                          position="top"
                          formatter={(v: unknown) => Number(v).toLocaleString('es-PE')}
                          style={{ fontSize: 9.5, fontWeight: 700, fill: '#102A43' }}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {chartAnalyses.daily && (
                  <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                      <Sparkles className="w-3.5 h-3.5" />
                    </span>
                    <p className="text-[12.5px] leading-relaxed text-[#102A43] font-medium">
                      {chartAnalyses.daily}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Row 3 Charts: Weeks + Profession + Age Groups */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              <div className="card-premium rounded-2xl p-5">
                <h3 className="font-display text-sm font-bold text-[#102A43] mb-3">
                  Observaciones por Semana del Mes
                </h3>
                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={richSummary.porSemana} margin={{ top: 22, right: 8, left: 0, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                      <XAxis
                        dataKey="semana"
                        tick={{ fontSize: 10, fill: '#102A43', fontWeight: 600 }}
                        tickFormatter={(v: string) => v.replace(' SEMANA', '')}
                      />
                      <YAxis tick={{ fontSize: 11, fill: '#102A43' }} />
                      <Tooltip formatter={(val: unknown) => [Number(val).toLocaleString('es-PE'), 'Obs.']} />
                      <Bar dataKey="cantidad" radius={[6, 6, 0, 0]}>
                        {richSummary.porSemana.map((w, idx) => (
                          <Cell
                            key={w.semana}
                            fill={DYNAMIC_CHART_COLORS[idx % DYNAMIC_CHART_COLORS.length]}
                          />
                        ))}
                        <LabelList
                          dataKey="cantidad"
                          position="top"
                          formatter={(v: unknown) => Number(v).toLocaleString('es-PE')}
                          style={{ fontSize: 10.5, fontWeight: 700, fill: '#102A43' }}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {chartAnalyses.weekly && (
                  <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                      <Sparkles className="w-3.5 h-3.5" />
                    </span>
                    <p className="text-[12px] leading-relaxed text-[#102A43] font-medium">
                      {chartAnalyses.weekly}
                    </p>
                  </div>
                )}
              </div>

              <div className="card-premium rounded-2xl p-5">
                <div className="flex items-center gap-2 mb-3">
                  <Stethoscope className="w-4 h-4 text-[#102A43]" />
                  <h3 className="font-display text-sm font-bold text-[#102A43]">
                    Top Profesiones Observadas
                  </h3>
                </div>
                <div className="space-y-2.5 max-h-[220px] overflow-y-auto pr-1">
                  {richSummary.porProfesion.slice(0, 7).map((p, idx) => {
                    const max = richSummary.porProfesion[0]?.cantidad || 1;
                    const w = Math.max(4, Math.round((p.cantidad / max) * 100));
                    return (
                      <div key={p.profesion} className="space-y-1">
                        <div className="flex items-center justify-between text-[12px] gap-2">
                          <span className="font-semibold text-[#102A43] truncate">
                            {idx + 1}. {p.profesion}
                          </span>
                          <span className="font-mono-tabular font-bold text-[#102A43] shrink-0">
                            {p.cantidad.toLocaleString('es-PE')} ({p.pct}%)
                          </span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-[#102A43]/8 overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${w}%`,
                              backgroundColor: DYNAMIC_CHART_COLORS[idx % DYNAMIC_CHART_COLORS.length],
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
                {chartAnalyses.professions && (
                  <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                      <Sparkles className="w-3.5 h-3.5" />
                    </span>
                    <p className="text-[12px] leading-relaxed text-[#102A43] font-medium">
                      {chartAnalyses.professions}
                    </p>
                  </div>
                )}
              </div>

              <div className="card-premium rounded-2xl p-5">
                <h3 className="font-display text-sm font-bold text-[#102A43] mb-2">
                  Grupos de Edad (Afectados)
                </h3>
                <div className="h-[185px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={richSummary.ageGroupCounts}
                        dataKey="cantidad"
                        nameKey="grupo"
                        cx="50%"
                        cy="50%"
                        innerRadius={32}
                        outerRadius={56}
                        paddingAngle={2}
                        label={({ value }) => Number(value).toLocaleString('es-PE')}
                        labelLine={{ stroke: '#94A3B8', strokeWidth: 1 }}
                      >
                        {richSummary.ageGroupCounts.map((g, i) => (
                          <Cell key={g.grupo} fill={AGE_PIE_COLORS[i % AGE_PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(val: unknown) => [Number(val).toLocaleString('es-PE'), 'Obs.']} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-[11px] mt-1">
                  {richSummary.ageGroupCounts.slice(0, 6).map((g, i) => (
                    <span key={g.grupo} className="inline-flex items-center gap-1 text-[#102A43]/80 font-medium">
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: AGE_PIE_COLORS[i % AGE_PIE_COLORS.length] }}
                      />
                      {g.grupo}: <strong className="font-mono-tabular">{g.cantidad.toLocaleString('es-PE')}</strong>
                    </span>
                  ))}
                </div>
                {chartAnalyses.ages && (
                  <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                      <Sparkles className="w-3.5 h-3.5" />
                    </span>
                    <p className="text-[12px] leading-relaxed text-[#102A43] font-medium">
                      {chartAnalyses.ages}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Podium Top 3 IPRESS + Ranking UPS */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
              <div className="xl:col-span-8 card-premium rounded-2xl p-5 flex flex-col">
                <div className="flex items-center gap-2 mb-4">
                  <Award className="w-5 h-5 text-[#F07832]" />
                  <h3 className="font-display text-base font-bold text-[#102A43]">
                    Ranking Top 3 Establecimientos con Más Observaciones
                  </h3>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                  {filteredSummaryRows.slice(0, 3).map((item, i) => {
                    const pos = i + 1;
                    return (
                      <button
                        key={`${item.microred}_${item.ipress}`}
                        type="button"
                        onClick={() => {
                          setFilterMicrored(item.microred);
                          setFilterIpress(item.ipress);
                        }}
                        className={`text-left p-4 rounded-xl border transition-all cursor-pointer hover:shadow-md ${
                          pos === 1
                            ? 'bg-gradient-to-br from-[#F07832]/12 to-amber-50 border-[#F07832]/40'
                            : 'bg-[#F8F7F2] border-[#102A43]/12'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-2">
                          <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold ${medalStyle(pos)}`}>
                            <Medal className="w-3 h-3" />#{pos}
                          </span>
                          <span className="text-[11px] font-semibold text-[#102A43]/60">
                            {formatMicroredLabel(item.microred)}
                          </span>
                        </div>
                        <p className="font-display text-[13.5px] font-bold text-[#102A43] line-clamp-2 min-h-[2.4rem]">
                          {item.ipress}
                        </p>
                        <div className="mt-2 flex items-baseline justify-between">
                          <span className="font-mono-tabular text-2xl font-extrabold text-[#102A43]">
                            {item.observados.toLocaleString('es-PE')}
                          </span>
                          <span className="text-[11px] font-mono-tabular font-semibold text-red-700">
                            {(item.criticosAltos ?? 0).toLocaleString('es-PE')} crít./alt.
                          </span>
                        </div>
                        <p className="text-[11px] text-[#102A43]/65 mt-1.5 truncate" title={item.principalObservacion}>
                          Principal: {item.principalObservacion}
                        </p>
                      </button>
                    );
                  })}
                </div>
                {chartAnalyses.top3Ipress && (
                  <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                      <Sparkles className="w-3.5 h-3.5" />
                    </span>
                    <p className="text-[12.5px] leading-relaxed text-[#102A43] font-medium">
                      {chartAnalyses.top3Ipress}
                    </p>
                  </div>
                )}
              </div>

              <div className="xl:col-span-4 card-premium rounded-2xl p-5 flex flex-col">
                <h3 className="font-display text-base font-bold text-[#102A43] mb-3">
                  Observaciones por UPS
                </h3>
                <div className="space-y-2.5 max-h-[240px] overflow-y-auto pr-1">
                  {richSummary.porUps.slice(0, 8).map((u, idx) => {
                    const maxUps = richSummary.porUps[0]?.cantidad || 1;
                    const barW = Math.max(6, Math.round((u.cantidad / maxUps) * 100));
                    const barColor = DYNAMIC_CHART_COLORS[idx % DYNAMIC_CHART_COLORS.length];
                    return (
                      <div key={u.ups} className="space-y-1 py-1 border-b border-[#102A43]/8 last:border-0">
                        <div className="flex items-center justify-between gap-2 text-[12px]">
                          <span className="font-semibold text-[#102A43] truncate inline-flex items-center gap-1.5 min-w-0">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: barColor }}
                            />
                            <span className="truncate">{idx + 1}. {u.ups}</span>
                          </span>
                          <span className="font-mono-tabular font-bold text-[#102A43] shrink-0">
                            {u.cantidad.toLocaleString('es-PE')} <span className="text-[#102A43]/55 font-normal">({u.pct}%)</span>
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-[#102A43]/8 overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${barW}%`, backgroundColor: barColor }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
                {chartAnalyses.ups && (
                  <div className="mt-auto pt-4">
                    <div className="rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                      <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                        <Sparkles className="w-3.5 h-3.5" />
                      </span>
                      <p className="text-[12px] leading-relaxed text-[#102A43] font-medium">
                        {chartAnalyses.ups}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Nominal Observaciones (Publicly visible to everyone, unique observations only) */}
            <section className="card-premium rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#102A43]/10 flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-display text-base font-bold text-[#102A43]">
                  Nominal Observaciones
                </h3>
                <button
                  type="button"
                  onClick={handleExportNominalExcel}
                  disabled={exportingNominalExcel || nominalTotal === 0}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-[12.5px] font-bold cursor-pointer no-print"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {exportingNominalExcel ? 'Generando Excel...' : 'Exportar Excel'}
                  </span>
                </button>
              </div>

              {loadingNominal ? (
                <div className="p-10 text-center text-[13px] text-[#102A43]/65">
                  Cargando nominal de observaciones...
                </div>
              ) : nominalError ? (
                <div className="p-8 text-center text-[13px] text-red-700 font-medium">
                  {nominalError}
                </div>
              ) : nominalRows.length === 0 ? (
                <div className="p-10 text-center text-[13px] text-[#102A43]/65">
                  No se encontraron observaciones únicas con los filtros seleccionados.
                </div>
              ) : (
                <>
                  {/* Mobile Cards */}
                  <div className="md:hidden divide-y divide-[#102A43]/10">
                    {nominalRows.map((row, idx) => {
                      const rowNum = (nominalPage - 1) * NOMINAL_PAGE_SIZE + idx + 1;
                      const sev = String(row.nivel_gravedad || 'Moderado');
                      return (
                        <div key={`cal_m_${rowNum}`} className="p-4 space-y-2 text-[12.5px]">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-mono-tabular text-[11px] font-bold text-[#102A43]/50 mr-1.5">
                                #{rowNum}
                              </span>
                              <span className="font-bold text-[#102A43]">
                                {String(row.nombre_paciente || '—')}
                              </span>
                              <p className="text-[11px] font-mono-tabular text-[#102A43]/65">
                                DNI: {String(row.dni_paciente || '—')} · Edad: {String(row.edad_paciente ?? '—')}
                              </p>
                            </div>
                            <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold border shrink-0 ${getSeverityBadge(sev)}`}>
                              {sev}
                            </span>
                          </div>
                          <div className="text-[11.5px] text-[#102A43]/80">
                            <span className="font-semibold">{formatMicroredLabel(String(row.microred || '—'))}</span>
                            {' · '}
                            <span>{String(row.establecimiento || '—')}</span>
                          </div>
                          <div className="text-[11.5px] text-[#102A43]/75">
                            <span className="font-semibold">Personal:</span>{' '}
                            {String(row.nombre_personal || '—')} ({String(row.profesion || '—')})
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] font-mono-tabular text-[#102A43]/65">
                            <span>Fecha: {String(row.fecha_deteccion || '—')}</span>
                            <span>Lote: {String(row.lote || '—')}</span>
                            <span>Hoja: {String(row.hoja || '—')}</span>
                            <span>Reg: {String(row.registro || '—')}</span>
                          </div>
                          <div className="p-2 rounded-lg bg-[#F8F7F2] border border-[#102A43]/10 text-[11.5px] text-[#102A43]">
                            <p className="font-bold">{String(row.tipo_error || 'Observación HIS')}</p>
                            {row.descripcion_observacion ? (
                              <p className="text-[#102A43]/75 mt-0.5">{String(row.descripcion_observacion)}</p>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Table */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[12.5px]">
                      <thead>
                        <tr className="bg-[#102A43] text-white text-[11.5px]">
                          <th className="px-3 py-3 font-bold text-center w-12">N.º</th>
                          <th className="px-3 py-3 font-bold whitespace-nowrap">Fecha</th>
                          <th className="px-3 py-3 font-bold">Microred / Establecimiento de Salud</th>
                          <th className="px-3 py-3 font-bold">Profesional / Profesión</th>
                          <th className="px-3 py-3 font-bold">Paciente / DNI</th>
                          <th className="px-3 py-3 font-bold whitespace-nowrap">Lote / Hoja / Reg.</th>
                          <th className="px-3 py-3 font-bold">Observación HIS</th>
                          <th className="px-3 py-3 font-bold text-center">Gravedad</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#102A43]/8">
                        {nominalRows.map((row, idx) => {
                          const rowNum = (nominalPage - 1) * NOMINAL_PAGE_SIZE + idx + 1;
                          const sev = String(row.nivel_gravedad || 'Moderado');
                          return (
                            <tr
                              key={`cal_d_${rowNum}`}
                              className={idx % 2 === 1 ? 'bg-[#F8F7F2]/60 hover:bg-[#F07832]/5' : 'bg-white hover:bg-[#F07832]/5'}
                            >
                              <td className="px-3 py-2.5 text-center font-mono-tabular text-[#102A43]/60 font-semibold">
                                {rowNum}
                              </td>
                              <td className="px-3 py-2.5 font-mono-tabular whitespace-nowrap text-[#102A43]/85">
                                {String(row.fecha_deteccion || '—')}
                              </td>
                              <td className="px-3 py-2.5 min-w-[180px]">
                                <p className="font-bold text-[#102A43] leading-snug">
                                  {String(row.establecimiento || '—')}
                                </p>
                                <p className="text-[11px] text-[#102A43]/60">
                                  {formatMicroredLabel(String(row.microred || '—'))}
                                </p>
                              </td>
                              <td className="px-3 py-2.5 min-w-[180px]">
                                <p className="font-semibold text-[#102A43] leading-snug">
                                  {String(row.nombre_personal || '—')}
                                </p>
                                <p className="text-[11px] text-[#102A43]/60">
                                  {String(row.profesion || '—')}
                                  {row.dni_personal ? ` · ${String(row.dni_personal)}` : ''}
                                </p>
                              </td>
                              <td className="px-3 py-2.5 min-w-[170px]">
                                <p className="font-semibold text-[#102A43] leading-snug">
                                  {String(row.nombre_paciente || '—')}
                                </p>
                                <p className="text-[11px] font-mono-tabular text-[#102A43]/60">
                                  DNI: {String(row.dni_paciente || '—')} · {String(row.edad_paciente ?? '—')} a.
                                </p>
                              </td>
                              <td className="px-3 py-2.5 font-mono-tabular text-[11.5px] whitespace-nowrap text-[#102A43]/80">
                                {String(row.lote || '—')} / {String(row.hoja || '—')} / {String(row.registro || '—')}
                              </td>
                              <td className="px-3 py-2.5 min-w-[230px] max-w-[340px]">
                                <p className="font-bold text-[#102A43] leading-snug">
                                  {String(row.tipo_error || '—')}
                                </p>
                                {row.descripcion_observacion &&
                                String(row.descripcion_observacion) !== String(row.tipo_error) ? (
                                  <p
                                    className="text-[11px] text-[#102A43]/65 mt-0.5 line-clamp-2"
                                    title={String(row.descripcion_observacion)}
                                  >
                                    {String(row.descripcion_observacion)}
                                  </p>
                                ) : null}
                              </td>
                              <td className="px-3 py-2.5 text-center">
                                <span className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold border whitespace-nowrap ${getSeverityBadge(sev)}`}>
                                  {sev}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Pagination Footer */}
                  <div className="px-5 py-3.5 bg-[#F8F7F2] border-t border-[#102A43]/10 flex flex-wrap items-center justify-between gap-3 text-[12.5px]">
                    <span className="text-[#102A43]/70 font-medium">
                      Mostrando{' '}
                      <strong className="font-mono-tabular text-[#102A43]">
                        {((nominalPage - 1) * NOMINAL_PAGE_SIZE + 1).toLocaleString('es-PE')}
                      </strong>
                      –
                      <strong className="font-mono-tabular text-[#102A43]">
                        {Math.min(nominalPage * NOMINAL_PAGE_SIZE, nominalTotal).toLocaleString('es-PE')}
                      </strong>{' '}
                      de{' '}
                      <strong className="font-mono-tabular text-[#102A43]">
                        {nominalTotal.toLocaleString('es-PE')}
                      </strong>{' '}
                      observaciones únicas
                    </span>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={nominalPage <= 1 || loadingNominal}
                        onClick={() => setNominalPage((p) => Math.max(1, p - 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#102A43]/15 font-semibold text-[#102A43] disabled:opacity-40 cursor-pointer"
                      >
                        <ChevronLeft className="w-4 h-4" />
                        <span>Anterior</span>
                      </button>
                      <span className="font-mono-tabular font-bold text-[#102A43] px-2">
                        Página {nominalPage} de {nominalTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={nominalPage >= nominalTotalPages || loadingNominal}
                        onClick={() => setNominalPage((p) => Math.min(nominalTotalPages, p + 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#102A43]/15 font-semibold text-[#102A43] disabled:opacity-40 cursor-pointer"
                      >
                        <span>Siguiente</span>
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </>
              )}
            </section>
          </div>
        )}
    </div>
  );
};
