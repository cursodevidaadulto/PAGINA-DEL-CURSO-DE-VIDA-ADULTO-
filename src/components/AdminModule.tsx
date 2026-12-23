import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudOff,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FolderSync,
  History,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  computeArrayBufferHash,
  parseArrayBufferForModule,
} from '../services/driveDirectParser';
import {
  analyzeExcelFile,
  AnalyzedExcelResult,
} from '../services/excelAnalyzers';
import {
  fetchUploadHistory,
  publishAnalyzedDataset,
  saveDriveSyncState,
  timestampToIso,
  verifyModuleManifestExists,
} from '../services/firestoreService';
import {
  ClientDriveSyncProgress,
  downloadDriveSpreadsheetAsFile,
  SyncableDataModuleKey,
  syncDriveModulesToFirestore,
} from '../services/googleDriveService';
import {
  AdminSessionState,
  BRAND_LOGOS,
  DataModuleKey,
  DRIVE_ROOT_FOLDER_URL,
  DriveDocumentItem,
  DriveSyncState,
  PublishProgressState,
  UploadHistoryItem,
  UserProfile,
} from '../types';

interface AdminModuleProps {
  user: UserProfile | null;
  adminSession: AdminSessionState;
  onGoogleSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onOpenAuth: () => void;
  onDataPublished: () => Promise<void>;
  onPublishProgressChange?: (isPublishing: boolean) => void;
  driveFiles: DriveDocumentItem[];
  driveSyncStates: Record<string, DriveSyncState>;
  driveConnected: boolean;
  driveAccessToken: string | null;
  syncingDrive: boolean;
  syncError: string | null;
  onConnectAndSyncDrive: () => Promise<DriveDocumentItem[] | void>;
  onDisconnectDrive: () => void;
  onPreviewFile: (file: DriveDocumentItem) => void;
}

const MODULE_OPTIONS: { id: DataModuleKey; label: string }[] = [
  { id: 'indicadores', label: 'Monitoreo de indicadores' },
  { id: 'pacientes', label: 'Seguimiento' },
  { id: 'calidad', label: 'Control de calidad' },
  { id: 'morbilidades', label: 'Morbilidad' },
];

const MODULE_LABELS: Record<string, string> = {
  indicadores: 'Monitoreo de indicadores',
  pacientes: 'Seguimiento',
  calidad: 'Control de calidad',
  morbilidades: 'Morbilidad',
  general: 'General',
};

function isSpreadsheetFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return name.endsWith('.xlsx') || name.endsWith('.xls') || name.endsWith('.csv');
}

function formatDateTimeParts(raw?: unknown): { fecha: string; hora: string } {
  const iso = timestampToIso(raw);
  if (!iso) return { fecha: '—', hora: '—' };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { fecha: '—', hora: '—' };
  return {
    fecha: d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' }),
    hora: d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: true }),
  };
}

