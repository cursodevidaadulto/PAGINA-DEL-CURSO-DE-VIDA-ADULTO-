import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Award,
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Filter,
  Medal,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { fetchServerPublicDataset } from '../services/adminApiService';
import { exportRowsToExcel } from '../services/excelAnalyzers';
import { fetchPublicBatchRows } from '../services/firestoreService';
import {
  ContentDocumentItem,
  DriveDocumentItem,
  MICROREDES_RIS,
  MorbidityRow,
  PublicManifest,
} from '../types';
import { downloadRowsAsCsv } from '../utils/exportHelpers';
import { SectionDownloadActions } from './SectionDownloadActions';

interface MorbiditiesModuleProps {
  manifest?: PublicManifest;
  driveFiles: DriveDocumentItem[];
  manualDocs: ContentDocumentItem[];
  onPreviewFile: (file: DriveDocumentItem) => void;
}

const MONTH_NAMES = [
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

const ALERT_COLORS = [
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

const PAGE_SIZE = 15;

const PREFERRED_MATRIX_ORDER = [
  'DIABETES',
  'DISCAPACIDAD',
  'OBESIDAD',
  'HIPERTENSION',
  'CANCER',
  'CÁNCER',
  'VIOLENCIA',
  'TBC',
  'METAXENICAS',
  'METAXÉNICAS',
  'ZOONOTICAS',
  'ZOONÓTICAS',
  'VIH',
];

function getMatrixDisplayLabel(col: string): string {
  const u = col.toUpperCase();
  if (u === 'CANCER') return 'CÁNCER';
  if (u === 'HIPERTENSION') return 'HIPERTENSIÓN';
  if (u === 'METAXENICAS') return 'METAXÉNICAS';
  if (u === 'ZOONOTICAS') return 'ZOONÓTICAS';
  return col;
}

function getMatrixCellClasses(count: number, isTotalCol = false): string {
  if (count <= 0) {
    return isTotalCol
      ? 'bg-[#E6F7EE] text-[#11653A] font-bold'
      : 'bg-[#E6F7EE] text-[#11653A]';
  }
  if (count === 1) {
    return isTotalCol
      ? 'bg-[#FEF3D1] text-[#8F5900] font-extrabold'
      : 'bg-[#FEF3D1] text-[#8F5900] font-semibold';
  }
  if (isTotalCol) {
    return count >= 50
      ? 'bg-[#F4B8B5] text-[#6B0F0F] font-extrabold'
      : 'bg-[#F9D0CE] text-[#7F1212] font-extrabold';
  }
  if (count >= 25) return 'bg-[#F5C2BF] text-[#6B0F0F] font-extrabold';
  return 'bg-[#FBE3E2] text-[#9B1C1C] font-bold';
}

function medalStyle(pos: number): string {
  if (pos === 1) return 'bg-amber-400 text-[#102A43] ring-2 ring-amber-200';
  if (pos === 2) return 'bg-slate-300 text-[#102A43] ring-2 ring-slate-200';
  if (pos === 3) return 'bg-[#F07832] text-white ring-2 ring-[#F07832]/30';
  return 'bg-[#102A43]/8 text-[#102A43]';
}

interface MatrixRow {
  ipress: string;
  microred: string;
  counts: Record<string, number>;
  total: number;
}

export const MorbiditiesModule: React.FC<MorbiditiesModuleProps> = ({
  manifest,
}) => {
  const [rows, setRows] = useState<MorbidityRow[]>([]);
  const [localManifest, setLocalManifest] = useState<PublicManifest | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedMicrored, setSelectedMicrored] = useState('Todas');
  const [selectedEstablecimiento, setSelectedEstablecimiento] = useState('Todos');
  const [selectedAlerta, setSelectedAlerta] = useState('Todas');
  const [selectedMes, setSelectedMes] = useState('Todos');

  // Dedicated segmentation and interactivity for Detalle de Morbilidad matrix
  const [tableMicrored, setTableMicrored] = useState('Todas');
  const [tableIpress, setTableIpress] = useState('Todos');
  const [matrixSortKey, setMatrixSortKey] = useState<string>('ipress');
  const [matrixSortAsc, setMatrixSortAsc] = useState<boolean>(true);
  const [activeCellDetail, setActiveCellDetail] = useState<{
    ipress: string;
    microred: string;
    alerta: string;
    casos: number;
    rowTotal: number;
    colTotal: number;
  } | null>(null);
  const [page, setPage] = useState(1);

  const topChartRef = useRef<HTMLDivElement>(null);
  const microredChartRef = useRef<HTMLDivElement>(null);
  const monthlyChartRef = useRef<HTMLDivElement>(null);
  const rankingRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const serverRes = await fetchServerPublicDataset<MorbidityRow>('morbilidades');
        if (active && serverRes.rows?.length) {
          setRows(serverRes.rows);
          if (serverRes.manifest) setLocalManifest(serverRes.manifest);
          return;
        }
        if (manifest?.batchIds && manifest.batchIds.length > 0) {
          const data = await fetchPublicBatchRows<MorbidityRow>(manifest);
          if (active && data.length > 0) {
            setRows(data);
            return;
          }
        }
        if (active) setRows([]);
      } catch {
        if (active) setRows([]);
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [manifest]);

  const effectiveManifest = localManifest || manifest || null;
  const manifestSummary = (effectiveManifest?.summary || {}) as Record<string, unknown>;

  const isAlertaFormat = useMemo(() => {
    if (manifestSummary.formato === 'alertas') return true;
    return rows.some((r) => r.codigoCie.startsWith('ALR-') || typeof r.mes === 'number');
  }, [manifestSummary.formato, rows]);

  const hasGenderSplit = useMemo(
    () => rows.some((r) => r.femenino > 0 || r.masculino > 0),
    [rows]
  );

  const establecimientoOptions = useMemo(() => {
    const source =
      selectedMicrored === 'Todas'
        ? rows
        : rows.filter((r) => r.microred === selectedMicrored);
    const set = new Set(source.map((r) => r.ipress).filter(Boolean));
    return ['Todos', ...Array.from(set).sort((a, b) => a.localeCompare(b, 'es'))];
  }, [rows, selectedMicrored]);

  const alertaOptions = useMemo(() => {
    const set = new Set(rows.map((r) => r.diagnostico).filter(Boolean));
    return ['Todas', ...Array.from(set).sort()];
  }, [rows]);

  const mesOptions = useMemo(() => {
    const nums = Array.from(
      new Set(rows.map((r) => r.mes).filter((m): m is number => typeof m === 'number' && m >= 1 && m <= 12))
    ).sort((a, b) => a - b);
    return nums;
  }, [rows]);

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      if (selectedMicrored !== 'Todas' && r.microred !== selectedMicrored) return false;
      if (selectedEstablecimiento !== 'Todos' && r.ipress !== selectedEstablecimiento) return false;
      if (selectedAlerta !== 'Todas' && r.diagnostico !== selectedAlerta) return false;
      if (selectedMes !== 'Todos' && String(r.mes ?? '') !== selectedMes) return false;
      return true;
    });
  }, [rows, selectedMicrored, selectedEstablecimiento, selectedAlerta, selectedMes]);

  const topDiagnoses = useMemo(() => {
    const map = new Map<
      string,
      { codigoCie: string; diagnostico: string; masculino: number; femenino: number; total: number }
    >();
    for (const r of filtered) {
      const key = isAlertaFormat ? r.diagnostico : r.codigoCie;
      const curr = map.get(key) || {
        codigoCie: r.codigoCie,
        diagnostico: r.diagnostico,
        masculino: 0,
        femenino: 0,
        total: 0,
      };
      curr.masculino += r.masculino;
      curr.femenino += r.femenino;
      curr.total += r.total;
      map.set(key, curr);
    }
    return Array.from(map.values())
      .sort((a, b) => b.total - a.total)
      .slice(0, 10);
  }, [filtered, isAlertaFormat]);

  const byMicrored = useMemo(() => {
    const map = new Map<string, { microred: string; total: number }>();
    for (const r of filtered) {
      const curr = map.get(r.microred) || { microred: r.microred, total: 0 };
      curr.total += r.total;
      map.set(r.microred, curr);
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [filtered]);

  const byMonth = useMemo(() => {
    if (mesOptions.length === 0) return [];
    const map = new Map<number, number>();
    for (const r of filtered) {
      if (typeof r.mes === 'number') {
        map.set(r.mes, (map.get(r.mes) || 0) + r.total);
      }
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([mesNum, total]) => ({
        mesNum,
        mes: MONTH_NAMES[mesNum - 1]?.slice(0, 3) || `M${mesNum}`,
        mesFull: MONTH_NAMES[mesNum - 1] || `Mes ${mesNum}`,
        total,
      }));
  }, [filtered, mesOptions.length]);

  const ipressRanking = useMemo(() => {
    const map = new Map<
      string,
      { ipress: string; microred: string; total: number; alerts: Record<string, number> }
    >();
    for (const r of filtered) {
      const key = `${r.microred}__${r.ipress}`;
      const cur = map.get(key) || { ipress: r.ipress, microred: r.microred, total: 0, alerts: {} };
      cur.total += r.total;
      cur.alerts[r.diagnostico] = (cur.alerts[r.diagnostico] || 0) + r.total;
      map.set(key, cur);
    }
    return Array.from(map.values())
      .sort((a, b) => b.total - a.total)
      .slice(0, 15)
      .map((item, idx) => ({
        posicion: idx + 1,
        ipress: item.ipress,
        microred: item.microred,
        total: item.total,
        principalAlerta: Object.entries(item.alerts).sort((a, b) => b[1] - a[1])[0]?.[0] || '—',
      }));
  }, [filtered]);

  const summary = useMemo(() => {
    const total = filtered.reduce((s, r) => s + r.total, 0);
    const masc = filtered.reduce((s, r) => s + r.masculino, 0);
    const fem = filtered.reduce((s, r) => s + r.femenino, 0);
    const distintos = new Set(filtered.map((r) => (isAlertaFormat ? r.diagnostico : r.codigoCie))).size;
    const ipressCount = new Set(filtered.map((r) => r.ipress)).size;
    const microredCount = new Set(filtered.map((r) => r.microred)).size;
    const peakMonth = byMonth.reduce(
      (max, c) => (c.total > max.total ? c : max),
      { mesFull: '—', total: 0, mes: '—', mesNum: 0 }
    );
    const topItem = topDiagnoses[0];
    const topPct = topItem && total > 0 ? Number(((topItem.total / total) * 100).toFixed(1)) : 0;

    return {
      total,
      masc,
      fem,
      distintos,
      ipressCount,
      microredCount,
      peakMonth,
      topItem,
      topPct,
    };
  }, [filtered, isAlertaFormat, byMonth, topDiagnoses]);

  // Dynamic, high-impact epidemiological interpretations per chart
  const chartAnalyses = useMemo(() => {
    const total = summary.total;

    // 1. Top 10 Alertas
    let top = '';
    if (topDiagnoses.length > 0 && total > 0) {
      const first = topDiagnoses[0];
      const second = topDiagnoses[1];
      const top3Sum = topDiagnoses.slice(0, 3).reduce((s, d) => s + d.total, 0);
      const top1Pct = ((first.total / total) * 100).toFixed(1);
      const top3Pct = ((top3Sum / total) * 100).toFixed(1);
      if (second) {
        top = `${first.diagnostico} lidera la carga con ${first.total.toLocaleString('es-PE')} casos (${top1Pct}%), superando ampliamente a ${second.diagnostico} (${second.total.toLocaleString('es-PE')}). Las 3 primeras condiciones concentran el ${top3Pct}% del total, por lo que deben priorizarse intervenciones preventivas y seguimiento continuo.`;
      } else {
        top = `${first.diagnostico} representa el 100% de la selección actual con ${first.total.toLocaleString('es-PE')} casos registrados, permitiendo focalizar el control clínico directo en esta condición.`;
      }
    }

    // 2. Distribución por Microred
    let microred = '';
    if (byMicrored.length > 0 && total > 0) {
      const topMr = byMicrored[0];
      const lowMr = byMicrored[byMicrored.length - 1];
      const topMrPct = ((topMr.total / total) * 100).toFixed(1);
      if (byMicrored.length >= 3) {
        const top3MrSum = byMicrored.slice(0, 3).reduce((s, m) => s + m.total, 0);
        const top3MrPct = ((top3MrSum / total) * 100).toFixed(1);
        microred = `La Microred ${topMr.microred} concentra el ${topMrPct}% de los casos (${topMr.total.toLocaleString('es-PE')}), frente a ${lowMr.total.toLocaleString('es-PE')} en ${lowMr.microred}. Las 3 microredes con mayor carga agrupan el ${top3MrPct}% del total y requieren asistencia técnica prioritaria.`;
      } else if (byMicrored.length === 2) {
        microred = `La Microred ${topMr.microred} reúne el ${topMrPct}% (${topMr.total.toLocaleString('es-PE')} casos), superando a ${lowMr.microred} (${lowMr.total.toLocaleString('es-PE')} casos).`;
      } else {
        microred = `La selección muestra exclusivamente a la Microred ${topMr.microred} con ${topMr.total.toLocaleString('es-PE')} casos registrados.`;
      }
    }

    // 3. Evolución Mensual
    let monthly = '';
    if (byMonth.length > 0 && total > 0) {
      const peak = summary.peakMonth;
      const lowest = byMonth.reduce((min, c) => (c.total < min.total ? c : min), byMonth[0]);
      const peakPct = ((peak.total / total) * 100).toFixed(1);
      if (byMonth.length >= 2) {
        const last = byMonth[byMonth.length - 1];
        const prev = byMonth[byMonth.length - 2];
        const diff = last.total - prev.total;
        const pctVar = prev.total > 0 ? Math.abs((diff / prev.total) * 100).toFixed(1) : '0.0';
        const trendWord =
          diff > 0
            ? `un incremento del ${pctVar}%`
            : diff < 0
            ? `una reducción del ${pctVar}%`
            : 'estabilidad';
        monthly = `El pico máximo ocurrió en ${peak.mesFull} con ${peak.total.toLocaleString('es-PE')} alertas (${peakPct}% del periodo), frente a ${lowest.total.toLocaleString('es-PE')} en ${lowest.mesFull}. El cierre (${last.mesFull}) registra ${trendWord} respecto a ${prev.mesFull}.`;
      } else {
        monthly = `${byMonth[0].mesFull} concentra ${byMonth[0].total.toLocaleString('es-PE')} alertas en el periodo filtrado.`;
      }
    }

    // 4. Ranking IPRESS
    let ranking = '';
    if (ipressRanking.length > 0 && total > 0) {
      const first = ipressRanking[0];
      const top1Pct = ((first.total / total) * 100).toFixed(1);
      const top3Sum = ipressRanking.slice(0, 3).reduce((s, r) => s + r.total, 0);
      const top3Pct = ((top3Sum / total) * 100).toFixed(1);
      ranking = `${first.ipress} (${first.microred}) encabeza el ranking con ${first.total.toLocaleString('es-PE')} casos (${top1Pct}%), predominando ${first.principalAlerta}. Los 3 primeros Establecimientos de Salud reúnen el ${top3Pct}% de la carga total filtrada.`;
    }

    return { top, microred, monthly, ranking };
  }, [summary, topDiagnoses, byMicrored, byMonth, ipressRanking]);

  // Dedicated matrix options (segmented inside Detalle de Morbilidad)
  const tableMicroredOptions = useMemo(() => {
    const set = new Set(filtered.map((r) => r.microred).filter(Boolean));
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [filtered]);

  const tableIpressOptions = useMemo(() => {
    const source =
      tableMicrored === 'Todas'
        ? filtered
        : filtered.filter((r) => r.microred === tableMicrored);
    const set = new Set(source.map((r) => r.ipress).filter(Boolean));
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [filtered, tableMicrored]);

  // All morbidity columns ordered to match the reference matrix
  const matrixColumns = useMemo(() => {
    const present = new Set(
      filtered.map((r) => (isAlertaFormat ? r.diagnostico : r.codigoCie || r.diagnostico)).filter(Boolean)
    );
    const ordered: string[] = [];
    for (const pref of PREFERRED_MATRIX_ORDER) {
      for (const col of present) {
        if (col.toUpperCase() === pref.toUpperCase() && !ordered.includes(col)) {
          ordered.push(col);
        }
      }
    }
    const rest = Array.from(present)
      .filter((c) => !ordered.includes(c))
      .sort((a, b) => a.localeCompare(b, 'es'));
    return [...ordered, ...rest];
  }, [filtered, isAlertaFormat]);

  // Matrix rows scoped by Detalle de Morbilidad's own segmentation
  const matrixRows = useMemo<MatrixRow[]>(() => {
    const scoped = filtered.filter((r) => {
      if (tableMicrored !== 'Todas' && r.microred !== tableMicrored) return false;
      if (tableIpress !== 'Todos' && r.ipress !== tableIpress) return false;
      return true;
    });

    const map = new Map<string, MatrixRow>();
    for (const r of scoped) {
      const ip = r.ipress || 'SIN ESPECIFICAR';
      const mr = r.microred || '';
      const key = `${mr}__${ip}`;
      const col = isAlertaFormat ? r.diagnostico : r.codigoCie || r.diagnostico;
      const existing = map.get(key) || {
        ipress: ip,
        microred: mr,
        counts: {},
        total: 0,
      };
      if (col) {
        existing.counts[col] = (existing.counts[col] || 0) + Number(r.total || 0);
      }
      existing.total += Number(r.total || 0);
      map.set(key, existing);
    }

    const list = Array.from(map.values());
    list.sort((a, b) => {
      if (matrixSortKey === 'ipress') {
        const cmp = a.ipress.localeCompare(b.ipress, 'es');
        return matrixSortAsc ? cmp : -cmp;
      }
      if (matrixSortKey === 'total') {
        const diff = a.total - b.total;
        return matrixSortAsc ? diff : -diff || a.ipress.localeCompare(b.ipress, 'es');
      }
      const av = a.counts[matrixSortKey] || 0;
      const bv = b.counts[matrixSortKey] || 0;
      const diff = av - bv;
      return matrixSortAsc ? diff : -diff || a.ipress.localeCompare(b.ipress, 'es');
    });
    return list;
  }, [filtered, tableMicrored, tableIpress, isAlertaFormat, matrixSortKey, matrixSortAsc]);

  const matrixTotals = useMemo(() => {
    const byCol: Record<string, number> = {};
    let grandTotal = 0;
    for (const c of matrixColumns) byCol[c] = 0;
    for (const row of matrixRows) {
      for (const c of matrixColumns) {
        byCol[c] = (byCol[c] || 0) + (row.counts[c] || 0);
      }
      grandTotal += row.total;
    }
    return { byCol, grandTotal };
  }, [matrixRows, matrixColumns]);

  const isMicroredFiltered = tableMicrored !== 'Todas' || selectedMicrored !== 'Todas';
  const effectivePageSize = isMicroredFiltered ? Math.max(1, matrixRows.length) : PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(matrixRows.length / effectivePageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedMatrixRows = matrixRows.slice(
    (safePage - 1) * effectivePageSize,
    safePage * effectivePageSize
  );
  const maxIpressTotal = Math.max(1, ...ipressRanking.map((r) => r.total));

  const toggleMatrixSort = (key: string) => {
    if (matrixSortKey === key) {
      setMatrixSortAsc((prev) => !prev);
    } else {
      setMatrixSortKey(key);
      setMatrixSortAsc(key === 'ipress');
    }
    setPage(1);
  };

  const resetFilters = () => {
    setSelectedMicrored('Todas');
    setSelectedEstablecimiento('Todos');
    setSelectedAlerta('Todas');
    setSelectedMes('Todos');
    setTableMicrored('Todas');
    setTableIpress('Todos');
    setActiveCellDetail(null);
    setPage(1);
  };

  const resetTableSegmentation = () => {
    setTableMicrored('Todas');
    setTableIpress('Todos');
    setActiveCellDetail(null);
    setPage(1);
  };

  const buildDetailExportRows = () =>
    matrixRows.map((row, idx) => {
      const obj: Record<string, string | number | boolean | null | undefined> = {
        'N.º': idx + 1,
        Establecimiento: row.ipress,
        Microred: row.microred,
      };
      for (const col of matrixColumns) {
        obj[getMatrixDisplayLabel(col)] = row.counts[col] || 0;
      }
      obj['Total general'] = row.total;
      return obj;
    });

  const exportMeta = (modulo: string) => ({
    modulo,
    periodo: effectiveManifest?.period || 'Vigente',
    filtros: `Microred: ${tableMicrored !== 'Todas' ? tableMicrored : selectedMicrored} | Establecimiento de Salud: ${tableIpress !== 'Todos' ? tableIpress : selectedEstablecimiento} | Alerta: ${selectedAlerta} | Mes: ${selectedMes}`,
    fuente: effectiveManifest?.fileName || 'Google Drive RIS San Ignacio',
  });

  const handleExportExcel = () => {
    exportRowsToExcel(
      buildDetailExportRows(),
      'RIS_San_Ignacio_Detalle_Morbilidad',
      'Detalle de Morbilidad',
      exportMeta('Detalle de Morbilidad por Establecimiento')
    );
  };

  const handleExportCsv = () => {
    downloadRowsAsCsv(
      buildDetailExportRows(),
      'RIS_San_Ignacio_Detalle_Morbilidad'
    );
  };

  const handleExportTopExcel = () => {
    const data = topDiagnoses.map((d, i) =>
      hasGenderSplit
        ? {
            Posicion: i + 1,
            Condicion: d.diagnostico,
            Femenino: d.femenino,
            Masculino: d.masculino,
            Total: d.total,
          }
        : { Posicion: i + 1, Alerta: d.diagnostico, Casos: d.total }
    );
    exportRowsToExcel(data, 'Morbilidad_Top10_Alertas', 'Top 10 Alertas', exportMeta('Top 10 Alertas de Morbilidad'));
  };

  const handleExportTopCsv = () => {
    const data = topDiagnoses.map((d, i) =>
      hasGenderSplit
        ? {
            Posicion: i + 1,
            Condicion: d.diagnostico,
            Femenino: d.femenino,
            Masculino: d.masculino,
            Total: d.total,
          }
        : { Posicion: i + 1, Alerta: d.diagnostico, Casos: d.total }
    );
    downloadRowsAsCsv(data, 'Morbilidad_Top10_Alertas');
  };

  const handleExportMicroredExcel = () => {
    const data = byMicrored.map((m, i) => ({
      Posicion: i + 1,
      Microred: m.microred,
      Casos: m.total,
    }));
    exportRowsToExcel(data, 'Morbilidad_Por_Microred', 'Por Microred', exportMeta('Distribución por Microred'));
  };

  const handleExportMicroredCsv = () => {
    const data = byMicrored.map((m, i) => ({
      Posicion: i + 1,
      Microred: m.microred,
      Casos: m.total,
    }));
    downloadRowsAsCsv(data, 'Morbilidad_Por_Microred');
  };

  const handleExportMonthlyExcel = () => {
    const data = byMonth.map((m) => ({
      Mes: m.mesFull,
      Alertas: m.total,
    }));
    exportRowsToExcel(data, 'Morbilidad_Evolucion_Mensual', 'Evolución Mensual', exportMeta('Evolución Mensual de Alertas'));
  };

  const handleExportMonthlyCsv = () => {
    const data = byMonth.map((m) => ({
      Mes: m.mesFull,
      Alertas: m.total,
    }));
    downloadRowsAsCsv(data, 'Morbilidad_Evolucion_Mensual');
  };

  const handleExportRankingExcel = () => {
    const data = ipressRanking.map((r) => ({
      Posicion: r.posicion,
      Microred: r.microred,
      'Establecimiento de Salud': r.ipress,
      Casos: r.total,
      Porcentaje: summary.total > 0 ? `${((r.total / summary.total) * 100).toFixed(1)}%` : '0%',
      Principal_Alerta: r.principalAlerta,
    }));
    exportRowsToExcel(
      data,
      'Morbilidad_Ranking_Establecimientos',
      'Ranking EESS',
      exportMeta('Ranking de Establecimientos de Salud')
    );
  };

  const handleExportRankingCsv = () => {
    const data = ipressRanking.map((r) => ({
      Posicion: r.posicion,
      Microred: r.microred,
      'Establecimiento de Salud': r.ipress,
      Casos: r.total,
      Porcentaje: summary.total > 0 ? `${((r.total / summary.total) * 100).toFixed(1)}%` : '0%',
      Principal_Alerta: r.principalAlerta,
    }));
    downloadRowsAsCsv(data, 'Morbilidad_Ranking_Establecimientos');
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="card-premium rounded-2xl p-5 sm:p-6 text-center">
        <h1 className="font-display text-xl sm:text-2xl font-bold text-[#102A43]">
          {isAlertaFormat
            ? 'Alertas de Morbilidad del Adulto'
            : 'Reporte de Morbilidades del Adulto (CIE-10)'}
        </h1>
        {!isAlertaFormat && (
          <p className="text-[13.5px] text-[#102A43]/70 mt-1">
            Perfil epidemiológico consolidado de diagnósticos frecuentes por microred, establecimiento de salud y sexo.
          </p>
        )}
      </div>

      {/* Filters */}
      <div className="card-premium rounded-2xl p-4 sm:p-5 space-y-3 no-print">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 text-[13px] font-bold text-[#102A43]">
            <Filter className="w-4 h-4 text-[#F07832]" />
            Filtros Epidemiológicos
          </span>
          <button
            type="button"
            onClick={resetFilters}
            className="text-[12px] font-semibold text-[#F07832] hover:underline cursor-pointer"
          >
            Restablecer
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <select
            value={selectedMicrored}
            onChange={(e) => {
              const nextMr = e.target.value;
              setSelectedMicrored(nextMr);
              setSelectedEstablecimiento('Todos');
              setPage(1);
            }}
            className="px-3 py-2 text-[13px] bg-white border border-[#102A43]/15 rounded-xl text-[#102A43] font-semibold"
          >
            <option value="Todas">Microred</option>
            {MICROREDES_RIS.map((mr) => (
              <option key={mr} value={mr}>
                {mr}
              </option>
            ))}
          </select>

          <select
            value={selectedEstablecimiento}
            onChange={(e) => {
              setSelectedEstablecimiento(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-[13px] bg-white border border-[#102A43]/15 rounded-xl text-[#102A43] font-semibold"
          >
            {establecimientoOptions.map((est) => (
              <option key={est} value={est}>
                {est === 'Todos' ? 'Establecimiento' : est}
              </option>
            ))}
          </select>

          <select
            value={selectedAlerta}
            onChange={(e) => {
              setSelectedAlerta(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-[13px] bg-white border border-[#102A43]/15 rounded-xl text-[#102A43] font-semibold"
          >
            {alertaOptions.map((al) => (
              <option key={al} value={al}>
                {al === 'Todas' ? (isAlertaFormat ? 'Alerta' : 'Diagnóstico') : al}
              </option>
            ))}
          </select>

          {mesOptions.length > 0 && (
            <select
              value={selectedMes}
              onChange={(e) => {
                setSelectedMes(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 text-[13px] bg-white border border-[#102A43]/15 rounded-xl text-[#102A43] font-semibold"
            >
              <option value="Todos">Mes</option>
              {mesOptions.map((m) => (
                <option key={m} value={String(m)}>
                  {MONTH_NAMES[m - 1] || `Mes ${m}`}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {loading ? (
        <div className="card-premium rounded-2xl p-10 text-center text-[#102A43]/65 text-sm">
          Cargando perfil de morbilidades...
        </div>
      ) : filtered.length === 0 ? (
        <div className="card-premium rounded-2xl p-10 text-center">
          <Activity className="w-10 h-10 text-[#102A43]/25 mx-auto mb-3" />
          <h2 className="font-display text-lg font-bold text-[#102A43] mb-1.5">
            Sin datos que coincidan con el filtro
          </h2>
          <p className="text-[13.5px] text-[#102A43]/70 max-w-lg mx-auto">
            {rows.length === 0
              ? 'Sincronice el archivo de Alertas de Morbilidad desde el módulo de Administración.'
              : 'Restablezca los filtros para visualizar todos los registros.'}
          </p>
        </div>
      ) : (
        <>
          {/* KPI Cards */}
          <div className="space-y-2.5">
            <div className="px-1">
              <span className="text-[12px] font-bold uppercase tracking-wide text-[#102A43]/65">
                Resumen General
              </span>
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5 items-stretch">
              <div className="rounded-2xl p-4 bg-gradient-to-br from-[#102A43] to-[#1A4266] text-white shadow-md flex flex-col justify-between min-h-[112px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-bold uppercase tracking-wide text-slate-200">
                    {isAlertaFormat ? 'Total Alertas' : 'Total Atenciones'}
                  </span>
                  <AlertCircle className="w-4 h-4 text-[#F07832] shrink-0" />
                </div>
                <p className="font-mono-tabular text-2xl sm:text-[26px] leading-tight font-extrabold my-1.5">
                  {summary.total.toLocaleString('es-PE')}
                </p>
                <span className="text-[11px] text-slate-300/80 min-h-[16px]">&nbsp;</span>
              </div>

              <div className="card-premium rounded-2xl p-4 border-l-4 border-l-[#F07832] flex flex-col justify-between min-h-[112px]">
                <p className="text-[10.5px] font-bold uppercase tracking-wide text-[#102A43]/70">
                  {isAlertaFormat ? 'Tipos de Alerta' : 'Diagnósticos'}
                </p>
                <p className="font-mono-tabular text-2xl sm:text-[26px] leading-tight font-extrabold text-[#F07832] my-1.5">
                  {summary.distintos.toLocaleString('es-PE')}
                </p>
                <span className="text-[11px] text-[#102A43]/60 min-h-[16px]">&nbsp;</span>
              </div>

              <div className="card-premium rounded-2xl p-4 border-l-4 border-l-[#0F9D8F] flex flex-col justify-between min-h-[112px]">
                <p className="text-[10.5px] font-bold uppercase tracking-wide text-[#0B7A6F]">
                  Establecimientos de Salud con Casos
                </p>
                <p className="font-mono-tabular text-2xl sm:text-[26px] leading-tight font-extrabold text-[#102A43] my-1.5">
                  {summary.ipressCount.toLocaleString('es-PE')}
                </p>
                <span className="text-[11px] text-[#102A43]/60 min-h-[16px]">
                  {summary.microredCount} microredes
                </span>
              </div>

              {hasGenderSplit ? (
                <>
                  <div className="card-premium rounded-2xl p-4 border-l-4 border-l-pink-500 flex flex-col justify-between min-h-[112px]">
                    <p className="text-[10.5px] font-bold uppercase tracking-wide text-[#102A43]/70">
                      Femenino
                    </p>
                    <p className="font-mono-tabular text-2xl sm:text-[26px] leading-tight font-extrabold text-[#102A43] my-1.5">
                      {summary.fem.toLocaleString('es-PE')}
                    </p>
                    <span className="text-[11px] text-[#102A43]/60 min-h-[16px]">&nbsp;</span>
                  </div>
                  <div className="card-premium rounded-2xl p-4 border-l-4 border-l-sky-600 flex flex-col justify-between min-h-[112px]">
                    <p className="text-[10.5px] font-bold uppercase tracking-wide text-[#102A43]/70">
                      Masculino
                    </p>
                    <p className="font-mono-tabular text-2xl sm:text-[26px] leading-tight font-extrabold text-[#102A43] my-1.5">
                      {summary.masc.toLocaleString('es-PE')}
                    </p>
                    <span className="text-[11px] text-[#102A43]/60 min-h-[16px]">&nbsp;</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="card-premium rounded-2xl p-4 border-l-4 border-l-amber-500 flex flex-col justify-between min-h-[112px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-bold uppercase tracking-wide text-[#102A43]/70">
                        Mes Pico
                      </span>
                      <Calendar className="w-4 h-4 text-amber-600 shrink-0" />
                    </div>
                    <p className="font-mono-tabular text-2xl sm:text-[26px] leading-tight font-extrabold text-[#102A43] my-1.5">
                      {summary.peakMonth.total.toLocaleString('es-PE')}
                    </p>
                    <span className="text-[11px] font-semibold text-[#102A43]/65 min-h-[16px] truncate">
                      {summary.peakMonth.mesFull}
                    </span>
                  </div>

                  <div className="card-premium rounded-2xl p-4 border-l-4 border-l-red-500 flex flex-col justify-between min-h-[112px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-bold uppercase tracking-wide text-[#102A43]/70">
                        Principal Alerta
                      </span>
                      <TrendingUp className="w-4 h-4 text-red-600 shrink-0" />
                    </div>
                    <p className="font-mono-tabular text-2xl sm:text-[26px] leading-tight font-extrabold text-red-700 my-1.5">
                      {(summary.topItem?.total || 0).toLocaleString('es-PE')}
                    </p>
                    <span
                      className="text-[11px] font-semibold text-[#102A43]/65 min-h-[16px] truncate"
                      title={summary.topItem?.diagnostico}
                    >
                      {summary.topItem?.diagnostico || '—'} ({summary.topPct}%)
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Quick Epidemiological Highlight Banner */}
          {summary.topItem && (
            <div className="rounded-2xl bg-gradient-to-r from-[#102A43] to-[#1D4367] text-white px-5 py-4 flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[#F07832] flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4 text-white" />
              </div>
              <p className="text-[13px] leading-relaxed text-slate-100">
                <strong className="text-[#F07832]">{summary.topItem.diagnostico}</strong> encabeza la
                carga epidemiológica con{' '}
                <strong className="font-mono-tabular">{summary.topItem.total.toLocaleString('es-PE')}</strong>{' '}
                casos ({summary.topPct}%).
                {byMicrored[0]
                  ? ` La Microred ${byMicrored[0].microred} lidera en volumen con ${byMicrored[0].total.toLocaleString('es-PE')} registros.`
                  : ''}
              </p>
            </div>
          )}

          {/* Charts Grid */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <div ref={topChartRef} className="xl:col-span-7 card-premium rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="font-display text-base font-bold text-[#102A43]">
                  {isAlertaFormat
                    ? 'Top 10 Alertas de Morbilidad del Adulto'
                    : 'Top 10 Diagnósticos CIE-10'}
                </h2>
                <SectionDownloadActions
                  targetRef={topChartRef}
                  fileName="Morbilidad_Top10_Alertas"
                  onExportExcel={handleExportTopExcel}
                  onExportCsv={handleExportTopCsv}
                />
              </div>
              <div className="h-[340px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={topDiagnoses}
                    layout="vertical"
                    margin={{ top: 5, right: 56, left: 10, bottom: 5 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                    <XAxis type="number" tick={{ fontSize: 11.5, fill: '#102A43' }} />
                    <YAxis
                      type="category"
                      dataKey={isAlertaFormat ? 'diagnostico' : 'codigoCie'}
                      width={isAlertaFormat ? 128 : 68}
                      tick={{ fontSize: 11.5, fill: '#102A43', fontWeight: 700 }}
                    />
                    <Tooltip
                      formatter={(value: unknown, name: unknown) => [
                        Number(value).toLocaleString('es-PE'),
                        String(name),
                      ]}
                      contentStyle={{ borderRadius: '12px', fontSize: '12.5px' }}
                    />
                    {hasGenderSplit ? (
                      <>
                        <Legend />
                        <Bar dataKey="femenino" name="Femenino" stackId="a" fill="#F07832" />
                        <Bar dataKey="masculino" name="Masculino" stackId="a" fill="#102A43" radius={[0, 6, 6, 0]}>
                          <LabelList
                            dataKey="total"
                            position="right"
                            formatter={(v: unknown) => Number(v).toLocaleString('es-PE')}
                            style={{ fontSize: 11, fontWeight: 700, fill: '#102A43' }}
                          />
                        </Bar>
                      </>
                    ) : (
                      <Bar
                        dataKey="total"
                        name="Casos"
                        radius={[0, 6, 6, 0]}
                        cursor="pointer"
                        onClick={(b) => {
                          const p = (b as unknown as { payload?: { diagnostico?: string } })?.payload;
                          if (p?.diagnostico) {
                            setSelectedAlerta(String(p.diagnostico));
                            setPage(1);
                          }
                        }}
                      >
                        {topDiagnoses.map((d, i) => (
                          <Cell key={d.diagnostico} fill={ALERT_COLORS[i % ALERT_COLORS.length]} />
                        ))}
                        <LabelList
                          dataKey="total"
                          position="right"
                          formatter={(v: unknown) => Number(v).toLocaleString('es-PE')}
                          style={{ fontSize: 11, fontWeight: 700, fill: '#102A43' }}
                        />
                      </Bar>
                    )}
                  </BarChart>
                </ResponsiveContainer>
              </div>
              {chartAnalyses.top && (
                <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                  <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                    <Sparkles className="w-3.5 h-3.5" />
                  </span>
                  <p className="text-[12.5px] leading-relaxed text-[#102A43] font-medium">
                    {chartAnalyses.top}
                  </p>
                </div>
              )}
            </div>

            <div ref={microredChartRef} className="xl:col-span-5 card-premium rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="font-display text-base font-bold text-[#102A43]">
                  Distribución por Microred
                </h2>
                <SectionDownloadActions
                  targetRef={microredChartRef}
                  fileName="Morbilidad_Por_Microred"
                  onExportExcel={handleExportMicroredExcel}
                  onExportCsv={handleExportMicroredCsv}
                />
              </div>
              <div className="h-[340px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={byMicrored} margin={{ top: 26, right: 12, left: 0, bottom: 28 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                    <XAxis
                      dataKey="microred"
                      tick={{ fontSize: 10.5, fill: '#102A43', fontWeight: 600 }}
                      angle={-20}
                      textAnchor="end"
                      interval={0}
                    />
                    <YAxis tick={{ fontSize: 11.5, fill: '#102A43' }} />
                    <Tooltip formatter={(val: unknown) => [Number(val).toLocaleString('es-PE'), 'Casos']} />
                    <Bar
                      dataKey="total"
                      name="Casos"
                      fill="#102A43"
                      radius={[6, 6, 0, 0]}
                      cursor="pointer"
                      onClick={(b) => {
                        const p = (b as unknown as { payload?: { microred?: string } })?.payload;
                        if (p?.microred) {
                          setSelectedMicrored(String(p.microred));
                          setPage(1);
                        }
                      }}
                    >
                      {byMicrored.map((m, idx) => (
                        <Cell
                          key={m.microred}
                          fill={ALERT_COLORS[idx % ALERT_COLORS.length]}
                        />
                      ))}
                      <LabelList
                        dataKey="total"
                        position="top"
                        formatter={(v: unknown) => Number(v).toLocaleString('es-PE')}
                        style={{ fontSize: 11, fontWeight: 700, fill: '#102A43' }}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              {chartAnalyses.microred && (
                <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                  <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                    <Sparkles className="w-3.5 h-3.5" />
                  </span>
                  <p className="text-[12.5px] leading-relaxed text-[#102A43] font-medium">
                    {chartAnalyses.microred}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Monthly Trend + IPRESS Ranking */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {byMonth.length > 0 && (
              <div ref={monthlyChartRef} className="xl:col-span-6 card-premium rounded-2xl p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <h2 className="font-display text-base font-bold text-[#102A43]">
                    Evolución Mensual de Alertas
                  </h2>
                  <SectionDownloadActions
                    targetRef={monthlyChartRef}
                    fileName="Morbilidad_Evolucion_Mensual"
                    onExportExcel={handleExportMonthlyExcel}
                    onExportCsv={handleExportMonthlyCsv}
                  />
                </div>
                <div className="h-[290px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={byMonth} margin={{ top: 26, right: 12, left: 0, bottom: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                      <XAxis dataKey="mes" tick={{ fontSize: 11.5, fill: '#102A43', fontWeight: 600 }} />
                      <YAxis tick={{ fontSize: 11.5, fill: '#102A43' }} />
                      <Tooltip
                        formatter={(val: unknown) => [Number(val).toLocaleString('es-PE'), 'Alertas']}
                        labelFormatter={(lbl, payload) => payload?.[0]?.payload?.mesFull || lbl}
                      />
                      <Bar
                        dataKey="total"
                        radius={[6, 6, 0, 0]}
                        cursor="pointer"
                        onClick={(b) => {
                          const p = (b as unknown as { payload?: { mesNum?: number } })?.payload;
                          if (p?.mesNum) {
                            setSelectedMes(String(p.mesNum));
                            setPage(1);
                          }
                        }}
                      >
                        {byMonth.map((m) => (
                          <Cell
                            key={m.mesNum}
                            fill={
                              m.mesNum === summary.peakMonth.mesNum
                                ? '#F07832'
                                : '#1E4E79'
                            }
                          />
                        ))}
                        <LabelList
                          dataKey="total"
                          position="top"
                          formatter={(v: unknown) => Number(v).toLocaleString('es-PE')}
                          style={{ fontSize: 11, fontWeight: 700, fill: '#102A43' }}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {chartAnalyses.monthly && (
                  <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                    <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                      <Sparkles className="w-3.5 h-3.5" />
                    </span>
                    <p className="text-[12.5px] leading-relaxed text-[#102A43] font-medium">
                      {chartAnalyses.monthly}
                    </p>
                  </div>
                )}
              </div>
            )}

            <div
              ref={rankingRef}
              className={`${byMonth.length > 0 ? 'xl:col-span-6' : 'xl:col-span-12'} card-premium rounded-2xl p-5`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <Award className="w-5 h-5 text-[#F07832]" />
                  <h2 className="font-display text-base font-bold text-[#102A43]">
                    Ranking de Establecimientos de Salud
                  </h2>
                </div>
                <SectionDownloadActions
                  targetRef={rankingRef}
                  fileName="Morbilidad_Ranking_Establecimientos"
                  onExportExcel={handleExportRankingExcel}
                  onExportCsv={handleExportRankingCsv}
                  expandScroll
                />
              </div>
              <div className="space-y-2.5 max-h-[290px] overflow-y-auto pr-1">
                {ipressRanking.map((item) => {
                  const pctBar = Math.max(4, Math.round((item.total / maxIpressTotal) * 100));
                  const sharePct = summary.total > 0 ? ((item.total / summary.total) * 100).toFixed(1) : '0.0';
                  return (
                    <div key={`${item.microred}_${item.ipress}`} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[12.5px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`inline-flex items-center justify-center min-w-[26px] px-1.5 py-0.5 rounded-full text-[10.5px] font-extrabold shrink-0 ${medalStyle(item.posicion)}`}>
                            {item.posicion <= 3 ? <Medal className="w-3 h-3 mr-0.5" /> : null}
                            #{item.posicion}
                          </span>
                          <span className="font-bold text-[#102A43] truncate">{item.ipress}</span>
                          <span className="text-[11px] text-[#102A43]/55 hidden sm:inline shrink-0">
                            ({item.microred})
                          </span>
                        </div>
                        <span className="font-mono-tabular font-extrabold text-[#102A43] shrink-0 whitespace-nowrap">
                          {item.total.toLocaleString('es-PE')}{' '}
                          <span className="text-[10.5px] font-semibold text-[#102A43]/55">
                            ({sharePct}%)
                          </span>
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-2 rounded-full bg-[#102A43]/8 overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${pctBar}%`,
                              backgroundColor: ALERT_COLORS[(item.posicion - 1) % ALERT_COLORS.length],
                            }}
                          />
                        </div>
                        <span className="text-[10.5px] font-semibold text-[#102A43]/60 truncate max-w-[120px]">
                          {item.principalAlerta}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
              {chartAnalyses.ranking && (
                <div className="mt-4 rounded-xl bg-gradient-to-r from-[#E6F7F5]/75 to-[#F8F7F2] border border-[#0F9D8F]/20 border-l-4 border-l-[#0F9D8F] px-3.5 py-2.5 flex items-start gap-2.5">
                  <span className="w-6 h-6 rounded-lg bg-[#0F9D8F]/15 text-[#0B7A6F] flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                    <Sparkles className="w-3.5 h-3.5" />
                  </span>
                  <p className="text-[12.5px] leading-relaxed text-[#102A43] font-medium">
                    {chartAnalyses.ranking}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Detalle de Morbilidad (Dynamic Cross-Tab Matrix Table) */}
          <div ref={tableRef} className="card-premium rounded-2xl overflow-hidden">
            {/* Header + Title + Downloads */}
            <div className="px-5 py-4 border-b border-[#102A43]/10 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div className="flex items-start sm:items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#102A43] text-[#F07832] flex items-center justify-center shrink-0">
                  <Building2 className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="font-display text-base font-bold text-[#102A43]">
                    Detalle de Morbilidad
                  </h2>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-[12px] font-mono-tabular font-semibold text-[#102A43]/65">
                  Página {safePage} de {totalPages}
                </span>
                <SectionDownloadActions
                  targetRef={tableRef}
                  fileName="Detalle_de_Morbilidad"
                  onExportExcel={handleExportExcel}
                  onExportCsv={handleExportCsv}
                  expandScroll
                />
              </div>
            </div>

            {/* Dedicated Segmentation Bar (Microred + IPRESS) + Semáforo Legend */}
            <div
              data-export-ignore="true"
              className="px-5 py-3 bg-[#F8F7F2] border-b border-[#102A43]/10 flex flex-col xl:flex-row xl:items-center justify-between gap-3 no-print"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-wide text-[#102A43]/70 mr-1">
                  <Filter className="w-3.5 h-3.5 text-[#F07832]" />
                  Segmentar:
                </span>

                <select
                  value={tableMicrored}
                  onChange={(e) => {
                    setTableMicrored(e.target.value);
                    setTableIpress('Todos');
                    setActiveCellDetail(null);
                    setPage(1);
                  }}
                  aria-label="Segmentar Detalle de Morbilidad por Microred"
                  className="px-3 py-1.5 text-[12.5px] bg-white border border-[#102A43]/18 rounded-xl text-[#102A43] font-semibold min-w-[170px]"
                >
                  <option value="Todas">Microred</option>
                  {tableMicroredOptions.map((mr) => (
                    <option key={mr} value={mr}>
                      {mr}
                    </option>
                  ))}
                </select>

                <select
                  value={tableIpress}
                  onChange={(e) => {
                    setTableIpress(e.target.value);
                    setActiveCellDetail(null);
                    setPage(1);
                  }}
                  aria-label="Segmentar Detalle de Morbilidad por Establecimiento de Salud"
                  className="px-3 py-1.5 text-[12.5px] bg-white border border-[#102A43]/18 rounded-xl text-[#102A43] font-semibold min-w-[210px]"
                >
                  <option value="Todos">Establecimiento de Salud</option>
                  {tableIpressOptions.map((ip) => (
                    <option key={ip} value={ip}>
                      {ip}
                    </option>
                  ))}
                </select>

                {(tableMicrored !== 'Todas' || tableIpress !== 'Todos') && (
                  <button
                    type="button"
                    onClick={resetTableSegmentation}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-[#F07832]/40 text-[#F07832] text-[12px] font-bold hover:bg-[#F07832]/10 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    Limpiar
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#E6F7EE] text-[#11653A] border border-[#11653A]/15">
                  <span className="w-2 h-2 rounded-full bg-[#16A34A]" />0 casos
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FEF3D1] text-[#8F5900] border border-[#8F5900]/15">
                  <span className="w-2 h-2 rounded-full bg-[#D97706]" />1 caso
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FBE3E2] text-[#9B1C1C] border border-[#9B1C1C]/15">
                  <span className="w-2 h-2 rounded-full bg-[#DC2626]" />2+ casos
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F5C2BF] text-[#6B0F0F] border border-[#6B0F0F]/15">
                  <span className="w-2 h-2 rounded-full bg-[#991B1B]" />25+ casos
                </span>
              </div>
            </div>

            {/* Interactive Cell Drill-down Bar */}
            {activeCellDetail && (
              <div
                data-export-ignore="true"
                className="px-5 py-2.5 bg-[#102A43] text-white flex flex-wrap items-center justify-between gap-2 text-[12.5px] no-print"
              >
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="font-bold text-[#F07832]">{activeCellDetail.ipress}</span>
                  <span className="text-slate-300 text-[11.5px]">({activeCellDetail.microred})</span>
                  <span>
                    Alerta: <strong>{getMatrixDisplayLabel(activeCellDetail.alerta)}</strong>
                  </span>
                  <span className="font-mono-tabular">
                    Casos: <strong className="text-[#F07832]">{activeCellDetail.casos.toLocaleString('es-PE')}</strong>
                  </span>
                  <span className="font-mono-tabular text-slate-200">
                    {activeCellDetail.rowTotal > 0
                      ? `${((activeCellDetail.casos / activeCellDetail.rowTotal) * 100).toFixed(1)}% del Establecimiento de Salud`
                      : '0%'}
                    {activeCellDetail.colTotal > 0
                      ? ` · ${((activeCellDetail.casos / activeCellDetail.colTotal) * 100).toFixed(1)}% del total de la alerta`
                      : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveCellDetail(null)}
                  className="text-slate-300 hover:text-white cursor-pointer"
                  aria-label="Cerrar detalle"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {matrixRows.length === 0 ? (
              <div className="p-10 text-center text-[13px] text-[#102A43]/65">
                No hay establecimientos que coincidan con la segmentación seleccionada.
              </div>
            ) : (
              <>
                {/* Mobile Cards View */}
                <div className="md:hidden divide-y divide-[#102A43]/10">
                  {paginatedMatrixRows.map((row) => (
                    <div key={`${row.microred}_${row.ipress}_mob`} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-bold text-[13.5px] text-[#102A43] leading-snug">
                            {row.ipress}
                          </p>
                          <p className="text-[11px] text-[#102A43]/60">{row.microred}</p>
                        </div>
                        <span
                          className={`px-2.5 py-1 rounded-lg font-mono-tabular text-[12.5px] shrink-0 ${getMatrixCellClasses(row.total, true)}`}
                        >
                          Total: {row.total.toLocaleString('es-PE')}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                        {matrixColumns.map((col) => {
                          const val = row.counts[col] || 0;
                          return (
                            <button
                              key={`${row.ipress}_${col}_m`}
                              type="button"
                              onClick={() =>
                                setActiveCellDetail({
                                  ipress: row.ipress,
                                  microred: row.microred,
                                  alerta: col,
                                  casos: val,
                                  rowTotal: row.total,
                                  colTotal: matrixTotals.byCol[col] || 0,
                                })
                              }
                              className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer ${getMatrixCellClasses(val)}`}
                            >
                              <span className="truncate pr-1 font-semibold">
                                {getMatrixDisplayLabel(col)}
                              </span>
                              <span className="font-mono-tabular font-extrabold shrink-0">
                                {val.toLocaleString('es-PE')}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}

                  {/* Mobile Grand Total Card */}
                  <div className="p-4 bg-[#102A43] text-white space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-display font-bold text-[13.5px]">Total general</span>
                      <span className="font-mono-tabular font-extrabold text-[15px] text-[#F07832]">
                        {matrixTotals.grandTotal.toLocaleString('es-PE')}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-slate-200">
                      {matrixColumns.map((col) => (
                        <div key={`mtot_${col}`} className="flex justify-between">
                          <span className="truncate pr-1">{getMatrixDisplayLabel(col)}:</span>
                          <span className="font-mono-tabular font-bold text-white">
                            {(matrixTotals.byCol[col] || 0).toLocaleString('es-PE')}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Desktop Dynamic Matrix Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-center border-collapse text-[12px]">
                    <thead>
                      <tr className="bg-[#102A43] text-white">
                        <th className="sticky left-0 z-10 bg-[#102A43] px-3 py-3 text-left font-bold whitespace-nowrap border-r border-white/15 min-w-[210px]">
                          <button
                            type="button"
                            onClick={() => toggleMatrixSort('ipress')}
                            className="inline-flex items-center gap-1.5 uppercase tracking-wide text-[11.5px] font-bold hover:text-[#F07832] transition-colors cursor-pointer"
                          >
                            <span>Establecimiento</span>
                            {matrixSortKey === 'ipress' ? (
                              matrixSortAsc ? (
                                <ArrowUp className="w-3.5 h-3.5 text-[#F07832]" />
                              ) : (
                                <ArrowDown className="w-3.5 h-3.5 text-[#F07832]" />
                              )
                            ) : (
                              <ArrowUpDown className="w-3 h-3 opacity-50" />
                            )}
                          </button>
                        </th>

                        {matrixColumns.map((col) => {
                          const isSorted = matrixSortKey === col;
                          return (
                            <th
                              key={col}
                              className="px-2 py-3 font-bold border-r border-white/10 whitespace-nowrap"
                            >
                              <button
                                type="button"
                                onClick={() => toggleMatrixSort(col)}
                                className={`inline-flex items-center justify-center gap-1 uppercase text-[10.5px] tracking-wide font-bold hover:text-[#F07832] transition-colors cursor-pointer ${
                                  isSorted ? 'text-[#F07832]' : 'text-white'
                                }`}
                                title={`Ordenar por ${getMatrixDisplayLabel(col)}`}
                              >
                                <span>{getMatrixDisplayLabel(col)}</span>
                                {isSorted ? (
                                  matrixSortAsc ? (
                                    <ArrowUp className="w-3 h-3" />
                                  ) : (
                                    <ArrowDown className="w-3 h-3" />
                                  )
                                ) : null}
                              </button>
                            </th>
                          );
                        })}

                        <th className="px-3 py-3 font-bold whitespace-nowrap bg-[#0B1F33]">
                          <button
                            type="button"
                            onClick={() => toggleMatrixSort('total')}
                            className={`inline-flex items-center justify-center gap-1 text-[11px] font-extrabold hover:text-[#F07832] transition-colors cursor-pointer ${
                              matrixSortKey === 'total' ? 'text-[#F07832]' : 'text-white'
                            }`}
                          >
                            <span>Total general</span>
                            {matrixSortKey === 'total' ? (
                              matrixSortAsc ? (
                                <ArrowUp className="w-3.5 h-3.5" />
                              ) : (
                                <ArrowDown className="w-3.5 h-3.5" />
                              )
                            ) : (
                              <ArrowUpDown className="w-3 h-3 opacity-50" />
                            )}
                          </button>
                        </th>
                      </tr>
                    </thead>

                    <tbody>
                      {paginatedMatrixRows.map((row, rIdx) => (
                        <tr
                          key={`${row.microred}_${row.ipress}`}
                          className="border-b border-white/60 transition-opacity hover:brightness-95"
                        >
                          <td
                            className={`sticky left-0 z-10 px-3 py-2 text-left border-r border-[#102A43]/15 ${
                              rIdx % 2 === 1 ? 'bg-[#F8F7F2]' : 'bg-white'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setTableMicrored(row.microred);
                                setTableIpress(row.ipress);
                                setPage(1);
                              }}
                              className="text-left group cursor-pointer block w-full"
                              title={`Segmentar en ${row.ipress} (${row.microred})`}
                            >
                              <span className="font-bold text-[#102A43] group-hover:text-[#F07832] transition-colors text-[12px] block truncate max-w-[220px]">
                                {row.ipress}
                              </span>
                              <span className="text-[10px] text-[#102A43]/50 block truncate max-w-[220px]">
                                {row.microred}
                              </span>
                            </button>
                          </td>

                          {matrixColumns.map((col) => {
                            const val = row.counts[col] || 0;
                            const isActive =
                              activeCellDetail?.ipress === row.ipress &&
                              activeCellDetail?.alerta === col;
                            return (
                              <td
                                key={`${row.ipress}_${col}`}
                                onClick={() =>
                                  setActiveCellDetail({
                                    ipress: row.ipress,
                                    microred: row.microred,
                                    alerta: col,
                                    casos: val,
                                    rowTotal: row.total,
                                    colTotal: matrixTotals.byCol[col] || 0,
                                  })
                                }
                                title={`${row.ipress} · ${getMatrixDisplayLabel(col)}: ${val.toLocaleString('es-PE')} casos`}
                                className={`px-2 py-2 font-mono-tabular border-r border-white/70 cursor-pointer select-none transition-all ${getMatrixCellClasses(
                                  val
                                )} ${isActive ? 'ring-2 ring-inset ring-[#102A43]' : ''}`}
                              >
                                {val.toLocaleString('es-PE')}
                              </td>
                            );
                          })}

                          <td
                            className={`px-3 py-2 font-mono-tabular border-l border-[#102A43]/20 ${getMatrixCellClasses(
                              row.total,
                              true
                            )}`}
                          >
                            {row.total.toLocaleString('es-PE')}
                          </td>
                        </tr>
                      ))}
                    </tbody>

                    <tfoot>
                      <tr className="bg-[#102A43] text-white font-extrabold border-t-2 border-[#F07832]">
                        <td className="sticky left-0 z-10 bg-[#102A43] px-3 py-2.5 text-left text-[12px] border-r border-white/15">
                          Total general
                        </td>
                        {matrixColumns.map((col) => (
                          <td
                            key={`tot_${col}`}
                            className="px-2 py-2.5 font-mono-tabular text-[12px] border-r border-white/10"
                          >
                            {(matrixTotals.byCol[col] || 0).toLocaleString('es-PE')}
                          </td>
                        ))}
                        <td className="px-3 py-2.5 font-mono-tabular text-[13px] bg-[#F07832] text-white">
                          {matrixTotals.grandTotal.toLocaleString('es-PE')}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                {/* Pagination Footer */}
                {totalPages > 1 && (
                  <div
                    data-export-ignore="true"
                    className="px-5 py-3 bg-[#F8F7F2] border-t border-[#102A43]/10 flex flex-wrap items-center justify-between gap-2 text-[12.5px] no-print"
                  >
                    <span className="font-mono-tabular text-[#102A43]/70">
                      Mostrando{' '}
                      <strong className="text-[#102A43]">
                        {((safePage - 1) * effectivePageSize + 1).toLocaleString('es-PE')}
                      </strong>
                      –
                      <strong className="text-[#102A43]">
                        {Math.min(safePage * effectivePageSize, matrixRows.length).toLocaleString('es-PE')}
                      </strong>{' '}
                      de{' '}
                      <strong className="text-[#102A43]">
                        {matrixRows.length.toLocaleString('es-PE')}
                      </strong>{' '}
                      establecimientos
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#102A43]/15 font-semibold text-[#102A43] disabled:opacity-40 cursor-pointer"
                      >
                        <ChevronLeft className="w-4 h-4" /> Anterior
                      </button>
                      <span className="font-mono-tabular font-bold text-[#102A43] px-2">
                        Página {safePage} de {totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#102A43]/15 font-semibold text-[#102A43] disabled:opacity-40 cursor-pointer"
                      >
                        Siguiente <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
};
