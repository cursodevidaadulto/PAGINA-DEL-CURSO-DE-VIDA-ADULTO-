import React, { useMemo, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import { Download } from 'lucide-react';
import { SirCmiMetric } from '../types';

interface IntegralidadRadarCardProps {
  radiales: SirCmiMetric[];
  componentes: SirCmiMetric[];
  scopeLabel: string;
  loading?: boolean;
}

const cleanLabel = (raw?: string): string =>
  String(raw || '')
    .replace(/^%\s*/, '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const getCoverageTone = (pct: number) => {
  if (pct >= 75) {
    return { text: '#0F766E', bg: '#E6F7F5', badgeBg: '#0F766E', badgeText: '#FFFFFF' };
  }
  if (pct >= 50) {
    return { text: '#B8863B', bg: '#FDF6E7', badgeBg: '#D97736', badgeText: '#FFFFFF' };
  }
  return { text: '#DC2626', bg: '#FEE2E2', badgeBg: '#EF4444', badgeText: '#FFFFFF' };
};

export const IntegralidadRadarCard: React.FC<IntegralidadRadarCardProps> = ({
  radiales,
  componentes,
  scopeLabel,
  loading = false,
}) => {
  const exportRef = useRef<HTMLDivElement>(null);
  const [downloading, setDownloading] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const radarItems = useMemo(() => {
    const source =
      radiales.length > 0
        ? radiales
        : componentes.filter((c) => c.ID_INDICADOR !== 600);
    return source.slice(0, 8).map((item) => ({
      id: String(item.ID_INDICADOR ?? ''),
      label: cleanLabel(item.ETIQUETA || item.NOMBRE_INDICADOR || 'Indicador'),
      fullName: String(item.NOMBRE_INDICADOR || item.ETIQUETA || '')
        .replace(/\r?\n/g, ' ')
        .trim(),
      meta: Number(item.META || 0),
      avance: Number(item.AVANCE || 0),
      cob: Number(item.COBERTURA || 0),
    }));
  }, [radiales, componentes]);

  const tableItems = useMemo(() => {
    const source = componentes.length > 0 ? componentes : radiales;
    return source.map((item) => {
      const labelRaw = String(item.ETIQUETA || item.NOMBRE_INDICADOR || 'Indicador')
        .replace(/\r?\n/g, ' ')
        .trim();
      return {
        id: String(item.ID_INDICADOR ?? labelRaw),
        label: labelRaw.startsWith('%') ? labelRaw : `% ${labelRaw}`,
        meta: Number(item.META || 0),
        avance: Number(item.AVANCE || 0),
        cob: Number(item.COBERTURA || 0),
      };
    });
  }, [componentes, radiales]);

  const handleDownloadPng = async () => {
    if (!exportRef.current || downloading) return;
    setDownloading(true);
    try {
      const dataUrl = await toPng(exportRef.current, {
        cacheBust: true,
        backgroundColor: '#FFFFFF',
        pixelRatio: 2,
      });
      const a = document.createElement('a');
      a.href = dataUrl;
      const slug = scopeLabel
        .toLowerCase()
        .replace(/[^a-z0-9]+/gi, '_')
        .replace(/^_|_$/g, '');
      a.download = `Indicadores_Integralidad_${slug || 'san_ignacio'}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      // silent
    } finally {
      setDownloading(false);
    }
  };

  // Pentagon / polygon geometry in SVG viewBox 600 x 430
  const cx = 300;
  const cy = 222;
  const radius = 142;
  const n = radarItems.length;

  const peak = radarItems.reduce((m, r) => Math.max(m, r.cob), 0);
  // Dynamic ceiling so smaller percentages (e.g., 15%-30%) still form a crisp, readable web
  const maxScale =
    peak <= 0
      ? 100
      : peak <= 25
      ? Math.max(20, Math.ceil((peak * 1.25) / 5) * 5)
      : peak <= 100
      ? Math.min(100, Math.ceil((peak * 1.15) / 10) * 10)
      : Math.ceil(peak / 20) * 20;

  const ringSteps = [0.25, 0.5, 0.75, 1];

  const pointAt = (idx: number, ratio: number) => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / Math.max(1, n);
    return {
      x: cx + Math.cos(angle) * radius * ratio,
      y: cy + Math.sin(angle) * radius * ratio,
      angle,
    };
  };

  const dataPoints = radarItems.map((item, idx) => {
    const ratio = Math.min(1, Math.max(0, item.cob / maxScale));
    const pt = pointAt(idx, ratio);
    return { ...pt, item, idx };
  });

  const polygonPath =
    dataPoints.length > 0
      ? dataPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
      : '';

  const splitAxisLabel = (text: string): string[] => {
    const words = text.split(' ').filter(Boolean);
    if (words.length <= 2) return [text];
    if (words.length === 3) return [`${words[0]} ${words[1]}`, words[2]];
    const mid = Math.ceil(words.length / 2);
    return [words.slice(0, mid).join(' '), words.slice(mid).join(' ')];
  };

  const hoveredItem = hoveredIdx !== null ? dataPoints[hoveredIdx] : null;

  return (
    <div ref={exportRef} className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
      {/* Left: Spider / Radar Chart */}
      <div className="lg:col-span-7 card-premium rounded-2xl p-4 sm:p-5 flex flex-col justify-between relative">
        <div className="flex items-start justify-between gap-2 mb-1">
          <div>
            <h2 className="font-display text-base font-bold text-[#102A43]">
              Indicadores de Integralidad
            </h2>
            <p className="text-[12px] text-[#102A43]/65 font-medium truncate max-w-md">
              {scopeLabel} · Escala máx. {maxScale}%
            </p>
          </div>
          <button
            type="button"
            disabled={downloading || n === 0}
            onClick={() => void handleDownloadPng()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#F8F7F2] border border-[#102A43]/15 text-[11.5px] font-bold text-[#102A43] shadow-2xs disabled:opacity-45 cursor-pointer no-print shrink-0"
            title="Descargar gráfica en PNG"
          >
            <Download className="w-3.5 h-3.5 text-[#0F766E]" />
            <span>{downloading ? '...' : 'PNG'}</span>
          </button>
        </div>

        {n < 3 ? (
          <div className="h-[340px] flex items-center justify-center text-[13px] text-[#102A43]/60">
            {loading ? 'Actualizando indicadores de integralidad...' : 'Sin datos suficientes para graficar la tela de araña.'}
          </div>
        ) : (
          <div className={`relative w-full transition-opacity ${loading ? 'opacity-60' : 'opacity-100'}`}>
            <svg
              viewBox="0 0 600 430"
              className="w-full h-auto max-h-[385px] overflow-visible select-none"
              role="img"
              aria-label={`Tela de araña de indicadores de integralidad para ${scopeLabel}`}
            >
              {/* Concentric polygon grid rings */}
              {ringSteps.map((step) => {
                const pts = radarItems
                  .map((_, i) => {
                    const p = pointAt(i, step);
                    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                  })
                  .join(' ');
                return (
                  <polygon
                    key={step}
                    points={pts}
                    fill={step === 1 ? 'rgba(248, 247, 242, 0.45)' : 'none'}
                    stroke="#CBD5E1"
                    strokeWidth={step === 1 ? 1.1 : 0.85}
                  />
                );
              })}

              {/* Radial spokes */}
              {radarItems.map((_, i) => {
                const outer = pointAt(i, 1);
                return (
                  <line
                    key={`spoke_${i}`}
                    x1={cx}
                    y1={cy}
                    x2={outer.x}
                    y2={outer.y}
                    stroke="#CBD5E1"
                    strokeWidth={0.9}
                  />
                );
              })}

              {/* Data polygon */}
              <polygon
                points={polygonPath}
                fill="rgba(51, 92, 129, 0.34)"
                stroke="#1E4E79"
                strokeWidth={2.3}
                strokeLinejoin="round"
              />

              {/* Leader lines + percentage labels + vertices */}
              {dataPoints.map((pt) => {
                const tone = getCoverageTone(pt.item.cob);
                const cosA = Math.cos(pt.angle);
                const sinA = Math.sin(pt.angle);
                // Place percentage badge cleanly slightly outward from the vertex
                const valOffset = pt.item.cob / maxScale > 0.78 ? 16 : 20;
                const vx = pt.x + cosA * valOffset;
                const vy = pt.y + sinA * valOffset - (sinA < -0.5 ? 2 : 0);

                // Place axis title cleanly outside the outer pentagon ring
                const titleDist = radius + (Math.abs(cosA) > 0.7 ? 42 : 34);
                const tx = cx + cosA * titleDist;
                const ty = cy + sinA * titleDist + (sinA > 0.5 ? 6 : sinA < -0.5 ? -2 : 0);
                const anchor: 'middle' | 'start' | 'end' =
                  cosA > 0.25 ? 'start' : cosA < -0.25 ? 'end' : 'middle';
                const lines = splitAxisLabel(pt.item.label);

                return (
                  <g
                    key={`pt_${pt.idx}`}
                    onMouseEnter={() => setHoveredIdx(pt.idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    className="cursor-pointer"
                  >
                    {/* Faint connector line to value label */}
                    <line
                      x1={pt.x}
                      y1={pt.y}
                      x2={vx}
                      y2={vy}
                      stroke={tone.text}
                      strokeOpacity={0.45}
                      strokeWidth={0.9}
                    />
                    {/* Vertex dot */}
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={hoveredIdx === pt.idx ? 6 : 4.2}
                      fill={tone.text}
                      stroke="#FFFFFF"
                      strokeWidth={1.6}
                    />
                    {/* Percentage label near vertex */}
                    <text
                      x={vx}
                      y={vy}
                      textAnchor={cosA > 0.25 ? 'start' : cosA < -0.25 ? 'end' : 'middle'}
                      dominantBaseline="middle"
                      fill={tone.text}
                      fontSize="12.5"
                      fontWeight="800"
                      style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
                    >
                      {pt.item.cob.toFixed(2)}%
                    </text>
                    {/* Axis title outside ring */}
                    <text
                      x={tx}
                      y={ty}
                      textAnchor={anchor}
                      fill="#102A43"
                      fontSize="11"
                      fontWeight="800"
                    >
                      {lines.map((ln, lIdx) => (
                        <tspan
                          key={lIdx}
                          x={tx}
                          dy={lIdx === 0 ? (lines.length > 1 ? '-0.4em' : '0.35em') : '1.15em'}
                        >
                          {ln}
                        </tspan>
                      ))}
                    </text>
                  </g>
                );
              })}
            </svg>

            {hoveredItem && (
              <div className="absolute left-3 bottom-2 bg-white/95 backdrop-blur-xs border border-[#102A43]/15 rounded-xl px-3 py-2 shadow-lg text-[11.5px] pointer-events-none max-w-[260px]">
                <p className="font-bold text-[#102A43] leading-snug">{hoveredItem.item.label}</p>
                <p className="font-mono-tabular text-[#102A43]/80 mt-0.5">
                  Avance: <strong>{hoveredItem.item.avance.toLocaleString('es-PE')}</strong> / Meta:{' '}
                  <strong>{hoveredItem.item.meta.toLocaleString('es-PE')}</strong>
                </p>
                <p className="font-mono-tabular font-extrabold" style={{ color: getCoverageTone(hoveredItem.item.cob).text }}>
                  Cobertura: {hoveredItem.item.cob.toFixed(2)}%
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right: Integralidad Summary Table matching reference screenshot */}
      <div className="lg:col-span-5 card-premium rounded-2xl p-4 sm:p-5 flex flex-col justify-between overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[320px]">
          <thead>
            <tr className="border-b border-[#102A43]/12 text-[11px] font-bold uppercase tracking-wide text-[#102A43]/65">
              <th className="pb-2.5 pr-2">Indicador</th>
              <th className="pb-2.5 px-2 text-center bg-[#FDF6E7]/80 rounded-t-lg">Meta</th>
              <th className="pb-2.5 px-2 text-right">Avance</th>
              <th className="pb-2.5 pl-2 text-center">Cobertura</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#102A43]/8 text-[12px]">
            {tableItems.length === 0 ? (
              <tr>
                <td colSpan={4} className="py-8 text-center text-[#102A43]/55">
                  {loading ? 'Cargando datos...' : 'Sin indicadores disponibles'}
                </td>
              </tr>
            ) : (
              tableItems.map((row, idx) => {
                const tone = getCoverageTone(row.cob);
                const isMain = row.id === '600' || idx === 0;
                return (
                  <tr
                    key={`${row.id}_${idx}`}
                    className={`hover:bg-[#F8F7F2]/80 transition-colors ${isMain ? 'bg-[#F8F7F2]/40' : ''}`}
                  >
                    <td className="py-3 pr-2 font-bold text-[#102A43]">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 ring-4 ${
                            isMain
                              ? 'bg-[#102A43] ring-[#102A43]/15'
                              : 'bg-[#335C81] ring-[#335C81]/15'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="leading-snug">{row.label}</span>
                      </div>
                    </td>
                    <td className="py-3 px-2 text-center">
                      <span className="inline-block font-mono-tabular font-bold text-[11.5px] px-2.5 py-0.5 rounded-full bg-[#FEF3C7] text-[#92400E] border border-[#F59E0B]/30">
                        {row.meta.toLocaleString('es-PE')}
                      </span>
                    </td>
                    <td className="py-3 px-2 text-right font-mono-tabular font-semibold text-[#102A43]">
                      {row.avance.toLocaleString('es-PE')}
                    </td>
                    <td className="py-3 pl-2 text-center">
                      <span
                        className="inline-block font-mono-tabular font-extrabold text-[11.5px] px-2.5 py-0.5 rounded-full min-w-[66px]"
                        style={{ backgroundColor: tone.badgeBg, color: tone.badgeText }}
                      >
                        {row.cob.toFixed(2)}%
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
