import React, { useState } from 'react';
import { FileDown, FileSpreadsheet, ImageDown, Loader2 } from 'lucide-react';
import { downloadElementAsPng } from '../utils/exportHelpers';

interface SectionDownloadActionsProps {
  /** DOM ref of the card/chart/table to export as PNG image */
  targetRef?: React.RefObject<HTMLElement | null>;
  /** Base filename (without extension) for downloaded files */
  fileName: string;
  /** Optional handler to export rows as Excel (.xlsx) */
  onExportExcel?: () => void;
  /** Optional handler to export rows as CSV (.csv) */
  onExportCsv?: () => void;
  /** Expand internal scroll containers when capturing PNG (useful for rankings/tables) */
  expandScroll?: boolean;
  /** Show the PNG image button (default true whenever targetRef is provided) */
  showImage?: boolean;
  /** Background color for exported PNG */
  backgroundColor?: string;
  /** Compact icon+short-label variant for tight headers */
  compact?: boolean;
}

export const SectionDownloadActions: React.FC<SectionDownloadActionsProps> = ({
  targetRef,
  fileName,
  onExportExcel,
  onExportCsv,
  expandScroll = false,
  showImage = true,
  backgroundColor = '#FFFFFF',
  compact = true,
}) => {
  const [capturing, setCapturing] = useState(false);

  const handleImage = async () => {
    if (!targetRef?.current || capturing) return;
    setCapturing(true);
    try {
      await downloadElementAsPng(targetRef.current, fileName, {
        backgroundColor,
        expandScroll,
      });
    } catch (err) {
      console.error('Error al exportar imagen:', err);
    } finally {
      setCapturing(false);
    }
  };

  const btnBase = compact
    ? 'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed'
    : 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11.5px] font-bold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed';

  return (
    <div
      data-export-ignore="true"
      className="flex flex-wrap items-center gap-1.5 shrink-0 no-print"
    >
      {onExportExcel && (
        <button
          type="button"
          onClick={onExportExcel}
          title="Descargar como Excel (.xlsx)"
          className={`${btnBase} bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200`}
        >
          <FileSpreadsheet className="w-3.5 h-3.5" />
          <span>Excel</span>
        </button>
      )}

      {onExportCsv && (
        <button
          type="button"
          onClick={onExportCsv}
          title="Descargar como CSV (.csv)"
          className={`${btnBase} bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200`}
        >
          <FileDown className="w-3.5 h-3.5" />
          <span>CSV</span>
        </button>
      )}

      {showImage && targetRef && (
        <button
          type="button"
          onClick={handleImage}
          disabled={capturing}
          title="Descargar como Imagen (.png)"
          className={`${btnBase} bg-[#F8F7F2] hover:bg-white text-[#102A43] border border-[#102A43]/15`}
        >
          {capturing ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F07832]" />
          ) : (
            <ImageDown className="w-3.5 h-3.5 text-[#F07832]" />
          )}
          <span>{capturing ? 'Generando...' : 'Imagen'}</span>
        </button>
      )}
    </div>
  );
};
