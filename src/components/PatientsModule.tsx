import React, { useEffect, useMemo, useState } from 'react';
import {
  Cake,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  Eye,
  Filter,
  MapPin,
  MoveHorizontal,
  Search,
  Sparkles,
  UserX,
  Users,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  SEGUIMIENTO_ACTIVITY_COLUMNS,
  SEGUIMIENTO_ACTIVITY_GROUPS,
  SeguimientoActivityColumn,
} from '../data/seguimientoColumns';
import { fetchPublicBatchRows } from '../services/firestoreService';
import {
  exportFilteredPacientesExcel,
  queryPacientesNominalFromFirestore,
} from '../services/nominalClientService';
import {
  AdminSessionState,
  ContentDocumentItem,
  DriveDocumentItem,
  MICROREDES_RIS,
  NominalFollowupRecord,
  PatientSummaryRow,
  PublicManifest,
  SemaforoKey,
  UserProfile,
} from '../types';

interface PatientsModuleProps {
  manifest?: PublicManifest;
  user: UserProfile | null;
  adminSession: AdminSessionState;
  onOpenAuth: () => void;
  driveFiles: DriveDocumentItem[];
  manualDocs: ContentDocumentItem[];
  onPreviewFile: (file: DriveDocumentItem) => void;
}

const MONTHS_BIRTH = [
  'Todos',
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

// Sober institutional healthcare palette
const SOBER_COLORS = [
  '#102A43',
  '#0F766E',
  '#D97736',
  '#335C81',
  '#4A7C7E',
  '#B8863B',
  '#5B6E82',
  '#2E6F65',
  '#7A6F5D',
  '#64748B',
];

const SEMAFORO_META: Record<
  SemaforoKey,
  { short: string; bg: string; text: string; border: string; dot: string; hex: string }
> = {
  verde: {
    short: 'Completo',
    bg: 'bg-[#E6F7F5]',
    text: 'text-[#0B7A6F]',
    border: 'border-[#0F766E]/25',
    dot: 'bg-[#0F766E]',
    hex: '#0F766E',
  },
  ambar: {
    short: 'Parcial',
    bg: 'bg-[#FDF6E7]',
    text: 'text-[#8C6526]',
    border: 'border-[#B8863B]/30',
    dot: 'bg-[#B8863B]',
    hex: '#B8863B',
  },
  naranja: {
    short: 'En riesgo',
    bg: 'bg-[#FDF1E8]',
    text: 'text-[#A6531E]',
    border: 'border-[#D97736]/30',
    dot: 'bg-[#D97736]',
    hex: '#D97736',
  },
  rojo: {
    short: 'Sin avance',
    bg: 'bg-[#FBECEC]',
    text: 'text-[#8B2626]',
    border: 'border-[#9B2C2C]/25',
    dot: 'bg-[#9B2C2C]',
    hex: '#9B2C2C',
  },
};

function getActivityDisplay(
  row: NominalFollowupRecord,
  col: SeguimientoActivityColumn
): { done: boolean; value: string } {
  const rawVal = row.actividadesValores?.[String(col.col)];
  if (rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== '') {
    return { done: true, value: String(rawVal).trim() };
  }
  if (row.actividadesDetalle && col.key in row.actividadesDetalle && row.actividadesDetalle[col.key]) {
    return { done: true, value: '✓' };
  }
  if (col.fallbackKeywords?.length) {
    const lr = (row.listaRealizadas || '').toLowerCase();
    if (col.fallbackKeywords.some((kw) => lr.includes(kw))) {
      return { done: true, value: '✓' };
    }
  }
  return { done: false, value: '' };
}

interface NominalStatsPayload {
  conditionCounts?: {
    cumple: number;
    noCumple: number;
    sinAtenciones: number;
  };
  monthlySeries?: {
    mes: string;
    iniciados: number;
    ejecutados: number;
    cumplieron: number;
  }[];
  componentCoverage?: {
    label: string;
    cantidad: number;
    pct: number;
  }[];
  porMicrored?: {
    microred: string;
    microredShort: string;
    total: number;
    cumple: number;
    noCumple: number;
    sinAtenciones: number;
    pctCumple: number;
  }[];
  birthdayAlerts?: {
    total: number;
    hoy: number;
    prox7Dias: number;
    sinCumplir: number;
    window?: 'hoy' | '7' | '15';
    filteredTotal?: number;
    page?: number;
    totalPages?: number;
    items: (NominalFollowupRecord & {
      diasRestantes: number;
      edadCumplir: number;
      diaMesCumple: string;
      condicionSeguimiento: 'CUMPLE' | 'NO CUMPLE' | 'SIN ATENCIONES';
    })[];
  };
}

const InsightCallout: React.FC<{ text: string }> = ({ text }) => (
  <div className="mt-3.5 rounded-xl bg-[#E6F7F5]/70 border border-[#0F766E]/20 px-3.5 py-2.5 flex items-start gap-2.5">
    <span className="mt-0.5 inline-flex items-center justify-center w-6 h-6 rounded-lg bg-[#0F766E] text-white shrink-0">
      <Sparkles className="w-3.5 h-3.5" />
    </span>
    <p className="text-[12.5px] leading-relaxed text-[#102A43]/90">{text}</p>
  </div>
);

const DEFAULT_PAGE_SIZE = 20;

export const PatientsModule: React.FC<PatientsModuleProps> = ({ manifest }) => {
  const [summaryRows, setSummaryRows] = useState<PatientSummaryRow[]>([]);
  const [nominalRows, setNominalRows] = useState<NominalFollowupRecord[]>([]);
  const [nominalTotal, setNominalTotal] = useState(0);
  const [nominalTotalPages, setNominalTotalPages] = useState(1);
  const [nominalStats, setNominalStats] = useState<NominalStatsPayload>({});

  const [loadingNominal, setLoadingNominal] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Exact 7 requested dynamic filters
  const [filterMicrored, setFilterMicrored] = useState('Todas');
  const [filterIpress, setFilterIpress] = useState('Todos');
  const [filterDni, setFilterDni] = useState('');
  const [filterNombre, setFilterNombre] = useState('');
  const [filterGenero, setFilterGenero] = useState('Todos');
  const [filterMesCumple, setFilterMesCumple] = useState('Todos');
  const [filterCondicion, setFilterCondicion] = useState('Todas');

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [selectedPatient, setSelectedPatient] = useState<NominalFollowupRecord | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [bdayWindow, setBdayWindow] = useState<'hoy' | '7' | '15'>('15');
  const [bdayPage, setBdayPage] = useState(1);

  // Load establishment catalog for cascading Microred -> Establecimiento de Salud select
  useEffect(() => {
    let active = true;
    async function loadEstablishments() {
      try {
        if (manifest?.batchIds?.length) {
          const rows = await fetchPublicBatchRows<PatientSummaryRow>(manifest);
          if (active && rows.length) setSummaryRows(rows);
        }
      } catch {
        // silent fallback
      }
    }
    void loadEstablishments();
    return () => {
      active = false;
    };
  }, [manifest]);

  // Load live filtered nominal rows + client-computed analytics & 15-day birthday alerts from Firestore
  useEffect(() => {
    let active = true;
    async function loadNominal() {
      setLoadingNominal(true);
      try {
        const srv = await queryPacientesNominalFromFirestore({
          page,
          limit: pageSize,
          microred: filterMicrored,
          ipress: filterIpress,
          dni: filterDni,
          search: filterNombre,
          genero: filterGenero,
          mesCumple: filterMesCumple,
          condicion: filterCondicion,
          bdayWindow,
          bdayPage,
          bdayLimit: 24,
        });
        if (!active) return;
        setNominalRows(srv.rows);
        setNominalTotal(srv.total ?? srv.rows.length);
        setNominalTotalPages(srv.totalPages ?? 1);
        setNominalStats((srv.stats as unknown as NominalStatsPayload) || {});
      } catch {
        if (active) {
          setNominalRows([]);
          setNominalTotal(0);
          setNominalStats({});
        }
      } finally {
        if (active) setLoadingNominal(false);
      }
    }
    const debounce = setTimeout(
      () => void loadNominal(),
      filterDni || filterNombre ? 250 : 0
    );
    return () => {
      active = false;
      clearTimeout(debounce);
    };
  }, [
    page,
    pageSize,
    filterMicrored,
    filterIpress,
    filterDni,
    filterNombre,
    filterGenero,
    filterMesCumple,
    filterCondicion,
    bdayWindow,
    bdayPage,
  ]);

  useEffect(() => {
    setPage(1);
    setBdayPage(1);
  }, [
    filterMicrored,
    filterIpress,
    filterDni,
    filterNombre,
    filterGenero,
    filterMesCumple,
    filterCondicion,
    pageSize,
  ]);

  useEffect(() => {
    setBdayPage(1);
  }, [bdayWindow]);

  const ipressOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of summaryRows) {
      if ((filterMicrored === 'Todas' || r.microred === filterMicrored) && r.ipress) {
        set.add(r.ipress);
      }
    }
    return ['Todos', ...Array.from(set).sort((a, b) => a.localeCompare(b, 'es'))];
  }, [summaryRows, filterMicrored]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (filterMicrored !== 'Todas') n++;
    if (filterIpress !== 'Todos') n++;
    if (filterDni.trim()) n++;
    if (filterNombre.trim()) n++;
    if (filterGenero !== 'Todos') n++;
    if (filterMesCumple !== 'Todos') n++;
    if (filterCondicion !== 'Todas') n++;
    return n;
  }, [
    filterMicrored,
    filterIpress,
    filterDni,
    filterNombre,
    filterGenero,
    filterMesCumple,
    filterCondicion,
  ]);

  const resetFilters = () => {
    setFilterMicrored('Todas');
    setFilterIpress('Todos');
    setFilterDni('');
    setFilterNombre('');
    setFilterGenero('Todos');
    setFilterMesCumple('Todos');
    setFilterCondicion('Todas');
  };

  const handleExportExcel = async () => {
    setExportingExcel(true);
    setExportError(null);
    try {
      await exportFilteredPacientesExcel({
        microred: filterMicrored,
        ipress: filterIpress,
        dni: filterDni,
        search: filterNombre,
        genero: filterGenero,
        mesCumple: filterMesCumple,
        condicion: filterCondicion,
      });
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : 'No se pudo exportar el archivo Excel. Intente nuevamente.'
      );
    } finally {
      setExportingExcel(false);
    }
  };

  const condCounts = nominalStats.conditionCounts || { cumple: 0, noCumple: 0, sinAtenciones: 0 };
  const pctOfTotal = (val: number) =>
    nominalTotal > 0 ? Number(((val / nominalTotal) * 100).toFixed(1)) : 0;

  const monthlySeries = nominalStats.monthlySeries || [];
  const componentCoverage = nominalStats.componentCoverage || [];
  const porMicrored = nominalStats.porMicrored || [];
  const birthdayAlerts = nominalStats.birthdayAlerts || {
    total: 0,
    hoy: 0,
    prox7Dias: 0,
    sinCumplir: 0,
    window: bdayWindow,
    filteredTotal: 0,
    page: 1,
    totalPages: 1,
    items: [],
  };
  const bdayCurrentPage = birthdayAlerts.page || 1;
  const bdayTotalPages = birthdayAlerts.totalPages || 1;
  const bdayFilteredTotal = birthdayAlerts.filteredTotal ?? birthdayAlerts.items.length;

  const peakCumpleMonth = useMemo(() => {
    if (!monthlySeries.length) return null;
    return monthlySeries.reduce((best, cur) => (cur.cumplieron > best.cumplieron ? cur : best), monthlySeries[0]);
  }, [monthlySeries]);

  const peakIniciadoMonth = useMemo(() => {
    if (!monthlySeries.length) return null;
    return monthlySeries.reduce((best, cur) => (cur.iniciados > best.iniciados ? cur : best), monthlySeries[0]);
  }, [monthlySeries]);

  const totalIniciados = useMemo(
    () => monthlySeries.reduce((acc, m) => acc + m.iniciados, 0),
    [monthlySeries]
  );
  const totalEjecutados = useMemo(
    () => monthlySeries.reduce((acc, m) => acc + m.ejecutados, 0),
    [monthlySeries]
  );
  const totalCumplieronMes = useMemo(
    () => monthlySeries.reduce((acc, m) => acc + m.cumplieron, 0),
    [monthlySeries]
  );

  const visibleBirthdays = birthdayAlerts.items;

  const getSemaforoChip = (sem: SemaforoKey) => {
    const m = SEMAFORO_META[sem];
    return (
      <span
        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-bold whitespace-nowrap ${m.bg} ${m.text} ${m.border}`}
      >
        <span className={`w-2 h-2 rounded-full ${m.dot}`} aria-hidden="true" />
        <span>{m.short}</span>
      </span>
    );
  };

  return (
    <div className="space-y-5">
      {/* Clean Centered Title Header */}
      <div className="card-premium rounded-2xl px-5 py-5 sm:py-6 text-center">
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#102A43] tracking-tight">
          Seguimiento de Pacientes
        </h1>
      </div>

      {/* Exact 7 Dynamic Filters */}
      <section className="card-premium rounded-2xl p-4 sm:p-5 space-y-3.5 no-print">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-bold text-[#102A43]">
            <Filter className="w-4 h-4 text-[#0F766E]" />
            <span>Filtros de Búsqueda</span>
            {activeFilterCount > 0 && (
              <span className="font-mono-tabular text-[11px] font-bold px-2 py-0.5 rounded-md bg-[#E6F7F5] text-[#0B7A6F] border border-[#0F766E]/25">
                {activeFilterCount}
              </span>
            )}
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              className="md:hidden inline-flex items-center gap-1 ml-1 px-2.5 py-1 rounded-lg bg-[#F8F7F2] border border-[#102A43]/15 text-[11.5px] font-semibold cursor-pointer"
            >
              <span>{mobileFiltersOpen ? 'Ocultar' : 'Mostrar'}</span>
              {mobileFiltersOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={resetFilters}
              className="text-[12px] font-semibold text-[#D97736] hover:underline cursor-pointer"
            >
              Limpiar filtros
            </button>
          )}
        </div>

        <div className={`${mobileFiltersOpen ? 'grid' : 'hidden md:grid'} grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5`}>
          <select
            value={filterMicrored}
            onChange={(e) => {
              setFilterMicrored(e.target.value);
              setFilterIpress('Todos');
            }}
            aria-label="Microred"
            className="px-3 py-2 text-[12.5px] bg-white border border-[#102A43]/15 rounded-xl text-[#102A43] font-semibold"
          >
            <option value="Todas">Microred</option>
            {MICROREDES_RIS.map((mr) => (
              <option key={mr} value={mr}>
                {mr}
              </option>
            ))}
          </select>

          <select
            value={filterIpress}
            onChange={(e) => setFilterIpress(e.target.value)}
            aria-label="Establecimiento de Salud"
            className="px-3 py-2 text-[12.5px] bg-white border border-[#102A43]/15 rounded-xl text-[#102A43] font-semibold"
          >
            {ipressOptions.map((eess) => (
              <option key={eess} value={eess}>
                {eess === 'Todos' ? 'Establecimiento de Salud' : eess}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={filterDni}
            onChange={(e) => setFilterDni(e.target.value)}
            placeholder="DNI del paciente"
            aria-label="DNI del paciente"
            className="px-3 py-2 text-[12.5px] bg-[#F8F7F2] border border-[#102A43]/15 rounded-xl font-mono-tabular"
          />

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#102A43]/45 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={filterNombre}
              onChange={(e) => setFilterNombre(e.target.value)}
              placeholder="Apellidos y nombres del paciente"
              aria-label="Apellidos y nombres del paciente"
              className="w-full pl-8 pr-3 py-2 text-[12.5px] bg-[#F8F7F2] border border-[#102A43]/15 rounded-xl"
            />
          </div>

          <select
            value={filterGenero}
            onChange={(e) => setFilterGenero(e.target.value)}
            aria-label="Género"
            className="px-3 py-2 text-[12.5px] bg-white border border-[#102A43]/15 rounded-xl text-[#102A43] font-semibold"
          >
            <option value="Todos">Género</option>
            <option value="Femenino">Femenino</option>
            <option value="Masculino">Masculino</option>
          </select>

          <select
            value={filterMesCumple}
            onChange={(e) => setFilterMesCumple(e.target.value)}
            aria-label="Mes de cumpleaños"
            className="px-3 py-2 text-[12.5px] bg-white border border-[#102A43]/15 rounded-xl text-[#102A43] font-semibold"
          >
            {MONTHS_BIRTH.map((m) => (
              <option key={m} value={m}>
                {m === 'Todos' ? 'Mes de cumpleaños' : m}
              </option>
            ))}
          </select>

          <select
            value={filterCondicion}
            onChange={(e) => setFilterCondicion(e.target.value)}
            aria-label="Condición del paquete"
            className="px-3 py-2 text-[12.5px] bg-white border border-[#102A43]/15 rounded-xl text-[#102A43] font-semibold sm:col-span-2 lg:col-span-2"
          >
            <option value="Todas">Condición del paquete</option>
            <option value="CUMPLE">Cumplen</option>
            <option value="NO CUMPLE">No cumplen</option>
            <option value="SIN ATENCIONES">Sin atenciones</option>
          </select>
        </div>
      </section>

      {/* 4 Uniform Aligned KPI Cards: Pacientes Filtrados, Cumplen (verde), No Cumplen (naranja), Sin Atenciones (rojo) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 items-stretch">
        <button
          type="button"
          onClick={() => setFilterCondicion('Todas')}
          className={`rounded-2xl p-5 bg-gradient-to-br from-[#102A43] to-[#1A4266] text-white shadow-sm text-center flex flex-col items-center justify-center min-h-[126px] transition-all cursor-pointer ${
            filterCondicion === 'Todas' ? 'ring-2 ring-offset-2 ring-[#102A43]' : 'hover:opacity-95'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wide text-slate-200">
            <Users className="w-4 h-4 text-[#0F9D8F]" />
            <span>Pacientes Filtrados</span>
          </span>
          <p className="font-mono-tabular text-3xl sm:text-4xl font-extrabold mt-2 leading-none">
            {nominalTotal.toLocaleString('es-PE')}
          </p>
          <span className="text-[11.5px] text-slate-300 mt-2 font-medium">100% del filtro activo</span>
        </button>

        <button
          type="button"
          onClick={() => setFilterCondicion(filterCondicion === 'CUMPLE' ? 'Todas' : 'CUMPLE')}
          className={`rounded-2xl p-5 bg-[#E6F7F5] border border-[#0F766E]/30 text-[#0B7A6F] text-center flex flex-col items-center justify-center min-h-[126px] transition-all cursor-pointer ${
            filterCondicion === 'CUMPLE' ? 'ring-2 ring-offset-2 ring-[#0F766E]' : 'hover:shadow-md'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wide">
            <CheckCircle2 className="w-4 h-4" />
            <span>Cumplen</span>
          </span>
          <p className="font-mono-tabular text-3xl sm:text-4xl font-extrabold mt-2 leading-none">
            {condCounts.cumple.toLocaleString('es-PE')}
          </p>
          <span className="font-mono-tabular text-[11.5px] font-bold mt-2 opacity-85">
            {pctOfTotal(condCounts.cumple)}%
          </span>
        </button>

        <button
          type="button"
          onClick={() => setFilterCondicion(filterCondicion === 'NO CUMPLE' ? 'Todas' : 'NO CUMPLE')}
          className={`rounded-2xl p-5 bg-[#FDF1E8] border border-[#D97736]/35 text-[#A6531E] text-center flex flex-col items-center justify-center min-h-[126px] transition-all cursor-pointer ${
            filterCondicion === 'NO CUMPLE' ? 'ring-2 ring-offset-2 ring-[#D97736]' : 'hover:shadow-md'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wide">
            <Clock className="w-4 h-4" />
            <span>No Cumplen</span>
          </span>
          <p className="font-mono-tabular text-3xl sm:text-4xl font-extrabold mt-2 leading-none">
            {condCounts.noCumple.toLocaleString('es-PE')}
          </p>
          <span className="font-mono-tabular text-[11.5px] font-bold mt-2 opacity-85">
            {pctOfTotal(condCounts.noCumple)}%
          </span>
        </button>

        <button
          type="button"
          onClick={() => setFilterCondicion(filterCondicion === 'SIN ATENCIONES' ? 'Todas' : 'SIN ATENCIONES')}
          className={`rounded-2xl p-5 bg-[#FBECEC] border border-[#9B2C2C]/30 text-[#8B2626] text-center flex flex-col items-center justify-center min-h-[126px] transition-all cursor-pointer ${
            filterCondicion === 'SIN ATENCIONES' ? 'ring-2 ring-offset-2 ring-[#9B2C2C]' : 'hover:shadow-md'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wide">
            <UserX className="w-4 h-4" />
            <span>Sin Atenciones</span>
          </span>
          <p className="font-mono-tabular text-3xl sm:text-4xl font-extrabold mt-2 leading-none">
            {condCounts.sinAtenciones.toLocaleString('es-PE')}
          </p>
          <span className="font-mono-tabular text-[11.5px] font-bold mt-2 opacity-85">
            {pctOfTotal(condCounts.sinAtenciones)}%
          </span>
        </button>
      </div>

      {/* Upcoming Birthday Alert Cards (Compact 2-row horizontal scroll + dynamic filters + pagination) */}
      <section className="card-premium rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#FDF1E8] border border-[#D97736]/30 text-[#D97736] flex items-center justify-center shrink-0">
              <Cake className="w-4 h-4" />
            </div>
            <h2 className="font-display text-sm sm:text-base font-bold text-[#102A43]">
              Pacientes Próximos a Cumplir Años (15 días)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setBdayWindow('hoy')}
              className={`px-2.5 py-1 rounded-lg border font-mono-tabular transition-all cursor-pointer ${
                bdayWindow === 'hoy'
                  ? 'bg-[#D97736] text-white border-[#D97736] shadow-sm'
                  : 'bg-[#FDF1E8] text-[#A6531E] border-[#D97736]/30 hover:bg-[#D97736]/15'
              }`}
            >
              Hoy: {birthdayAlerts.hoy.toLocaleString('es-PE')}
            </button>
            <button
              type="button"
              onClick={() => setBdayWindow('7')}
              className={`px-2.5 py-1 rounded-lg border font-mono-tabular transition-all cursor-pointer ${
                bdayWindow === '7'
                  ? 'bg-[#0F766E] text-white border-[#0F766E] shadow-sm'
                  : 'bg-[#E6F7F5] text-[#0B7A6F] border-[#0F766E]/25 hover:bg-[#0F766E]/15'
              }`}
            >
              Próximos 7 días: {birthdayAlerts.prox7Dias.toLocaleString('es-PE')}
            </button>
            <button
              type="button"
              onClick={() => setBdayWindow('15')}
              className={`px-2.5 py-1 rounded-lg border font-mono-tabular transition-all cursor-pointer ${
                bdayWindow === '15'
                  ? 'bg-[#102A43] text-white border-[#102A43] shadow-sm'
                  : 'bg-[#F8F7F2] text-[#102A43] border-[#102A43]/20 hover:bg-[#102A43]/10'
              }`}
            >
              Próximos 15 días: {birthdayAlerts.total.toLocaleString('es-PE')}
            </button>

            {bdayTotalPages > 1 && (
              <div className="inline-flex items-center gap-1 ml-1 pl-2 border-l border-[#102A43]/15">
                <button
                  type="button"
                  disabled={bdayCurrentPage <= 1}
                  onClick={() => setBdayPage((p) => Math.max(1, p - 1))}
                  aria-label="Página anterior"
                  className="w-6 h-6 rounded-md border border-[#102A43]/15 bg-white hover:bg-[#F8F7F2] disabled:opacity-35 inline-flex items-center justify-center text-[#102A43] cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono-tabular text-[11px] font-bold text-[#102A43] px-1">
                  {bdayCurrentPage}/{bdayTotalPages}
                </span>
                <button
                  type="button"
                  disabled={bdayCurrentPage >= bdayTotalPages}
                  onClick={() => setBdayPage((p) => Math.min(bdayTotalPages, p + 1))}
                  aria-label="Siguiente página"
                  className="w-6 h-6 rounded-md border border-[#102A43]/15 bg-white hover:bg-[#F8F7F2] disabled:opacity-35 inline-flex items-center justify-center text-[#102A43] cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>

        {visibleBirthdays.length === 0 ? (
          <div className="rounded-xl bg-[#F8F7F2] px-4 py-4 text-center text-[12px] text-[#102A43]/65">
            No hay pacientes en este rango con los filtros actuales.
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="grid grid-rows-2 grid-flow-col auto-cols-[190px] sm:auto-cols-[202px] gap-2 overflow-x-auto pb-2">
              {visibleBirthdays.map((p, idx) => {
                const isToday = p.diasRestantes === 0;
                const isUrgent = p.condicionSeguimiento !== 'CUMPLE';
                return (
                  <button
                    key={`bday_${p.dni}_${idx}`}
                    type="button"
                    onClick={() => setSelectedPatient(p)}
                    className={`rounded-lg px-2.5 py-2 border text-left transition-all hover:shadow-sm cursor-pointer flex flex-col justify-between gap-1 ${
                      isToday
                        ? 'bg-[#FDF1E8]/80 border-[#D97736]/45'
                        : p.condicionSeguimiento === 'CUMPLE'
                        ? 'bg-[#E6F7F5]/60 border-[#0F766E]/25'
                        : p.condicionSeguimiento === 'SIN ATENCIONES'
                        ? 'bg-[#FBECEC]/60 border-[#9B2C2C]/25'
                        : 'bg-white border-[#102A43]/12'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[9.5px] font-extrabold uppercase tracking-wide px-1.5 py-0.5 rounded bg-white/90 border border-[#102A43]/10 text-[#102A43]">
                        <Cake className="w-2.5 h-2.5 text-[#D97736]" />
                        {isToday ? 'Hoy' : `En ${p.diasRestantes} d`}
                      </span>
                      <span
                        className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                          p.condicionSeguimiento === 'CUMPLE'
                            ? 'bg-[#0F766E] text-white'
                            : p.condicionSeguimiento === 'SIN ATENCIONES'
                            ? 'bg-[#9B2C2C] text-white'
                            : 'bg-[#D97736] text-white'
                        }`}
                      >
                        {p.condicionSeguimiento === 'CUMPLE'
                          ? 'Cumple'
                          : p.condicionSeguimiento === 'SIN ATENCIONES'
                          ? 'Sin atención'
                          : 'Pendiente'}
                      </span>
                    </div>

                    <div className="min-w-0 leading-tight">
                      <p className="font-bold text-[10.5px] text-[#102A43] truncate" title={p.apellidosNombres}>
                        {p.apellidosNombres}
                      </p>
                      <p className="font-mono-tabular text-[9.5px] text-[#102A43]/70 truncate">
                        DNI {p.dni} · {p.edadCumplir} a · {p.diaMesCumple}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-1.5 text-[9px] text-[#102A43]/65 border-t border-[#102A43]/8 pt-1">
                      <span className="truncate font-medium">{p.establecimiento}</span>
                      {isUrgent && <span className="text-[#8B2626] font-bold shrink-0">Captar</span>}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between text-[10.5px] text-[#102A43]/60 pt-0.5">
              <span className="inline-flex items-center gap-1 font-medium">
                <MoveHorizontal className="w-3 h-3 text-[#0F766E]" />
                Desliza horizontalmente para ver más pacientes
              </span>
              <span className="font-mono-tabular font-semibold">
                {visibleBirthdays.length} de {bdayFilteredTotal.toLocaleString('es-PE')} pacientes · Pág. {bdayCurrentPage}/{bdayTotalPages}
              </span>
            </div>
          </div>
        )}
      </section>

      {/* Nominalized Patients Table (5 Frozen Left Columns + All 48 Excel Activities) */}
      <div className="card-premium rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#102A43]/10 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#102A43]">
              Tabla de Pacientes Nominalizado ({nominalTotal.toLocaleString('es-PE')})
            </h2>
            <p className="text-[12px] text-[#102A43]/65 mt-0.5 inline-flex items-center gap-1.5 text-[#0F766E] font-semibold">
              <MoveHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>DNI, Apellidos y Nombres, Fecha Nac., Edad y Género permanecen estáticos al desplazar</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <label className="inline-flex items-center gap-1.5 text-[#102A43]/75 font-semibold">
              <span>Filas:</span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                aria-label="Filas por página"
                className="px-2 py-1 rounded-lg bg-[#F8F7F2] border border-[#102A43]/15 text-[#102A43] font-mono-tabular font-bold"
              >
                <option value={20}>20</option>
                <option value={40}>40</option>
                <option value={60}>60</option>
                <option value={100}>100</option>
              </select>
            </label>

            <button
              type="button"
              disabled={exportingExcel || nominalTotal === 0}
              onClick={() => void handleExportExcel()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0B7A6F] text-white font-semibold disabled:opacity-45 cursor-pointer transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingExcel ? 'Exportando...' : 'Exportar Excel'}</span>
            </button>
            {exportError && (
              <span
                role="alert"
                className="text-[11px] font-semibold text-[#8B2626] bg-[#FBECEC] border border-[#9B2C2C]/25 rounded-lg px-2.5 py-1 max-w-xs"
              >
                {exportError}
              </span>
            )}

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-lg border border-[#102A43]/15 hover:bg-[#F8F7F2] disabled:opacity-40 cursor-pointer"
                aria-label="Página anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="font-mono-tabular font-semibold text-[#102A43] px-1">
                {page} / {nominalTotalPages}
              </span>
              <button
                type="button"
                disabled={page >= nominalTotalPages}
                onClick={() => setPage((p) => Math.min(nominalTotalPages, p + 1))}
                className="p-1.5 rounded-lg border border-[#102A43]/15 hover:bg-[#F8F7F2] disabled:opacity-40 cursor-pointer"
                aria-label="Página siguiente"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        <div className="px-5 py-2 bg-[#F8F7F2] border-b border-[#102A43]/8 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#102A43]/70">
          <span>
            {loadingNominal ? (
              'Consultando padrón nominal...'
            ) : (
              <>
                Mostrando{' '}
                <strong className="font-mono-tabular text-[#102A43]">
                  {nominalTotal === 0 ? 0 : (page - 1) * pageSize + 1}–
                  {Math.min(page * pageSize, nominalTotal)}
                </strong>{' '}
                de{' '}
                <strong className="font-mono-tabular text-[#102A43]">
                  {nominalTotal.toLocaleString('es-PE')}
                </strong>{' '}
                pacientes
              </>
            )}
          </span>
          <span className="hidden md:inline text-[11px] font-medium text-[#102A43]/60">
            Pase el cursor sobre cada check para ver la fecha de atención · Clic en una fila para ver la ficha completa
          </span>
        </div>

        {loadingNominal ? (
          <div className="p-12 text-center text-sm text-[#102A43]/65">
            Consultando registros nominales en el servidor...
          </div>
        ) : nominalRows.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Users className="w-9 h-9 text-[#102A43]/25 mx-auto" />
            <p className="text-sm font-semibold text-[#102A43]">
              No se encontraron pacientes con los filtros seleccionados.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile cards */}
            <div className="md:hidden divide-y divide-[#102A43]/10">
              {nominalRows.map((row, idx) => {
                const sm = (row.semaforo || 'rojo') as SemaforoKey;
                return (
                  <button
                    key={`${row.dni}_mob_${idx}`}
                    type="button"
                    onClick={() => setSelectedPatient(row)}
                    className="w-full text-left p-4 space-y-2 hover:bg-[#F8F7F2] cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-[13px] text-[#102A43] truncate">{row.apellidosNombres}</p>
                        <p className="font-mono-tabular text-[11.5px] text-[#102A43]/75">
                          DNI {row.dni} · Nac: {row.fechaNacimiento} · {row.edad}a · {row.genero}
                        </p>
                      </div>
                      {getSemaforoChip(sm)}
                    </div>
                    <p className="text-[11.5px] text-[#102A43]/75 truncate">
                      {row.microred} · {row.establecimiento}
                    </p>
                    <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${row.porcentajeCumplimiento}%`, backgroundColor: SEMAFORO_META[sm].hex }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Desktop Frozen-Columns Table */}
            <div className="hidden md:block overflow-x-auto overflow-y-auto max-h-[68vh] relative">
              <table className="w-max min-w-full text-left border-separate border-spacing-0 text-[12px]">
                <thead>
                  <tr className="h-[30px] text-[10.5px] uppercase tracking-wide">
                    <th
                      colSpan={5}
                      className="sticky top-0 left-0 z-40 px-3 py-1.5 font-extrabold text-white bg-[#102A43] border-b border-white/20 border-r-2 border-r-[#0F9D8F] shadow-[6px_0_12px_-6px_rgba(16,42,67,0.35)] text-center whitespace-nowrap"
                    >
                      Identificación del Paciente
                    </th>
                    <th
                      colSpan={5}
                      className="sticky top-0 z-20 px-3 py-1.5 font-bold text-white bg-[#183B5E] border-b border-r border-white/20 text-center whitespace-nowrap"
                    >
                      Ubicación y Condición del Paquete
                    </th>
                    {SEGUIMIENTO_ACTIVITY_GROUPS.map((grp) => (
                      <th
                        key={grp.id}
                        colSpan={grp.colEnd - grp.colStart + 1}
                        style={{ backgroundColor: grp.headerBg }}
                        className="sticky top-0 z-20 px-2 py-1.5 font-extrabold text-white border-b border-r border-white/25 text-center whitespace-nowrap"
                      >
                        {grp.label}
                      </th>
                    ))}
                    <th
                      colSpan={5}
                      className="sticky top-0 z-20 px-3 py-1.5 font-bold text-white bg-[#183B5E] border-b border-white/20 text-center whitespace-nowrap"
                    >
                      Integralidad y Seguimiento
                    </th>
                  </tr>

                  <tr className="text-[11px] leading-tight">
                    <th className="sticky top-[30px] left-0 z-40 w-[96px] min-w-[96px] max-w-[96px] px-3 py-2.5 font-bold text-white bg-[#102A43] border-b border-r border-white/15 whitespace-nowrap">
                      DNI
                    </th>
                    <th className="sticky top-[30px] left-[96px] z-40 w-[236px] min-w-[236px] max-w-[236px] px-3 py-2.5 font-bold text-white bg-[#102A43] border-b border-r border-white/15 whitespace-nowrap">
                      Apellidos y Nombres
                    </th>
                    <th className="sticky top-[30px] left-[332px] z-40 w-[112px] min-w-[112px] max-w-[112px] px-3 py-2.5 font-bold text-white bg-[#102A43] border-b border-r border-white/15 whitespace-nowrap text-center">
                      Fecha Nac.
                    </th>
                    <th className="sticky top-[30px] left-[444px] z-40 w-[62px] min-w-[62px] max-w-[62px] px-2 py-2.5 font-bold text-white bg-[#102A43] border-b border-r border-white/15 whitespace-nowrap text-center">
                      Edad
                    </th>
                    <th className="sticky top-[30px] left-[506px] z-40 w-[92px] min-w-[92px] max-w-[92px] px-3 py-2.5 font-bold text-white bg-[#102A43] border-b border-r-2 border-r-[#0F9D8F] border-b-white/15 shadow-[6px_0_12px_-6px_rgba(16,42,67,0.35)] whitespace-nowrap text-center">
                      Género
                    </th>

                    <th className="sticky top-[30px] z-20 min-w-[140px] px-3 py-2.5 font-bold text-white bg-[#1E4770] border-b border-r border-white/15 whitespace-nowrap">
                      Microred
                    </th>
                    <th className="sticky top-[30px] z-20 min-w-[210px] px-3 py-2.5 font-bold text-white bg-[#1E4770] border-b border-r border-white/15 whitespace-nowrap">
                      Establecimiento de Salud
                    </th>
                    <th className="sticky top-[30px] z-20 min-w-[175px] px-3 py-2.5 font-bold text-white bg-[#1E4770] border-b border-r border-white/15 whitespace-nowrap">
                      Dirección / Sector
                    </th>
                    <th className="sticky top-[30px] z-20 min-w-[96px] px-2 py-2.5 font-bold text-white bg-[#1E4770] border-b border-r border-white/15 whitespace-nowrap text-center">
                      Mes Cumple.
                    </th>
                    <th className="sticky top-[30px] z-20 min-w-[112px] px-2 py-2.5 font-bold text-white bg-[#1E4770] border-b border-r border-white/20 whitespace-nowrap text-center">
                      Cond. Paquete
                    </th>

                    {SEGUIMIENTO_ACTIVITY_COLUMNS.map((col) => {
                      const grp = SEGUIMIENTO_ACTIVITY_GROUPS.find((g) => g.id === col.groupId);
                      return (
                        <th
                          key={col.key}
                          title={`${grp?.label || ''} — ${col.label}`}
                          style={{ backgroundColor: grp?.headerBg || '#0B5A53' }}
                          className={`sticky top-[30px] z-20 ${col.widthClass} px-2 py-2 font-semibold text-white/95 border-b border-r border-white/20 text-center whitespace-normal align-middle`}
                        >
                          {col.shortLabel}
                        </th>
                      );
                    })}

                    <th className="sticky top-[30px] z-20 min-w-[84px] px-2 py-2.5 font-bold text-white bg-[#1E4770] border-b border-r border-white/15 whitespace-nowrap text-center">
                      Realiz./Prog.
                    </th>
                    <th className="sticky top-[30px] z-20 min-w-[68px] px-2 py-2.5 font-bold text-white bg-[#1E4770] border-b border-r border-white/15 whitespace-nowrap text-center">
                      Pend.
                    </th>
                    <th className="sticky top-[30px] z-20 min-w-[240px] px-3 py-2.5 font-bold text-white bg-[#1E4770] border-b border-r border-white/15 whitespace-nowrap">
                      Observaciones / Pendientes
                    </th>
                    <th className="sticky top-[30px] z-20 min-w-[120px] px-3 py-2.5 font-bold text-white bg-[#1E4770] border-b border-r border-white/15 whitespace-nowrap text-center">
                      % Avance
                    </th>
                    <th className="sticky top-[30px] z-20 min-w-[135px] px-3 py-2.5 font-bold text-white bg-[#1E4770] border-b border-white/15 whitespace-nowrap text-center">
                      Semáforo
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {nominalRows.map((row, idx) => {
                    const sm = (row.semaforo || 'rojo') as SemaforoKey;
                    const isOdd = idx % 2 === 1;
                    const stickyBg = isOdd
                      ? 'bg-[#F8F7F2] group-hover:bg-[#E6F7F5]'
                      : 'bg-white group-hover:bg-[#E6F7F5]';
                    const rowBg = isOdd
                      ? 'bg-[#F8F7F2]/60 group-hover:bg-[#E6F7F5]/60'
                      : 'bg-white group-hover:bg-[#E6F7F5]/60';
                    const cumpleOk = row.condicionPaquete === 'CUMPLE';
                    return (
                      <tr
                        key={`${row.dni}_${idx}`}
                        onClick={() => setSelectedPatient(row)}
                        className="group cursor-pointer transition-colors"
                      >
                        <td
                          className={`sticky left-0 z-10 w-[96px] min-w-[96px] max-w-[96px] px-3 py-2.5 font-mono-tabular font-bold text-[#102A43] border-b border-r border-[#102A43]/10 whitespace-nowrap transition-colors ${stickyBg}`}
                        >
                          {row.dni}
                        </td>
                        <td
                          title={row.apellidosNombres}
                          className={`sticky left-[96px] z-10 w-[236px] min-w-[236px] max-w-[236px] px-3 py-2.5 font-semibold text-[#102A43] border-b border-r border-[#102A43]/10 whitespace-nowrap transition-colors ${stickyBg}`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Eye className="w-3.5 h-3.5 text-[#0F766E] shrink-0" />
                            <span className="truncate">{row.apellidosNombres}</span>
                          </div>
                        </td>
                        <td
                          className={`sticky left-[332px] z-10 w-[112px] min-w-[112px] max-w-[112px] px-3 py-2.5 font-mono-tabular text-[#102A43]/85 border-b border-r border-[#102A43]/10 whitespace-nowrap text-center transition-colors ${stickyBg}`}
                        >
                          {row.fechaNacimiento}
                        </td>
                        <td
                          className={`sticky left-[444px] z-10 w-[62px] min-w-[62px] max-w-[62px] px-2 py-2.5 font-mono-tabular font-semibold text-[#102A43] border-b border-r border-[#102A43]/10 whitespace-nowrap text-center transition-colors ${stickyBg}`}
                        >
                          {row.edad}
                        </td>
                        <td
                          className={`sticky left-[506px] z-10 w-[92px] min-w-[92px] max-w-[92px] px-3 py-2.5 text-[#102A43]/85 font-medium border-b border-b-[#102A43]/10 border-r-2 border-r-[#0F766E]/35 shadow-[6px_0_12px_-6px_rgba(16,42,67,0.20)] whitespace-nowrap text-center transition-colors ${stickyBg}`}
                        >
                          {row.genero === 'Femenino' ? 'Femenino' : row.genero === 'Masculino' ? 'Masculino' : '—'}
                        </td>

                        <td className={`px-3 py-2.5 text-[#102A43]/85 font-medium border-b border-r border-[#102A43]/8 whitespace-nowrap transition-colors ${rowBg}`}>
                          {row.microred}
                        </td>
                        <td className={`px-3 py-2.5 font-semibold text-[#102A43] border-b border-r border-[#102A43]/8 whitespace-nowrap transition-colors ${rowBg}`}>
                          {row.establecimiento}
                        </td>
                        <td
                          title={row.direccion}
                          className={`px-3 py-2.5 text-[#102A43]/75 max-w-[200px] truncate border-b border-r border-[#102A43]/8 whitespace-nowrap transition-colors ${rowBg}`}
                        >
                          {row.direccion || '—'}
                        </td>
                        <td className={`px-3 py-2.5 text-[#102A43]/80 border-b border-r border-[#102A43]/8 whitespace-nowrap text-center transition-colors ${rowBg}`}>
                          {row.mesCumpleanos}
                        </td>
                        <td className={`px-3 py-2.5 border-b border-r border-[#102A43]/8 whitespace-nowrap text-center transition-colors ${rowBg}`}>
                          <span
                            className={`inline-block px-2 py-0.5 rounded-md text-[10.5px] font-bold border ${
                              cumpleOk
                                ? 'bg-[#E6F7F5] text-[#0B7A6F] border-[#0F766E]/25'
                                : 'bg-[#FBECEC] text-[#8B2626] border-[#9B2C2C]/25'
                            }`}
                          >
                            {row.condicionPaquete}
                          </span>
                        </td>

                        {SEGUIMIENTO_ACTIVITY_COLUMNS.map((col) => {
                          const { done, value } = getActivityDisplay(row, col);
                          const showValueDirectly = Boolean(col.isValueCol && done && value !== '✓');
                          const tooltipText = done
                            ? value === '✓'
                              ? `${col.label}: Realizado`
                              : `${col.label}: ${value}`
                            : `${col.label}: Pendiente`;
                          return (
                            <td
                              key={col.key}
                              title={tooltipText}
                              className={`relative hover:z-30 px-2 py-2 border-b border-r border-[#102A43]/8 text-center whitespace-nowrap transition-colors ${rowBg}`}
                            >
                              {done ? (
                                showValueDirectly ? (
                                  <span className="inline-block max-w-[100px] truncate px-2 py-0.5 rounded bg-[#E6F7F5]/95 text-[#0B5A53] border border-[#0F766E]/25 font-mono-tabular text-[11px] font-bold">
                                    {value}
                                  </span>
                                ) : (
                                  <span className="relative inline-flex items-center justify-center group/chk">
                                    <span className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-[#E6F7F5] text-[#0F766E] border border-[#0F766E]/30 transition-transform group-hover/chk:scale-110">
                                      <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                                    </span>
                                    {value && value !== '✓' && (
                                      <span
                                        className={`pointer-events-none opacity-0 group-hover/chk:opacity-100 transition-opacity duration-150 absolute left-1/2 -translate-x-1/2 z-50 px-2 py-1 rounded-md bg-[#102A43] text-white font-mono-tabular text-[10.5px] font-bold whitespace-nowrap shadow-lg ${
                                          idx < 2 ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
                                        }`}
                                      >
                                        {value}
                                      </span>
                                    )}
                                  </span>
                                )
                              ) : (
                                <span className="text-[#102A43]/25 font-semibold">—</span>
                              )}
                            </td>
                          );
                        })}

                        <td className={`px-3 py-2.5 font-mono-tabular font-bold text-[#102A43] border-b border-r border-[#102A43]/8 whitespace-nowrap text-center transition-colors ${rowBg}`}>
                          {row.actividadesRealizadas}/{row.actividadesProgramadas}
                        </td>
                        <td
                          className={`px-3 py-2.5 font-mono-tabular font-bold border-b border-r border-[#102A43]/8 whitespace-nowrap text-center transition-colors ${rowBg} ${
                            row.actividadesPendientes > 0 ? 'text-[#8B2626]' : 'text-[#0F766E]'
                          }`}
                        >
                          {row.actividadesPendientes}
                        </td>
                        <td
                          title={row.listaPendientes}
                          className={`px-3 py-2.5 max-w-[260px] truncate border-b border-r border-[#102A43]/8 whitespace-nowrap transition-colors ${rowBg}`}
                        >
                          {row.actividadesPendientes > 0 ? (
                            <span className="text-[11px] font-medium text-[#8B2626]">{row.listaPendientes}</span>
                          ) : (
                            <span className="text-[11px] font-semibold text-[#0F766E]">Completo</span>
                          )}
                        </td>
                        <td className={`px-3 py-2.5 w-[120px] border-b border-r border-[#102A43]/8 whitespace-nowrap transition-colors ${rowBg}`}>
                          <div className="flex items-center gap-1.5">
                            <div className="flex-1 h-2 rounded-full bg-slate-200/80 overflow-hidden">
                              <div
                                className="h-full rounded-full"
                                style={{
                                  width: `${Math.min(100, row.porcentajeCumplimiento)}%`,
                                  backgroundColor: SEMAFORO_META[sm].hex,
                                }}
                              />
                            </div>
                            <span className="font-mono-tabular font-bold text-[11px] w-10 text-right text-[#102A43]">
                              {row.porcentajeCumplimiento}%
                            </span>
                          </div>
                        </td>
                        <td className={`px-3 py-2.5 border-b border-[#102A43]/8 whitespace-nowrap text-center transition-colors ${rowBg}`}>
                          {getSemaforoChip(sm)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {nominalTotalPages > 1 && (
              <div className="px-5 py-3 bg-[#F8F7F2] border-t border-[#102A43]/10 flex flex-wrap items-center justify-between gap-2 text-xs text-[#102A43]/75">
                <span className="font-mono-tabular">
                  Página <strong>{page}</strong> de <strong>{nominalTotalPages}</strong>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage(1)}
                    className="px-2.5 py-1 rounded-lg border border-[#102A43]/15 bg-white hover:bg-[#102A43]/5 disabled:opacity-40 font-semibold cursor-pointer"
                  >
                    Primera
                  </button>
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded-lg border border-[#102A43]/15 bg-white hover:bg-[#102A43]/5 disabled:opacity-40 font-semibold cursor-pointer"
                  >
                    Anterior
                  </button>
                  <button
                    type="button"
                    disabled={page >= nominalTotalPages}
                    onClick={() => setPage((p) => Math.min(nominalTotalPages, p + 1))}
                    className="px-2.5 py-1 rounded-lg border border-[#102A43]/15 bg-white hover:bg-[#102A43]/5 disabled:opacity-40 font-semibold cursor-pointer"
                  >
                    Siguiente
                  </button>
                  <button
                    type="button"
                    disabled={page >= nominalTotalPages}
                    onClick={() => setPage(nominalTotalPages)}
                    className="px-2.5 py-1 rounded-lg border border-[#102A43]/15 bg-white hover:bg-[#102A43]/5 disabled:opacity-40 font-semibold cursor-pointer"
                  >
                    Última
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* High-Impact Follow-Up Analytics Charts (Sober Healthcare Palette, Icon-only Insights) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Chart 1: Inicio vs Ejecución de PAI por Mes */}
        <div className="card-premium rounded-2xl p-5 sm:p-6 flex flex-col">
          <h2 className="font-display text-base font-bold text-[#102A43]">
            Pacientes que Iniciaron y Ejecutaron PAI por Mes
          </h2>
          <p className="text-[12px] text-[#102A43]/65 mb-4">
            Seguimiento mensual de captación y cierre según fechas registradas
          </p>
          <div className="h-[290px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthlySeries} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="mes" tick={{ fontSize: 11.5, fill: '#102A43', fontWeight: 600 }} />
                <YAxis tick={{ fontSize: 11, fill: '#102A43' }} />
                <Tooltip
                  formatter={(val: unknown, name: unknown) => [Number(val).toLocaleString('es-PE'), String(name)]}
                  contentStyle={{ borderRadius: '12px', border: '1px solid #CBD5E1', fontSize: '12px' }}
                />
                <Legend />
                <Bar dataKey="iniciados" name="PAI Iniciados" fill="#335C81" radius={[4, 4, 0, 0]} />
                <Bar dataKey="ejecutados" name="PAI Ejecutados" fill="#0F766E" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <InsightCallout
            text={`Se iniciaron ${totalIniciados.toLocaleString('es-PE')} planes y se ejecutaron ${totalEjecutados.toLocaleString('es-PE')} (${totalIniciados > 0 ? ((totalEjecutados / totalIniciados) * 100).toFixed(1) : 0}% de conversión).${peakIniciadoMonth && peakIniciadoMonth.iniciados > 0 ? ` El pico de captación se registró en ${peakIniciadoMonth.mes} con ${peakIniciadoMonth.iniciados.toLocaleString('es-PE')} pacientes.` : ''}`}
          />
        </div>

        {/* Chart 2: Pacientes que Cumplieron por Mes (2-color peak highlight) */}
        <div className="card-premium rounded-2xl p-5 sm:p-6 flex flex-col">
          <h2 className="font-display text-base font-bold text-[#102A43]">
            Pacientes que Cumplieron el Paquete por Mes
          </h2>
          <p className="text-[12px] text-[#102A43]/65 mb-4">
            Volumen mensual de paquetes completos con destaque en el mes pico
          </p>
          <div className="h-[290px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthlySeries} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="mes" tick={{ fontSize: 11.5, fill: '#102A43', fontWeight: 600 }} />
                <YAxis tick={{ fontSize: 11, fill: '#102A43' }} />
                <Tooltip
                  formatter={(val: unknown) => [Number(val).toLocaleString('es-PE'), 'Cumplieron paquete']}
                  contentStyle={{ borderRadius: '12px', border: '1px solid #CBD5E1', fontSize: '12px' }}
                />
                <Bar dataKey="cumplieron" radius={[4, 4, 0, 0]}>
                  {monthlySeries.map((entry) => {
                    const isPeak = peakCumpleMonth && peakCumpleMonth.cumplieron > 0 && entry.mes === peakCumpleMonth.mes;
                    return (
                      <Cell key={entry.mes} fill={isPeak ? '#D97736' : '#102A43'} />
                    );
                  })}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <InsightCallout
            text={
              peakCumpleMonth && peakCumpleMonth.cumplieron > 0
                ? `${peakCumpleMonth.mes} concentra el mayor logro con ${peakCumpleMonth.cumplieron.toLocaleString('es-PE')} paquetes completos sobre un acumulado de ${totalCumplieronMes.toLocaleString('es-PE')}. Mantener el ritmo mensual permite reducir la brecha pendiente.`
                : 'Aún no se registran fechas de cumplimiento mensual para los filtros seleccionados.'
            }
          />
        </div>

        {/* Chart 3: Cobertura por Componente del Paquete Integral */}
        <div className="card-premium rounded-2xl p-5 sm:p-6 flex flex-col">
          <h2 className="font-display text-base font-bold text-[#102A43]">
            Avance por Componente del Paquete Integral
          </h2>
          <p className="text-[12px] text-[#102A43]/65 mb-4">
            Pacientes atendidos en cada componente respecto al total filtrado
          </p>
          <div className="h-[340px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={componentCoverage}
                layout="vertical"
                margin={{ top: 4, right: 24, left: 10, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                <XAxis type="number" tick={{ fontSize: 11, fill: '#102A43' }} />
                <YAxis
                  type="category"
                  dataKey="label"
                  width={132}
                  tick={{ fontSize: 11, fill: '#102A43', fontWeight: 600 }}
                />
                <Tooltip
                  formatter={(val: unknown, _name: unknown, item: { payload?: { pct?: number } }) => [
                    `${Number(val).toLocaleString('es-PE')} pac. (${item?.payload?.pct ?? 0}%)`,
                    'Atendidos',
                  ]}
                  contentStyle={{ borderRadius: '12px', border: '1px solid #CBD5E1', fontSize: '12px' }}
                />
                <Bar dataKey="cantidad" radius={[0, 4, 4, 0]}>
                  {componentCoverage.map((entry, idx) => (
                    <Cell key={entry.label} fill={SOBER_COLORS[idx % SOBER_COLORS.length]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <InsightCallout
            text={
              componentCoverage.length > 1
                ? `${componentCoverage[0].label} lidera la cobertura con ${componentCoverage[0].cantidad.toLocaleString('es-PE')} pacientes (${componentCoverage[0].pct}%), mientras ${componentCoverage[componentCoverage.length - 1].label} presenta la mayor brecha (${componentCoverage[componentCoverage.length - 1].pct}%). Priorizar el cierre de los componentes rezagados acelera el cumplimiento integral.`
                : 'Sin datos suficientes para comparar componentes con los filtros actuales.'
            }
          />
        </div>

        {/* Chart 4: Cumplen vs No Cumplen vs Sin Atenciones por Microred */}
        <div className="card-premium rounded-2xl p-5 sm:p-6 flex flex-col">
          <h2 className="font-display text-base font-bold text-[#102A43]">
            Cumplimiento del Paquete por Microred
          </h2>
          <p className="text-[12px] text-[#102A43]/65 mb-4">
            Distribución territorial entre cumplen, no cumplen y sin atenciones
          </p>
          <div className="h-[340px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={porMicrored} margin={{ top: 8, right: 12, left: 0, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis
                  dataKey="microredShort"
                  tick={{ fontSize: 11, fill: '#102A43', fontWeight: 600 }}
                  interval={0}
                  angle={-15}
                  textAnchor="end"
                  height={48}
                />
                <YAxis tick={{ fontSize: 11, fill: '#102A43' }} />
                <Tooltip
                  formatter={(val: unknown, name: unknown) => [Number(val).toLocaleString('es-PE'), String(name)]}
                  contentStyle={{ borderRadius: '12px', border: '1px solid #CBD5E1', fontSize: '12px' }}
                />
                <Legend />
                <Bar dataKey="cumple" name="Cumplen" stackId="m" fill="#0F766E" />
                <Bar dataKey="noCumple" name="No cumplen" stackId="m" fill="#D97736" />
                <Bar dataKey="sinAtenciones" name="Sin atenciones" stackId="m" fill="#9B2C2C" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <InsightCallout
            text={
              porMicrored.length > 0
                ? `${porMicrored[0].microred} encabeza el cumplimiento proporcional con ${porMicrored[0].pctCumple}% (${porMicrored[0].cumple.toLocaleString('es-PE')} de ${porMicrored[0].total.toLocaleString('es-PE')} pacientes). Focalizar búsquedas activas en los registros sin atenciones permitirá elevar el impacto territorial.`
                : 'Sin registros por Microred para los filtros seleccionados.'
            }
          />
        </div>
      </div>

      {/* Patient Detail Modal */}
      {selectedPatient && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B1F33]/65 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl bg-white rounded-2xl border border-[#102A43]/15 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 bg-[#102A43] text-white flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#0F9D8F]">
                  Ficha de Seguimiento Nominal
                </p>
                <h3 className="font-display text-lg font-bold truncate">{selectedPatient.apellidosNombres}</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPatient(null)}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                aria-label="Cerrar ficha"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-[13px]">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-xl bg-[#F8F7F2]">
                  <p className="text-[11px] text-[#102A43]/60">DNI</p>
                  <p className="font-mono-tabular font-bold text-[#102A43]">{selectedPatient.dni}</p>
                </div>
                <div className="p-3 rounded-xl bg-[#F8F7F2]">
                  <p className="text-[11px] text-[#102A43]/60">Edad / Género</p>
                  <p className="font-bold text-[#102A43]">{selectedPatient.edad} años · {selectedPatient.genero}</p>
                </div>
                <div className="p-3 rounded-xl bg-[#F8F7F2]">
                  <p className="text-[11px] text-[#102A43]/60">Cumpleaños</p>
                  <p className="font-bold text-[#102A43]">{selectedPatient.mesCumpleanos} ({selectedPatient.fechaNacimiento})</p>
                </div>
              </div>
              <div className="flex items-start gap-2 text-[#102A43]/80">
                <MapPin className="w-4 h-4 text-[#D97736] mt-0.5 shrink-0" />
                <span>
                  Microred <strong>{selectedPatient.microred}</strong> · <strong>{selectedPatient.establecimiento}</strong> · {selectedPatient.direccion}
                </span>
              </div>
              <div className="space-y-3">
                {SEGUIMIENTO_ACTIVITY_GROUPS.map((grp) => {
                  const cols = SEGUIMIENTO_ACTIVITY_COLUMNS.filter((c) => c.groupId === grp.id);
                  return (
                    <div key={grp.id} className="rounded-xl border border-[#102A43]/12 overflow-hidden">
                      <div
                        style={{ backgroundColor: grp.headerBg }}
                        className="px-3 py-1.5 text-[11px] font-extrabold text-white tracking-wide uppercase"
                      >
                        {grp.label}
                      </div>
                      <div className="p-2.5 grid grid-cols-2 sm:grid-cols-3 gap-2 bg-white">
                        {cols.map((col) => {
                          const { done, value } = getActivityDisplay(selectedPatient, col);
                          return (
                            <div
                              key={col.key}
                              className={`px-2.5 py-1.5 rounded-lg border text-[11px] flex items-center justify-between gap-2 ${
                                done
                                  ? 'bg-[#E6F7F5] border-[#0F766E]/25 text-[#0B7A6F]'
                                  : 'bg-[#F8F7F2] border-[#102A43]/10 text-[#102A43]/55'
                              }`}
                            >
                              <span className="font-semibold truncate" title={col.label}>{col.shortLabel}</span>
                              <span className="font-mono-tabular font-bold shrink-0">{done ? value : '—'}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-4 rounded-xl bg-[#E6F7F5] border border-[#0F766E]/25">
                  <p className="text-[11.5px] font-bold text-[#0B7A6F] mb-1">
                    Actividades Realizadas ({selectedPatient.actividadesRealizadas}/{selectedPatient.actividadesProgramadas})
                  </p>
                  <p className="text-[12.5px] text-[#102A43]">{selectedPatient.listaRealizadas || 'Ninguna registrada'}</p>
                </div>
                <div className="p-4 rounded-xl bg-[#FBECEC] border border-[#9B2C2C]/25">
                  <p className="text-[11.5px] font-bold text-[#8B2626] mb-1">
                    Actividades Pendientes ({selectedPatient.actividadesPendientes})
                  </p>
                  <p className="text-[12.5px] text-[#102A43]">{selectedPatient.listaPendientes || 'Ninguna'}</p>
                </div>
              </div>
            </div>
            <div className="px-5 py-3 bg-[#F8F7F2] border-t border-[#102A43]/10 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedPatient(null)}
                className="px-4 py-2 rounded-xl bg-[#102A43] text-white text-[12.5px] font-semibold cursor-pointer"
              >
                Cerrar ficha
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