export const AdminModule: React.FC<AdminModuleProps> = ({
  user,
  onGoogleSignIn,
  onSignOut,
  onDataPublished,
  onPublishProgressChange,
  driveFiles,
  driveSyncStates,
  driveConnected,
  driveAccessToken,
  syncingDrive,
  syncError,
  onConnectAndSyncDrive,
  onDisconnectDrive,
  onPreviewFile,
}) => {
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [targetModule, setTargetModule] = useState<DataModuleKey>('indicadores');
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedDriveSource, setSelectedDriveSource] = useState<DriveDocumentItem | null>(null);
  const [loadingDriveFileId, setLoadingDriveFileId] = useState<string | null>(null);
  const [driveSearch, setDriveSearch] = useState('');

  const [validatedExcel, setValidatedExcel] = useState<
    (AnalyzedExcelResult & { period?: string }) | null
  >(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [lastPublishedSummary, setLastPublishedSummary] = useState<{
    fileName: string;
    rowCount: number;
    errorCount: number;
    module: DataModuleKey;
    period: string;
  } | null>(null);

  const [progress, setProgress] = useState<PublishProgressState>({
    stage: 'idle',
    percent: 0,
    processed: 0,
    pending: 0,
    errors: 0,
    total: 0,
    label: 'Seleccione un archivo Excel o CSV para comenzar.',
  });
  const [canRetry, setCanRetry] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(
    null
  );

  const [historyRows, setHistoryRows] = useState<UploadHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [selectedErrorDetail, setSelectedErrorDetail] = useState<UploadHistoryItem | null>(null);
  const [directSync, setDirectSync] = useState<ClientDriveSyncProgress | null>(null);
  const [startingDirectSync, setStartingDirectSync] = useState(false);
  const [verifiedManifests, setVerifiedManifests] = useState<
    Partial<
      Record<
        SyncableDataModuleKey,
        { exists: boolean; rowCount: number; updatedAt: string; fileName: string }
      >
    >
  >({});

  const isAdmin = user?.role === 'admin';
  const isBusy =
    progress.stage === 'preparando' ||
    progress.stage === 'validando' ||
    progress.stage === 'procesando' ||
    progress.stage === 'publicando';

  const loadModuleManifestStatus = useCallback(async () => {
    const keys: SyncableDataModuleKey[] = ['pacientes', 'calidad', 'morbilidades', 'indicadores'];
    const entries = await Promise.all(
      keys.map(async (k) => [k, await verifyModuleManifestExists(k)] as const)
    );
    const next: Partial<
      Record<
        SyncableDataModuleKey,
        { exists: boolean; rowCount: number; updatedAt: string; fileName: string }
      >
    > = {};
    for (const [k, info] of entries) {
      next[k] = info;
    }
    setVerifiedManifests(next);
  }, []);

  const loadAdminHistory = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingHistory(true);
    try {
      const hist = await fetchUploadHistory();
      setHistoryRows(hist);
    } catch {
      setHistoryRows([]);
    } finally {
      setLoadingHistory(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadAdminHistory();
    if (isAdmin) {
      void loadModuleManifestStatus();
    }
  }, [loadAdminHistory, loadModuleManifestStatus, isAdmin]);

  const handleGoogleLoginClick = async () => {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await onGoogleSignIn();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'No se pudo iniciar sesión con Google.'
      );
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleStartDirectDriveSync = async (
    modules: SyncableDataModuleKey[],
    force = false
  ) => {
    if (!user || !isAdmin) return;
    if (!driveAccessToken) {
      setNotice({
        type: 'warning',
        text: 'Primero haga clic en "Conectar con Google Drive" para autorizar la lectura de la carpeta.',
      });
      return;
    }

    setStartingDirectSync(true);
    setNotice(null);
    onPublishProgressChange?.(true);
    try {
      const finalState = await syncDriveModulesToFirestore({
        accessToken: driveAccessToken,
        user,
        modules,
        force,
        existingFiles: driveFiles.length > 0 ? driveFiles : undefined,
        onProgress: (p) => setDirectSync(p),
      });

      const modResults = modules.map((m) => finalState.modules[m]);
      const errors = modResults.filter((m) => m.status === 'error');
      const errorDetails = errors
        .map((m) => `${MODULE_LABELS[m.module] || m.module}: ${m.message}`)
        .join(' · ');

      if (errors.length === 0) {
        setNotice({
          type: 'success',
          text: finalState.currentStep || 'Módulos actualizados en Firestore desde Google Drive.',
        });
      } else {
        setNotice({
          type: errors.length === modules.length ? 'error' : 'warning',
          text: errorDetails || finalState.currentStep,
        });
      }

      await onDataPublished().catch(() => {});
      void loadAdminHistory();
      void loadModuleManifestStatus();
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'No se pudo sincronizar Google Drive con Firestore.',
      });
    } finally {
      setStartingDirectSync(false);
      onPublishProgressChange?.(false);
    }
  };

  const handleConnectDrive = async () => {
    setNotice(null);
    try {
      const files = (await onConnectAndSyncDrive()) || driveFiles;
      const count = Array.isArray(files) ? files.length : driveFiles.length;
      setNotice({
        type: 'success',
        text: `Google Drive conectado (${count} archivos encontrados en la carpeta institucional).`,
      });
      await onDataPublished().catch(() => {});
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo conectar con Google Drive.',
      });
    }
  };

  const handleDisconnectDrive = () => {
    onDisconnectDrive();
    setNotice({ type: 'warning', text: 'Conexión de Google Drive desconectada.' });
  };

  const runValidationForFile = useCallback(
    async (file: File, moduleToValidate: DataModuleKey) => {
      setValidationError(null);
      setValidatedExcel(null);
      setLastPublishedSummary(null);
      setCanRetry(false);
      setNotice(null);

      if (!isSpreadsheetFile(file)) {
        const msg =
          'En modo estático solo se publican hojas Excel (.xlsx, .xls) o CSV directamente en Firestore. Para PDF o imágenes, súbalos a la carpeta compartida de Google Drive.';
        setValidationError(msg);
        setProgress({
          stage: 'error',
          percent: 0,
          processed: 0,
          pending: 0,
          errors: 1,
          total: 0,
          label: 'Formato no admitido',
          details: msg,
        });
        return;
      }

      if (file.size > 40 * 1024 * 1024) {
        const msg = 'El archivo supera el límite permitido de 40 MB.';
        setValidationError(msg);
        setProgress({
          stage: 'error',
          percent: 0,
          processed: 0,
          pending: 0,
          errors: 1,
          total: 0,
          label: 'Archivo demasiado grande',
          details: msg,
        });
        return;
      }

      setProgress({
        stage: 'preparando',
        percent: 12,
        processed: 0,
        pending: 0,
        errors: 0,
        total: 0,
        label: 'Leyendo y analizando hoja de cálculo...',
      });

      try {
        let analyzed: AnalyzedExcelResult & { period?: string };
        if (
          moduleToValidate === 'pacientes' ||
          moduleToValidate === 'calidad' ||
          moduleToValidate === 'morbilidades'
        ) {
          const buffer = await file.arrayBuffer();
          const hash = await computeArrayBufferHash(buffer, file.name);
          setProgress({
            stage: 'procesando',
            percent: 45,
            processed: 0,
            pending: 0,
            errors: 0,
            total: 0,
            label: `Estructurando datos de ${MODULE_LABELS[moduleToValidate]}...`,
          });
          analyzed = parseArrayBufferForModule(moduleToValidate, buffer, file.name, hash);
          if (analyzed.period) {
            setPeriod(analyzed.period);
          }
        } else {
          analyzed = await analyzeExcelFile(file, moduleToValidate, (p) => {
            setProgress({
              stage: p.stage,
              percent: p.percent,
              processed: p.processed,
              pending: p.pending,
              errors: p.errors,
              total: p.total,
              label: p.label,
            });
          });
        }

        setValidatedExcel(analyzed);
        const hasObs = analyzed.errorCount > 0 || analyzed.duplicateCount > 0;
        setProgress({
          stage: 'listo',
          percent: 100,
          processed: analyzed.rowCount,
          pending: 0,
          errors: analyzed.errorCount,
          total: analyzed.rawRowCount,
          label: hasObs
            ? `Listo para publicar en Firestore (${analyzed.errorCount} obs., ${analyzed.duplicateCount} dup. omitidos).`
            : `Validación exitosa: ${analyzed.rowCount.toLocaleString('es-PE')} registros listos para Firestore.`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'No se pudo validar el archivo.';
        setValidationError(msg);
        setProgress({
          stage: 'error',
          percent: 0,
          processed: 0,
          pending: 0,
          errors: 1,
          total: 0,
          label: 'Error de validación',
          details: msg,
        });
      }
    },
    []
  );

  const handleChooseLocalFile = (file: File | undefined) => {
    if (!file) return;
    setSelectedDriveSource(null);
    setSelectedFile(file);
    void runValidationForFile(file, targetModule);
  };

  const handleChooseDriveFile = async (driveItem: DriveDocumentItem) => {
    if (!driveAccessToken) {
      setNotice({ type: 'error', text: 'Conecte Google Drive antes de seleccionar archivos.' });
      return;
    }
    if (
      driveItem.category !== 'Hoja de cálculo' &&
      !driveItem.mimeType.includes('spreadsheet') &&
      !/\.(xlsx|xls|csv)$/i.test(driveItem.name)
    ) {
      setNotice({
        type: 'warning',
        text: 'Solo las hojas Excel/CSV se publican como datos en Firestore. Los PDF o imágenes ya quedan visibles en el catálogo de Drive.',
      });
      return;
    }

    const inferredModule: DataModuleKey =
      driveItem.targetModule === 'pacientes' ||
      driveItem.targetModule === 'calidad' ||
      driveItem.targetModule === 'morbilidades' ||
      driveItem.targetModule === 'indicadores'
        ? driveItem.targetModule
        : targetModule;

    setTargetModule(inferredModule);
    setSelectedDriveSource(driveItem);
    setLoadingDriveFileId(driveItem.fileId);
    setNotice(null);

    try {
      const fileObj = await downloadDriveSpreadsheetAsFile(driveItem, driveAccessToken);
      setSelectedFile(fileObj);
      await runValidationForFile(fileObj, inferredModule);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo descargar el archivo desde Drive.',
      });
    } finally {
      setLoadingDriveFileId(null);
    }
  };

  const handleChangeModule = (nextModule: DataModuleKey) => {
    setTargetModule(nextModule);
    if (selectedFile) {
      void runValidationForFile(selectedFile, nextModule);
    }
  };

  const handlePublish = async () => {
    if (!selectedFile || !user || !isAdmin) return;
    setNotice(null);
    setCanRetry(false);
    onPublishProgressChange?.(true);

    try {
      let analyzed = validatedExcel;
      if (!analyzed || analyzed.module !== targetModule) {
        await runValidationForFile(selectedFile, targetModule);
        analyzed = validatedExcel;
      }
      if (!analyzed) {
        throw new Error('Primero valide un archivo Excel/CSV antes de publicar.');
      }

      setProgress({
        stage: 'publicando',
        percent: 10,
        processed: 0,
        pending: analyzed.rowCount,
        errors: analyzed.errorCount,
        total: analyzed.rowCount,
        label: `Guardando ${analyzed.rowCount.toLocaleString('es-PE')} registros en Firebase Firestore...`,
      });

      await publishAnalyzedDataset(analyzed, user, {
        period,
        onProgress: (bp) => {
          setProgress({
            stage: 'publicando',
            percent: bp.percent,
            processed: bp.processed,
            pending: bp.pending,
            errors: analyzed!.errorCount,
            total: analyzed!.rowCount,
            label: bp.label,
          });
        },
      });

      if (selectedDriveSource) {
        await saveDriveSyncState({
          module: analyzed.module,
          driveFileId: selectedDriveSource.fileId,
          fileName: selectedDriveSource.name,
          mimeType: selectedDriveSource.mimeType,
          modifiedTime: selectedDriveSource.modifiedTime,
          lastCheckedAt: new Date().toISOString(),
          validationStatus: 'ok',
          rowCount: analyzed.rowCount,
          updatedBy: user.displayName || user.email || 'Administrador RIS',
        }).catch(() => {});
      }

      const hasObs = analyzed.errorCount > 0;
      setLastPublishedSummary({
        fileName: analyzed.fileName,
        rowCount: analyzed.rowCount,
        errorCount: analyzed.errorCount,
        module: targetModule,
        period,
      });
      setValidatedExcel(null);
      setProgress({
        stage: hasObs ? 'observaciones' : 'completado',
        percent: 100,
        processed: analyzed.rowCount,
        pending: 0,
        errors: analyzed.errorCount,
        total: analyzed.rowCount,
        label: hasObs
          ? `Publicado en Firestore con ${analyzed.errorCount} observaciones.`
          : 'Publicado correctamente en Firebase Firestore.',
      });

      setNotice({
        type: hasObs ? 'warning' : 'success',
        text: `Publicado en ${MODULE_LABELS[targetModule]}: ${analyzed.rowCount.toLocaleString('es-PE')} registros guardados en Firestore y visibles para todo el personal.`,
      });

      await onDataPublished().catch(() => {});
      void loadAdminHistory();
      void loadModuleManifestStatus();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Ocurrió un error al publicar en Firestore.';
      setCanRetry(true);
      setProgress((prev) => ({
        ...prev,
        stage: 'error',
        errors: Math.max(1, prev.errors),
        label: 'Error de publicación',
        details: msg,
      }));
      setNotice({ type: 'error', text: msg });
    } finally {
      onPublishProgressChange?.(false);
    }
  };

  const handleResetSelection = () => {
    setSelectedFile(null);
    setSelectedDriveSource(null);
    setValidatedExcel(null);
    setLastPublishedSummary(null);
    setValidationError(null);
    setCanRetry(false);
    setNotice(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setProgress({
      stage: 'idle',
      percent: 0,
      processed: 0,
      pending: 0,
      errors: 0,
      total: 0,
      label: 'Seleccione un archivo Excel o CSV para comenzar.',
    });
  };

  const filteredDriveFiles = useMemo(() => {
    const q = driveSearch.trim().toLowerCase();
    return driveFiles.filter(
      (f) =>
        f.category !== 'Carpeta' &&
        (!q || f.name.toLowerCase().includes(q) || f.targetModule.toLowerCase().includes(q))
    );
  }, [driveFiles, driveSearch]);

  // --- GOOGLE AUTH ADMIN GATE ---
  if (!isAdmin) {
    return (
      <div className="max-w-lg mx-auto mt-4 sm:mt-8">
        <div className="card-premium rounded-2xl overflow-hidden border border-[#102A43]/15 shadow-lg">
          <div className="px-6 py-5 bg-gradient-to-r from-[#102A43] to-[#183B5E] text-white flex items-center gap-4">
            <img
              src={BRAND_LOGOS.cursoVidaAdulto}
              alt="Curso de Vida Adulto"
              className="h-14 w-auto object-contain shrink-0 drop-shadow-[0_6px_12px_rgba(0,0,0,0.45)]"
            />
            <div>
              <p className="text-[11px] font-bold tracking-[0.08em] text-[#0F9D8F] uppercase">
                ACCESO PRIVADO · RIS SAN IGNACIO
              </p>
              <h1 className="font-display text-lg font-bold leading-snug">
                Módulo de Administración
              </h1>
            </div>
          </div>

          <div className="p-6 space-y-4 bg-white">
            <div className="p-3.5 rounded-xl bg-[#F8F7F2] border border-[#102A43]/12 text-[13px] text-[#102A43]/85 flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-[#0F766E] shrink-0 mt-0.5" />
              <p>
                Inicie sesión con la cuenta Google institucional autorizada para publicar datos
                directamente en Firebase Firestore y sincronizar Google Drive.
              </p>
            </div>

            {user && user.role !== 'admin' && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[12.5px] text-amber-900 flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-[#D97736] shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Cuenta sin permisos administrativos</p>
                  <p className="text-[12px] mt-0.5">
                    {user.email} no está registrada como administradora. Cierre sesión e ingrese con
                    una cuenta autorizada.
                  </p>
                </div>
              </div>
            )}

            {authError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-[13px] font-medium text-red-800">
                {authError}
              </div>
            )}

            <button
              type="button"
              disabled={authSubmitting}
              onClick={() => void handleGoogleLoginClick()}
              className="w-full inline-flex items-center justify-center gap-2 bg-[#102A43] hover:bg-[#183B5E] text-white font-semibold text-[14px] py-3 rounded-xl transition-colors cursor-pointer disabled:opacity-60"
            >
              {authSubmitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <LogIn className="w-4 h-4 text-[#0F9D8F]" />
              )}
              <span>
                {authSubmitting ? 'Conectando con Google...' : 'Iniciar sesión con Google'}
              </span>
            </button>

            {user && (
              <button
                type="button"
                onClick={() => void onSignOut()}
                className="w-full inline-flex items-center justify-center gap-2 bg-[#F8F7F2] hover:bg-slate-100 border border-[#102A43]/15 text-[#102A43] font-semibold text-[13px] py-2.5 rounded-xl cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Cerrar sesión ({user.email})</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const currentStep = !selectedFile
    ? 1
    : progress.stage === 'completado' || progress.stage === 'observaciones'
    ? 3
    : validatedExcel
    ? 2
    : 1;
  const repoLastSync = driveSyncStates.repositorio?.lastCheckedAt || null;
  const readyToPublish = Boolean(selectedFile && !validationError && validatedExcel && !isBusy);

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="card-premium rounded-2xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <img
            src={BRAND_LOGOS.cursoVidaAdulto}
            alt="Curso de Vida Adulto"
            className="h-12 sm:h-14 w-auto object-contain shrink-0 drop-shadow-[0_4px_8px_rgba(16,42,67,0.2)]"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-[#102A43] text-white text-[11px] font-bold">
                <ShieldCheck className="w-3.5 h-3.5 text-[#0F9D8F]" />
                <span>{user?.email}</span>
              </span>
              <span className="text-[12px] font-medium text-[#102A43]/65">
                Firebase Firestore · Sitio Estático
              </span>
            </div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-[#102A43] mt-1">
              ACTUALIZACIÓN DE INFORMACIÓN
            </h1>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void onSignOut()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#102A43] hover:bg-[#183B5E] text-white text-[12.5px] font-semibold cursor-pointer shrink-0"
        >
          <LogOut className="w-3.5 h-3.5 text-[#0F9D8F]" />
          <span>Cerrar sesión</span>
        </button>
      </div>

      {/* Global Feedback Alert */}
      {notice && (
        <div
          className={`p-4 rounded-2xl border text-[13.5px] font-medium flex items-center justify-between gap-3 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : notice.type === 'warning'
              ? 'bg-amber-50 border-amber-200 text-[#102A43]'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#0F766E] shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-[#D97736] shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[#102A43]/50 hover:text-[#102A43] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 1. CONEXIÓN GOOGLE DRIVE + SINCRONIZACIÓN DIRECTA A FIRESTORE */}
      <section className="rounded-2xl bg-gradient-to-br from-[#102A43] via-[#153554] to-[#0B1F33] text-white p-5 sm:p-6 shadow-md space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold tracking-[0.08em] text-[#0F9D8F] uppercase">
                CONEXIÓN CON GOOGLE DRIVE
              </span>
              <span
                className={`px-2.5 py-0.5 rounded-lg text-[11px] font-bold ${
                  driveConnected
                    ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35'
                    : 'bg-white/10 text-slate-200 border border-white/20'
                }`}
              >
                {driveConnected ? 'CONECTADO' : 'DESCONECTADO'}
              </span>
              {repoLastSync && (
                <span className="text-[11.5px] text-slate-300 font-mono-tabular">
                  · Última sync: {new Date(repoLastSync).toLocaleString('es-PE')}
                </span>
              )}
            </div>
            <p className="text-[13px] text-slate-200/85">
              Carpeta institucional:{' '}
              <a
                href={DRIVE_ROOT_FOLDER_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-white hover:text-[#0F9D8F] inline-flex items-center gap-1"
              >
                <span>Abrir en Drive</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={syncingDrive}
              onClick={() => void handleConnectDrive()}
              className="inline-flex items-center gap-1.5 bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-60 text-white font-bold text-[12.5px] px-4 py-2.5 rounded-xl cursor-pointer"
            >
              {syncingDrive ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FolderSync className="w-4 h-4" />
              )}
              <span>
                {syncingDrive
                  ? 'Sincronizando...'
                  : driveConnected
                  ? 'Actualizar lista de Drive'
                  : 'Conectar con Google Drive'}
              </span>
            </button>

            {driveConnected && (
              <button
                type="button"
                onClick={handleDisconnectDrive}
                className="inline-flex items-center gap-1.5 bg-white/10 hover:bg-white/15 border border-white/20 text-white font-semibold text-[12.5px] px-3.5 py-2.5 rounded-xl cursor-pointer"
              >
                <CloudOff className="w-4 h-4" />
                <span>Desconectar</span>
              </button>
            )}
          </div>
        </div>

        {syncError && (
          <div className="p-3 rounded-xl bg-[#D97736]/20 border border-[#D97736]/40 text-[12.5px] text-white">
            {syncError}
          </div>
        )}

        {/* DIRECT ONE-CLICK SYNC TO FIRESTORE */}
        <div className="bg-white/10 border border-white/15 rounded-xl p-4 space-y-3.5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <p className="text-[13px] font-bold text-white">
                Sincronización automática de Google Drive → Firebase Firestore
              </p>
              <p className="text-[12px] text-slate-300 mt-0.5">
                Al iniciar sesión como administrador se verifican los archivos actualizados en Drive;
                también puede ejecutar la sincronización manual cuando desee.
              </p>
            </div>
            <button
              type="button"
              disabled={startingDirectSync || Boolean(directSync?.running) || !driveConnected}
              onClick={() =>
                void handleStartDirectDriveSync(
                  ['morbilidades', 'calidad', 'pacientes', 'indicadores'],
                  false
                )
              }
              className="inline-flex items-center justify-center gap-2 bg-[#0F9D8F] hover:bg-[#0D8A7E] disabled:opacity-50 text-white font-bold text-[13px] px-4 py-2.5 rounded-xl shadow-sm cursor-pointer whitespace-nowrap shrink-0"
            >
              {startingDirectSync || directSync?.running ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4" />
              )}
              <span>
                {startingDirectSync || directSync?.running
                  ? `Actualizando (${directSync?.percent ?? 0}%)...`
                  : 'Sincronizar Drive → Firestore'}
              </span>
            </button>
          </div>

          {directSync && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[12px] text-slate-200">
                <span className="truncate">{directSync.currentStep}</span>
                <span className="font-mono-tabular font-bold shrink-0">{directSync.percent}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-white/15 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    directSync.running ? 'bg-[#D97736]' : 'bg-[#0F9D8F]'
                  }`}
                  style={{ width: `${directSync.percent}%` }}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {(
              [
                { key: 'pacientes', label: 'Seguimiento Nominal' },
                { key: 'calidad', label: 'Control de Calidad' },
                { key: 'morbilidades', label: 'Morbilidades / Alertas' },
                { key: 'indicadores', label: 'Monitoreo de Indicadores' },
              ] as const
            ).map((item) => {
              const live = directSync?.modules?.[item.key];
              const saved = driveSyncStates[item.key];
              const verifiedInfo = verifiedManifests[item.key];
              const isModBusy =
                live?.status === 'downloading' || live?.status === 'processing';
              const isVerifiedOk = live
                ? live.verified && live.percent === 100
                : Boolean(verifiedInfo?.exists && verifiedInfo.rowCount > 0);
              const isError = live
                ? live.status === 'error'
                : saved?.validationStatus === 'error' && !isVerifiedOk;
              const pct = live
                ? live.percent
                : isVerifiedOk
                ? 100
                : isError
                ? 0
                : saved?.validationStatus === 'ok' && Number(saved.rowCount || 0) > 0
                ? 100
                : 0;
              const rowCount =
                live?.rowCount ||
                verifiedInfo?.rowCount ||
                Number(saved?.rowCount || 0);
              const displayFileName =
                live?.fileName || verifiedInfo?.fileName || saved?.fileName || '';
              const lastDateRaw =
                live?.updatedAt || verifiedInfo?.updatedAt || saved?.lastCheckedAt || '';
              const dt = lastDateRaw ? formatDateTimeParts(lastDateRaw) : null;
              const badge = live
                ? live.stageLabel
                : isVerifiedOk
                ? 'Verificado 100%'
                : isError
                ? 'Error'
                : 'Pendiente';

              const barColor = isError
                ? 'bg-red-500'
                : pct === 100 && (isVerifiedOk || !live)
                ? 'bg-[#0F9D8F]'
                : isModBusy
                ? 'bg-[#D97736]'
                : 'bg-white/30';

              return (
                <div
                  key={item.key}
                  className={`bg-[#0B1F33]/70 border rounded-xl p-3.5 flex flex-col justify-between gap-2.5 transition-colors ${
                    isVerifiedOk
                      ? 'border-emerald-400/35'
                      : isError
                      ? 'border-red-400/40'
                      : isModBusy
                      ? 'border-[#D97736]/60'
                      : 'border-white/12'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[12.5px] font-bold text-white leading-snug">
                        {item.label}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap shrink-0 flex items-center gap-1 ${
                          isVerifiedOk
                            ? 'bg-emerald-500/25 text-emerald-200'
                            : isError
                            ? 'bg-red-500/25 text-red-200'
                            : isModBusy
                            ? 'bg-[#D97736]/35 text-orange-100'
                            : 'bg-white/10 text-slate-300'
                        }`}
                      >
                        {isVerifiedOk && <CheckCircle2 className="w-3 h-3" />}
                        {isModBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                        <span>{badge}</span>
                      </span>
                    </div>

                    {/* Individual 0-100% progress meter */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-300/90 font-medium">
                          {isModBusy
                            ? live?.stageLabel || 'Actualizando'
                            : pct === 100
                            ? 'Información actualizada'
                            : isError
                            ? 'Requiere sincronización'
                            : 'Sin actualizar'}
                        </span>
                        <span
                          className={`font-mono-tabular font-extrabold text-[13px] ${
                            pct === 100 && !isError
                              ? 'text-emerald-300'
                              : isError
                              ? 'text-red-300'
                              : isModBusy
                              ? 'text-orange-200'
                              : 'text-slate-300'
                          }`}
                        >
                          {pct}%
                        </span>
                      </div>
                      <div
                        className="w-full h-2.5 rounded-full bg-white/15 overflow-hidden"
                        role="progressbar"
                        aria-valuenow={pct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`Avance de ${item.label}`}
                      >
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                          style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
                        />
                      </div>
                    </div>

                    <p className="text-[11px] text-slate-300 line-clamp-2 leading-snug">
                      {live?.message ||
                        (isVerifiedOk
                          ? `${rowCount.toLocaleString('es-PE')} registros verificados${
                              displayFileName ? ` · ${displayFileName}` : ''
                            }`
                          : saved?.errorMessage ||
                            'Haga clic en sincronizar para cargar y verificar al 100%.')}
                    </p>
                    {dt && dt.fecha !== '—' && (
                      <p className="text-[10.5px] text-slate-400 font-mono-tabular">
                        Actualizado: {dt.fecha} {dt.hora}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={startingDirectSync || Boolean(directSync?.running) || !driveConnected}
                    onClick={() => void handleStartDirectDriveSync([item.key], true)}
                    className="w-full py-1.5 px-2.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-45 text-[11px] font-semibold text-white cursor-pointer"
                  >
                    {isModBusy
                      ? `Actualizando (${pct}%)...`
                      : item.key === 'indicadores'
                      ? 'Actualizar / verificar'
                      : 'Forzar sincronización'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {driveFiles.length > 0 && (
          <div className="bg-white/8 border border-white/12 rounded-xl p-3.5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <p className="text-[12.5px] font-bold text-slate-100">
                Archivos disponibles en Drive ({filteredDriveFiles.length})
              </p>
              <input
                type="text"
                value={driveSearch}
                onChange={(e) => setDriveSearch(e.target.value)}
                placeholder="Filtrar archivo de Drive..."
                className="px-3 py-1.5 rounded-lg bg-[#0B1F33]/70 border border-white/20 text-[12.5px] text-white placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-[#0F9D8F]"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[210px] overflow-y-auto pr-1">
              {filteredDriveFiles.map((f) => {
                const isLoadingThis = loadingDriveFileId === f.fileId;
                const isSelectedThis = selectedDriveSource?.fileId === f.fileId;
                return (
                  <div
                    key={f.fileId}
                    className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 transition-colors ${
                      isSelectedThis
                        ? 'bg-[#0F9D8F]/20 border-[#0F9D8F]'
                        : 'bg-[#0B1F33]/50 border-white/12 hover:border-white/30'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-[12.5px] font-semibold text-white truncate" title={f.name}>
                        {f.name}
                      </p>
                      <p className="text-[11px] text-slate-300 truncate">
                        {f.category} · {f.targetModule}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onPreviewFile(f)}
                        title="Vista previa"
                        className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={!driveConnected || isLoadingThis || isBusy}
                        onClick={() => void handleChooseDriveFile(f)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-45 text-white text-[11px] font-bold cursor-pointer"
                      >
                        {isLoadingThis ? 'Cargando...' : 'Usar'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* 2. PUBLICACIÓN MANUAL EN 3 PASOS: SELECCIONAR → VALIDAR → PUBLICAR EN FIRESTORE */}
      <section className="card-premium rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#102A43]/10 pb-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
              Publicación Directa en Firestore
            </p>
            <h2 className="font-display text-lg font-bold text-[#102A43]">
              Subir y publicar Excel o CSV manualmente
            </h2>
          </div>

          <div className="flex items-center gap-2 text-[12px] font-bold">
            {[
              { step: 1, label: '1. SELECCIONAR' },
              { step: 2, label: '2. VALIDAR' },
              { step: 3, label: '3. PUBLICAR' },
            ].map((s, idx) => (
              <React.Fragment key={s.step}>
                <span
                  className={`px-3 py-1 rounded-lg border ${
                    currentStep >= s.step
                      ? 'bg-[#102A43] text-white border-[#102A43]'
                      : 'bg-[#F8F7F2] text-[#102A43]/55 border-[#102A43]/15'
                  }`}
                >
                  {s.label}
                </span>
                {idx < 2 && <span className="text-[#102A43]/30">→</span>}
              </React.Fragment>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-semibold text-[#102A43] mb-1">
                  Módulo de destino
                </label>
                <select
                  value={targetModule}
                  disabled={isBusy}
                  onChange={(e) => handleChangeModule(e.target.value as DataModuleKey)}
                  className="w-full px-3.5 py-2.5 text-[13px] font-semibold bg-white border border-[#102A43]/20 rounded-xl text-[#102A43]"
                >
                  {MODULE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[12px] font-semibold text-[#102A43] mb-1">
                  Periodo de información
                </label>
                <input
                  type="month"
                  value={period}
                  disabled={isBusy}
                  onChange={(e) => setPeriod(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-[13px] font-mono-tabular bg-white border border-[#102A43]/20 rounded-xl text-[#102A43]"
                />
              </div>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                handleChooseLocalFile(e.dataTransfer.files?.[0]);
              }}
              onClick={() => !isBusy && fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-6 text-center transition-colors cursor-pointer ${
                dragActive
                  ? 'border-[#0F766E] bg-[#E6F7F5]'
                  : 'border-[#102A43]/25 hover:border-[#0F766E] bg-[#F8F7F2]/60'
              }`}
            >
              <FileSpreadsheet className="w-9 h-9 text-[#0F766E] mx-auto mb-2.5" />
              <p className="text-[14px] font-bold text-[#102A43] break-all">
                {selectedFile
                  ? selectedFile.name
                  : 'Arrastre un archivo Excel/CSV o haga clic para seleccionarlo'}
              </p>
              <p className="text-[12px] text-[#102A43]/65 mt-1">
                Excel (.xlsx, .xls) o CSV · Máx. 40 MB · Se guarda directo en Firestore
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={(e) => handleChooseLocalFile(e.target.files?.[0])}
                className="sr-only"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 bg-[#F8F7F2] hover:bg-white border border-[#102A43]/20 text-[#102A43] font-bold text-[12.5px] px-3.5 py-2.5 rounded-xl cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-4 h-4 text-[#0F766E]" />
                <span>Seleccionar archivo</span>
              </button>

              <button
                type="button"
                disabled={!selectedFile || isBusy}
                onClick={() => selectedFile && void runValidationForFile(selectedFile, targetModule)}
                className="inline-flex items-center gap-1.5 bg-[#102A43] hover:bg-[#183B5E] disabled:opacity-45 text-white font-bold text-[12.5px] px-3.5 py-2.5 rounded-xl cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4 text-[#0F9D8F]" />
                <span>Revalidar</span>
              </button>

              {selectedFile && !isBusy && (
                <button
                  type="button"
                  onClick={handleResetSelection}
                  className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-[#102A43]/70 hover:text-[#102A43] px-2.5 py-2 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                  <span>Limpiar</span>
                </button>
              )}
            </div>
          </div>

          <div className="lg:col-span-6 flex flex-col justify-between gap-4 rounded-2xl border border-[#102A43]/12 bg-[#F8F7F2]/65 p-5">
            <div className="space-y-3">
              <h3 className="font-display text-base font-bold text-[#102A43]">
                Resumen de Validación y Publicación
              </h3>

              <div className="bg-white rounded-xl border border-[#102A43]/10 p-4 grid grid-cols-2 gap-3 text-[12.5px]">
                <div className="col-span-2 sm:col-span-1">
                  <p className="text-[#102A43]/60 font-medium">Nombre del archivo</p>
                  <p className="font-bold text-[#102A43] truncate">
                    {selectedFile?.name || 'Ninguno seleccionado'}
                  </p>
                </div>
                <div>
                  <p className="text-[#102A43]/60 font-medium">Periodo</p>
                  <p className="font-mono-tabular font-semibold text-[#102A43]">{period}</p>
                </div>
                <div>
                  <p className="text-[#102A43]/60 font-medium">Módulo de destino</p>
                  <p className="font-bold text-[#0F766E]">{MODULE_LABELS[targetModule]}</p>
                </div>
                <div>
                  <p className="text-[#102A43]/60 font-medium">Cantidad de registros</p>
                  <p className="font-mono-tabular font-bold text-[#102A43]">
                    {validatedExcel
                      ? `${validatedExcel.rowCount.toLocaleString('es-PE')} válidos`
                      : lastPublishedSummary
                      ? `${lastPublishedSummary.rowCount.toLocaleString('es-PE')} publicados`
                      : '—'}
                  </p>
                </div>
                <div className="col-span-2">
                  <p className="text-[#102A43]/60 font-medium">Estado</p>
                  <p
                    className={`font-bold ${
                      validationError
                        ? 'text-red-700'
                        : lastPublishedSummary || validatedExcel
                        ? 'text-[#0F766E]'
                        : 'text-[#102A43]/60'
                    }`}
                  >
                    {validationError
                      ? 'Con errores'
                      : lastPublishedSummary
                      ? 'Publicado correctamente en Firestore'
                      : validatedExcel
                      ? validatedExcel.validationNotes
                      : 'Pendiente'}
                  </p>
                </div>
              </div>

              <div className="bg-white rounded-xl border border-[#102A43]/10 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-[12.5px]">
                  <span className="font-bold text-[#102A43] flex items-center gap-1.5">
                    {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0F766E]" />}
                    <span className="truncate">{progress.label}</span>
                  </span>
                  <span className="font-mono-tabular font-extrabold text-[#102A43]">
                    {progress.percent}%
                  </span>
                </div>

                <div className="w-full h-2.5 rounded-full bg-[#102A43]/10 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-200 ${
                      progress.stage === 'error'
                        ? 'bg-red-600'
                        : progress.stage === 'completado' || progress.stage === 'listo'
                        ? 'bg-[#0F766E]'
                        : 'bg-[#D97736]'
                    }`}
                    style={{ width: `${progress.percent}%` }}
                  />
                </div>

                <div className="grid grid-cols-3 gap-2 text-[11.5px] font-mono-tabular text-[#102A43]/75 pt-0.5">
                  <span>Procesados: {progress.processed.toLocaleString('es-PE')}</span>
                  <span>Pendientes: {progress.pending.toLocaleString('es-PE')}</span>
                  <span>Obs./Errores: {progress.errors.toLocaleString('es-PE')}</span>
                </div>
              </div>

              {validationError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-[12.5px] text-red-800">
                  {validationError}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={!readyToPublish}
                onClick={() => void handlePublish()}
                className="flex-1 inline-flex items-center justify-center gap-2 bg-[#0F766E] hover:bg-[#0D655E] disabled:opacity-45 text-white font-bold text-[13.5px] px-5 py-3 rounded-xl shadow-sm transition-colors cursor-pointer"
              >
                {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                <span>
                  {isBusy
                    ? progress.stage === 'publicando'
                      ? 'Guardando en Firestore...'
                      : 'Validando archivo...'
                    : 'Publicar en Firestore'}
                </span>
              </button>

              {canRetry && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handlePublish()}
                  className="inline-flex items-center gap-1.5 bg-[#102A43] hover:bg-[#183B5E] text-white font-bold text-[13px] px-4 py-3 rounded-xl cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4 text-[#0F9D8F]" />
                  <span>Reintentar</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 3. HISTORIAL DE PUBLICACIONES EN FIRESTORE */}
      <section className="card-premium rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#102A43]/10 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-[#0F766E]" />
            <h2 className="font-display text-base font-bold text-[#102A43]">
              Historial de Publicaciones ({historyRows.length})
            </h2>
          </div>

          <button
            type="button"
            onClick={() => void loadAdminHistory()}
            aria-label="Recargar historial"
            className="p-1.5 rounded-lg border border-[#102A43]/15 text-[#102A43]/75 hover:text-[#102A43] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingHistory ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {historyRows.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#102A43]/65">
            Aún no se registran publicaciones de datos en Firestore.
          </div>
        ) : (
          <>
            <div className="md:hidden divide-y divide-[#102A43]/10">
              {historyRows.slice(0, 30).map((item) => {
                const dt = formatDateTimeParts(item.uploadedAt);
                const isErr = item.status === 'Error de publicación';
                const isObs = item.status === 'Publicado con observaciones';
                return (
                  <div key={item.historyId} className="p-4 space-y-1.5 text-[12.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#102A43] truncate">{item.fileName}</span>
                      <span className="font-mono-tabular text-[11px] text-[#102A43]/65 shrink-0">
                        {dt.fecha} · {dt.hora}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[#102A43]/75">
                        {MODULE_LABELS[item.module] || item.module} ·{' '}
                        <strong className="font-mono-tabular">
                          {Number(item.rowCount || 0).toLocaleString('es-PE')}
                        </strong>{' '}
                        reg.
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                          isErr
                            ? 'bg-red-50 text-red-700 border border-red-200'
                            : isObs
                            ? 'bg-amber-50 text-amber-800 border border-amber-200'
                            : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        }`}
                      >
                        {item.status}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="bg-[#F8F7F2] border-b border-[#102A43]/12 text-[#102A43]/80">
                    <th className="px-4 py-3 font-semibold">Fecha</th>
                    <th className="px-4 py-3 font-semibold">Hora</th>
                    <th className="px-4 py-3 font-semibold">Archivo</th>
                    <th className="px-4 py-3 font-semibold">Módulo actualizado</th>
                    <th className="px-4 py-3 font-semibold text-right">Cantidad de registros</th>
                    <th className="px-4 py-3 font-semibold">Administrador</th>
                    <th className="px-4 py-3 font-semibold">Resultado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#102A43]/8">
                  {historyRows.slice(0, showAllHistory ? 100 : 15).map((item) => {
                    const dt = formatDateTimeParts(item.uploadedAt);
                    const isErr = item.status === 'Error de publicación';
                    const isObs = item.status === 'Publicado con observaciones';
                    return (
                      <tr key={item.historyId} className="hover:bg-[#F8F7F2]/60">
                        <td className="px-4 py-3 font-mono-tabular whitespace-nowrap">{dt.fecha}</td>
                        <td className="px-4 py-3 font-mono-tabular whitespace-nowrap">{dt.hora}</td>
                        <td className="px-4 py-3 font-medium text-[#102A43] max-w-[240px] truncate">
                          {item.fileName}
                        </td>
                        <td className="px-4 py-3 text-[#102A43]/85">
                          {MODULE_LABELS[item.module] || item.module}
                        </td>
                        <td className="px-4 py-3 text-right font-mono-tabular font-semibold">
                          {Number(item.rowCount || 0).toLocaleString('es-PE')}
                        </td>
                        <td className="px-4 py-3 text-[#102A43]/75">{item.uploadedByName}</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span
                              className={`inline-block px-2.5 py-0.5 rounded-md text-[11.5px] font-bold border ${
                                isErr
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : isObs
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              }`}
                            >
                              {item.status}
                            </span>
                            {(item.errorMessage || item.validationNotes) && (
                              <button
                                type="button"
                                onClick={() => setSelectedErrorDetail(item)}
                                className="text-[11.5px] font-semibold text-[#102A43]/70 hover:text-[#0F766E] underline cursor-pointer"
                              >
                                Detalle
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {historyRows.length > 15 && (
              <div className="hidden md:flex justify-center py-3 border-t border-[#102A43]/10 bg-[#F8F7F2]/40">
                <button
                  type="button"
                  onClick={() => setShowAllHistory((v) => !v)}
                  className="px-4 py-1.5 rounded-lg border border-[#102A43]/15 bg-white hover:bg-[#F8F7F2] text-[12px] font-semibold text-[#102A43] cursor-pointer"
                >
                  {showAllHistory
                    ? 'Mostrar solo las 15 más recientes'
                    : `Ver más registros (${historyRows.length - 15} adicionales)`}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {selectedErrorDetail && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B1F33]/65 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#102A43]/15 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-[#102A43] text-white flex items-center justify-between">
              <h3 className="font-display font-bold text-base">Detalle de Publicación</h3>
              <button
                type="button"
                onClick={() => setSelectedErrorDetail(null)}
                className="text-slate-300 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-[13px] text-[#102A43]">
              <p>
                <strong>Archivo:</strong> {selectedErrorDetail.fileName}
              </p>
              <p>
                <strong>Resultado:</strong> {selectedErrorDetail.status}
              </p>
              <div className="p-3 rounded-xl bg-[#F8F7F2] border border-[#102A43]/12">
                {selectedErrorDetail.errorMessage ||
                  selectedErrorDetail.validationNotes ||
                  'Sin observaciones adicionales.'}
              </div>
            </div>
            <div className="px-5 py-3 bg-[#F8F7F2] border-t border-[#102A43]/10 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedErrorDetail(null)}
                className="px-4 py-2 rounded-xl bg-[#102A43] text-white text-[12.5px] font-semibold cursor-pointer"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
