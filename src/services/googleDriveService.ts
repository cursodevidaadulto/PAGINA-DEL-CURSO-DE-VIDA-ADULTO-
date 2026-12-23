import {
  DRIVE_ROOT_FOLDER_ID,
  DriveDocumentItem,
  DriveFileCategory,
  DriveTargetModule,
} from '../types';

interface DriveApiFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  webContentLink?: string;
  thumbnailLink?: string;
  parents?: string[];
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const GSHEET_MIME = 'application/vnd.google-apps.spreadsheet';
const GDOC_MIME = 'application/vnd.google-apps.document';
const GSLIDES_MIME = 'application/vnd.google-apps.presentation';

export function classifyCategory(mimeType: string, name: string): DriveFileCategory {
  const m = (mimeType || '').toLowerCase();
  const n = (name || '').toLowerCase();

  if (m === FOLDER_MIME) return 'Carpeta';
  if (m === 'application/pdf' || n.endsWith('.pdf')) return 'PDF';
  if (m.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg)$/i.test(n)) return 'Imagen';
  if (
    m === GSLIDES_MIME ||
    m.includes('presentation') ||
    m.includes('powerpoint') ||
    /\.(pptx?|odp)$/i.test(n)
  ) {
    return 'Presentación';
  }
  if (
    m === GSHEET_MIME ||
    m.includes('spreadsheet') ||
    m.includes('excel') ||
    m === 'text/csv' ||
    /\.(xlsx?|csv|ods)$/i.test(n)
  ) {
    return 'Hoja de cálculo';
  }
  if (
    m === GDOC_MIME ||
    m.includes('wordprocessing') ||
    m.includes('msword') ||
    /\.(docx?|odt|txt)$/i.test(n)
  ) {
    return 'Documento';
  }
  if (m.startsWith('video/') || /\.(mp4|mov|webm|avi)$/i.test(n)) return 'Video';
  return 'Otro';
}

async function fetchDriveWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 20_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Tiempo de espera agotado al consultar Google Drive. Intente nuevamente.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function classifyTargetModule(folderPath: string, fileName: string): DriveTargetModule {
  const combined = `${folderPath} ${fileName}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (
    combined.includes('paciente') ||
    combined.includes('nominal') ||
    combined.includes('seguimiento') ||
    combined.includes('padron')
  ) {
    return 'pacientes';
  }
  if (
    combined.includes('calidad') ||
    combined.includes('observacion') ||
    combined.includes('consistencia') ||
    combined.includes('auditoria') ||
    combined.includes('inconsis')
  ) {
    return 'calidad';
  }
  if (
    combined.includes('morb') ||
    combined.includes('alerta') ||
    combined.includes('cie10') ||
    combined.includes('cie-10') ||
    combined.includes('diagnostico') ||
    combined.includes('enfermedad')
  ) {
    return 'morbilidades';
  }
  if (
    combined.includes('indicador') ||
    combined.includes('meta') ||
    combined.includes('cobertura') ||
    combined.includes('avance') ||
    combined.includes('desempeno')
  ) {
    return 'indicadores';
  }
  if (
    combined.includes('cartilla') ||
    combined.includes('his') ||
    combined.includes('guia') ||
    combined.includes('manual') ||
    combined.includes('norma') ||
    combined.includes('capacitacion')
  ) {
    return 'cartilla';
  }
  return 'general';
}

async function listFolderChildren(
  folderId: string,
  accessToken: string
): Promise<DriveApiFile[]> {
  const files: DriveApiFile[] = [];
  let pageToken: string | undefined;

  do {
    const query = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const fields = encodeURIComponent(
      'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,webContentLink,thumbnailLink,parents)'
    );
    const url = `https://www.googleapis.com/drive/v3/files?q=${query}&fields=${fields}&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true${
      pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
    }`;

    const res = await fetchDriveWithTimeout(
      url,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      18_000
    );

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const msg =
        errBody?.error?.message ||
        `Error ${res.status} al consultar Google Drive. Verifique permisos de lectura sobre la carpeta.`;
      throw new Error(msg);
    }

    const data = (await res.json()) as {
      files?: DriveApiFile[];
      nextPageToken?: string;
    };

    if (Array.isArray(data.files)) {
      files.push(...data.files);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return files;
}

export async function listDriveRepositoryFiles(
  accessToken: string,
  syncedBy: string,
  rootFolderId = DRIVE_ROOT_FOLDER_ID
): Promise<DriveDocumentItem[]> {
  const collected: DriveDocumentItem[] = [];
  const queue: { id: string; path: string; depth: number }[] = [
    { id: rootFolderId, path: 'Curso de Vida Adulto', depth: 0 },
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = await listFolderChildren(current.id, accessToken);

    for (const item of children) {
      if (item.mimeType === FOLDER_MIME) {
        if (current.depth < 3) {
          queue.push({
            id: item.id,
            path: `${current.path} / ${item.name}`.slice(0, 300),
            depth: current.depth + 1,
          });
        }
        continue;
      }

      const category = classifyCategory(item.mimeType, item.name);
      const targetModule = classifyTargetModule(current.path, item.name);
      collected.push({
        fileId: item.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
        name: item.name.slice(0, 240),
        mimeType: (item.mimeType || 'application/octet-stream').slice(0, 160),
        category,
        targetModule,
        folderPath: current.path.slice(0, 300),
        sizeBytes: Number(item.size || 0),
        modifiedTime: (item.modifiedTime || new Date().toISOString()).slice(0, 64),
        webViewLink: (
          item.webViewLink || `https://drive.google.com/file/d/${item.id}/view`
        ).slice(0, 600),
        webContentLink: item.webContentLink,
        thumbnailLink: item.thumbnailLink,
        syncedBy: syncedBy.slice(0, 160),
      });
    }
  }

  return collected.sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
}

export async function fetchDriveFileBlob(
  file: DriveDocumentItem,
  accessToken: string
): Promise<Blob> {
  let url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
    file.fileId
  )}?alt=media&supportsAllDrives=true`;

  if (file.mimeType === GSHEET_MIME) {
    url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      file.fileId
    )}/export?mimeType=${encodeURIComponent(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    )}`;
  } else if (file.mimeType === GDOC_MIME || file.mimeType === GSLIDES_MIME) {
    url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      file.fileId
    )}/export?mimeType=application/pdf`;
  }

  const res = await fetchDriveWithTimeout(
    url,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    60_000
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`No se pudo descargar el archivo desde Google Drive (${res.status}): ${errText.slice(0, 140)}`);
  }

  return await res.blob();
}

export async function downloadDriveSpreadsheetAsFile(
  file: DriveDocumentItem,
  accessToken: string
): Promise<File> {
  const blob = await fetchDriveFileBlob(file, accessToken);
  const safeName = file.name.endsWith('.xlsx') || file.name.endsWith('.xls') || file.name.endsWith('.csv')
    ? file.name
    : `${file.name}.xlsx`;
  return new File([blob], safeName, { type: blob.type });
}

export function getDriveEmbedPreviewUrl(file: DriveDocumentItem): string {
  // Validated safe Google Drive preview URL
  const safeId = encodeURIComponent(file.fileId);
  return `https://drive.google.com/file/d/${safeId}/preview`;
}

export type SyncableDataModuleKey = 'pacientes' | 'calidad' | 'morbilidades' | 'indicadores';

export interface ClientDriveSyncModuleResult {
  module: SyncableDataModuleKey;
  status: 'pending' | 'downloading' | 'processing' | 'published' | 'unchanged' | 'error';
  percent: number;
  verified: boolean;
  stageLabel: string;
  fileName: string;
  driveFileId: string;
  rowCount: number;
  message: string;
  updatedAt: string;
}

export interface ClientDriveSyncProgress {
  running: boolean;
  percent: number;
  currentStep: string;
  modules: Record<SyncableDataModuleKey, ClientDriveSyncModuleResult>;
}

function isSpreadsheetItem(item: DriveDocumentItem): boolean {
  const n = item.name.toLowerCase();
  return (
    item.category === 'Hoja de cálculo' ||
    item.mimeType.includes('spreadsheet') ||
    item.mimeType.includes('excel') ||
    n.endsWith('.xlsx') ||
    n.endsWith('.xls') ||
    n.endsWith('.csv')
  );
}

export async function syncDriveModulesToFirestore(params: {
  accessToken: string;
  user: import('../types').UserProfile;
  modules?: SyncableDataModuleKey[];
  force?: boolean;
  existingFiles?: DriveDocumentItem[];
  onProgress?: (progress: ClientDriveSyncProgress) => void;
}): Promise<ClientDriveSyncProgress> {
  const {
    accessToken,
    user,
    modules = ['pacientes', 'calidad', 'morbilidades', 'indicadores'],
    force = false,
    existingFiles,
    onProgress,
  } = params;

  const {
    fetchDriveSyncStates,
    publishAnalyzedDataset,
    saveDriveCatalogToFirestore,
    saveDriveSyncState,
    verifyModuleManifestExists,
  } = await import('./firestoreService');
  const { computeArrayBufferHash, parseArrayBufferForModule } = await import('./driveDirectParser');
  const { analyzeExcelFile } = await import('./excelAnalyzers');
  const { getSirSnapshotMetadata, getSnapshotIndicatorRowsForFirestore } = await import(
    './sirApiService'
  );

  const initMod = (m: SyncableDataModuleKey): ClientDriveSyncModuleResult => ({
    module: m,
    status: 'pending',
    percent: 0,
    verified: false,
    stageLabel: 'En espera',
    fileName: '',
    driveFileId: '',
    rowCount: 0,
    message: 'En espera de verificación...',
    updatedAt: '',
  });

  const state: ClientDriveSyncProgress = {
    running: true,
    percent: 3,
    currentStep: 'Consultando carpeta institucional de Google Drive...',
    modules: {
      pacientes: initMod('pacientes'),
      calidad: initMod('calidad'),
      morbilidades: initMod('morbilidades'),
      indicadores: initMod('indicadores'),
    },
  };

  const emit = () => {
    const avg =
      modules.length > 0
        ? Math.round(
            modules.reduce((sum, key) => sum + (state.modules[key]?.percent || 0), 0) /
              modules.length
          )
        : 100;
    state.percent = Math.min(100, Math.max(0, avg));
    onProgress?.({ ...state, modules: { ...state.modules } });
  };
  emit();

  const files =
    existingFiles && existingFiles.length > 0
      ? existingFiles
      : await listDriveRepositoryFiles(
          accessToken,
          user.displayName || user.email || 'Administrador RIS'
        );

  if (user.role === 'admin') {
    await saveDriveCatalogToFirestore(
      files,
      user.displayName || user.email || 'Administrador RIS'
    ).catch(() => {});
  }

  const syncStates: Record<string, import('../types').DriveSyncState> =
    await fetchDriveSyncStates().catch(() => ({}));
  const updatedBy = user.displayName || user.email || 'Administrador RIS';

  for (const mod of modules) {
    state.modules[mod] = {
      ...state.modules[mod],
      status: 'downloading',
      percent: 10,
      stageLabel: 'Verificando',
      message: 'Verificando archivo en Drive y estado en Firestore...',
    };
    state.currentStep = `Verificando módulo ${mod}...`;
    emit();

    const candidate = files
      .filter((f) => f.targetModule === mod && isSpreadsheetItem(f))
      .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime))[0];

    const manifestCheck = await verifyModuleManifestExists(mod);

    // Special official source for Indicadores when no Excel is present in Drive
    if (!candidate && mod === 'indicadores') {
      try {
        if (!force && manifestCheck.exists && manifestCheck.rowCount > 0) {
          state.modules[mod] = {
            module: mod,
            status: 'unchanged',
            percent: 100,
            verified: true,
            stageLabel: 'Verificado 100%',
            fileName: manifestCheck.fileName || 'SIR DIRESA Cajamarca (San Ignacio 2026)',
            driveFileId: 'sir_official_snapshot',
            rowCount: manifestCheck.rowCount,
            message: `Actualizado y verificado (${manifestCheck.rowCount.toLocaleString(
              'es-PE'
            )} registros de San Ignacio).`,
            updatedAt: manifestCheck.updatedAt || new Date().toISOString(),
          };
          emit();
          continue;
        }

        state.modules[mod] = {
          ...state.modules[mod],
          status: 'processing',
          percent: 45,
          stageLabel: 'Publicando SIR',
          message: 'Publicando datos oficiales SIR DIRESA Cajamarca (San Ignacio 2026)...',
        };
        state.currentStep = 'Actualizando Monitoreo de Indicadores desde SIR DIRESA Cajamarca...';
        emit();

        const meta = getSirSnapshotMetadata();
        const rows = getSnapshotIndicatorRowsForFirestore();
        const sirFileName = `SIR_DIRESA_Cajamarca_San_Ignacio_${meta.anio}.json`;
        const analyzed: import('./excelAnalyzers').AnalyzedExcelResult = {
          module: 'indicadores',
          fileName: sirFileName,
          fileHash: `sir_san_ignacio_${meta.anio}_${meta.fechaProceso.replace(/[^0-9]/g, '')}`,
          rawRowCount: rows.length,
          rowCount: rows.length,
          duplicateCount: 0,
          errorCount: 0,
          establishmentCount: meta.eessCount,
          microredCount: meta.microredesCount,
          columnHeaders: [
            'indicadorId',
            'indicador',
            'microred',
            'ipress',
            'numerador',
            'denominador',
            'metaPct',
            'avancePct',
            'estado',
          ],
          publicRows: rows,
          nominalRows: [],
          summary: {
            source: meta.source,
            fechaProceso: meta.fechaProceso,
            anio: meta.anio,
            microredesCount: meta.microredesCount,
            eessCount: meta.eessCount,
          },
          validationNotes: `Corte oficial SIR DIRESA Cajamarca (${meta.fechaProceso}) · ${meta.microredesCount} microredes · ${meta.eessCount} establecimientos.`,
        };

        await publishAnalyzedDataset(analyzed, user, {
          period: `${meta.anio}-${String(meta.mesReciente).padStart(2, '0')}`,
          onProgress: (bp) => {
            state.modules[mod] = {
              ...state.modules[mod],
              percent: Math.min(95, 50 + Math.round((bp.percent / 100) * 45)),
              stageLabel: 'Guardando',
              message: bp.label,
            };
            emit();
          },
        });

        const verified = await verifyModuleManifestExists(mod);
        const checkedAt = new Date().toISOString();
        await saveDriveSyncState({
          module: mod,
          driveFileId: 'sir_official_snapshot',
          fileName: sirFileName,
          mimeType: 'application/json',
          modifiedTime: meta.fetchedAt,
          lastCheckedAt: checkedAt,
          validationStatus: verified.exists ? 'ok' : 'error',
          rowCount: rows.length,
          updatedBy,
        }).catch(() => {});

        state.modules[mod] = {
          module: mod,
          status: 'published',
          percent: verified.exists ? 100 : 95,
          verified: verified.exists,
          stageLabel: verified.exists ? 'Verificado 100%' : 'Guardado',
          fileName: sirFileName,
          driveFileId: 'sir_official_snapshot',
          rowCount: rows.length,
          message: `Actualizado con corte oficial SIR (${rows.length.toLocaleString(
            'es-PE'
          )} registros · ${meta.microredesCount} microredes · ${meta.eessCount} EESS).`,
          updatedAt: checkedAt,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Error publicando indicadores SIR.';
        state.modules[mod] = {
          ...state.modules[mod],
          status: 'error',
          percent: 0,
          verified: false,
          stageLabel: 'Error',
          message: msg,
          updatedAt: new Date().toISOString(),
        };
      }
      emit();
      continue;
    }

    if (!candidate) {
      if (manifestCheck.exists && manifestCheck.rowCount > 0) {
        state.modules[mod] = {
          module: mod,
          status: 'unchanged',
          percent: 100,
          verified: true,
          stageLabel: 'Verificado 100%',
          fileName: manifestCheck.fileName || 'Datos publicados en Firestore',
          driveFileId: '',
          rowCount: manifestCheck.rowCount,
          message: `Datos vigentes en Firestore (${manifestCheck.rowCount.toLocaleString(
            'es-PE'
          )} reg.). Sin archivo más reciente en Drive.`,
          updatedAt: manifestCheck.updatedAt || new Date().toISOString(),
        };
      } else {
        state.modules[mod] = {
          module: mod,
          status: 'error',
          percent: 0,
          verified: false,
          stageLabel: 'Falta archivo',
          fileName: '',
          driveFileId: '',
          rowCount: 0,
          message: 'No se encontró hoja Excel/CSV en Google Drive ni datos en Firestore.',
          updatedAt: new Date().toISOString(),
        };
      }
      emit();
      continue;
    }

    const prevState = syncStates[mod];
    if (
      !force &&
      prevState &&
      prevState.driveFileId === candidate.fileId &&
      prevState.modifiedTime === candidate.modifiedTime &&
      prevState.validationStatus === 'ok' &&
      manifestCheck.exists &&
      manifestCheck.rowCount > 0
    ) {
      state.modules[mod] = {
        module: mod,
        status: 'unchanged',
        percent: 100,
        verified: true,
        stageLabel: 'Verificado 100%',
        fileName: candidate.name,
        driveFileId: candidate.fileId,
        rowCount: manifestCheck.rowCount || prevState.rowCount || 0,
        message: `Verificado y vigente (${(
          manifestCheck.rowCount ||
          prevState.rowCount ||
          0
        ).toLocaleString('es-PE')} reg. · ${candidate.name}).`,
        updatedAt: prevState.lastCheckedAt || manifestCheck.updatedAt || candidate.modifiedTime,
      };
      state.currentStep = `${candidate.name} verificado al 100%.`;
      emit();
      continue;
    }

    try {
      state.currentStep = `Descargando ${candidate.name}...`;
      state.modules[mod] = {
        module: mod,
        status: 'downloading',
        percent: 20,
        verified: false,
        stageLabel: 'Descargando',
        fileName: candidate.name,
        driveFileId: candidate.fileId,
        rowCount: 0,
        message: `Descargando ${candidate.name} desde Drive...`,
        updatedAt: '',
      };
      emit();

      const blob = await fetchDriveFileBlob(candidate, accessToken);
      const buffer = await blob.arrayBuffer();
      const fileHash = await computeArrayBufferHash(buffer, candidate.name);

      state.currentStep = `Procesando ${candidate.name}...`;
      state.modules[mod] = {
        ...state.modules[mod],
        status: 'processing',
        percent: 42,
        stageLabel: 'Procesando',
        message: `Analizando y validando ${candidate.name}...`,
      };
      emit();

      const analyzed =
        mod === 'indicadores'
          ? await analyzeExcelFile(
              new File([buffer], candidate.name, { type: blob.type }),
              'indicadores'
            )
          : parseArrayBufferForModule(mod, buffer, candidate.name, fileHash);

      const period =
        'period' in analyzed && typeof analyzed.period === 'string'
          ? analyzed.period
          : new Date().toISOString().slice(0, 7);

      state.modules[mod] = {
        ...state.modules[mod],
        percent: 55,
        stageLabel: 'Guardando',
        message: `Guardando ${analyzed.rowCount.toLocaleString('es-PE')} registros en Firestore...`,
      };
      emit();

      await publishAnalyzedDataset(analyzed, user, {
        period,
        onProgress: (bp) => {
          const modPct = Math.min(95, 55 + Math.round((bp.percent / 100) * 40));
          state.modules[mod] = {
            ...state.modules[mod],
            percent: modPct,
            stageLabel: 'Guardando',
            message: bp.label,
          };
          state.currentStep = `${candidate.name}: ${bp.label}`;
          emit();
        },
      });

      state.modules[mod] = {
        ...state.modules[mod],
        percent: 98,
        stageLabel: 'Verificando',
        message: 'Confirmando disponibilidad en Firestore...',
      };
      emit();

      const postCheck = await verifyModuleManifestExists(mod);
      const checkedAt = new Date().toISOString();
      await saveDriveSyncState({
        module: mod,
        driveFileId: candidate.fileId,
        fileName: candidate.name,
        mimeType: candidate.mimeType,
        modifiedTime: candidate.modifiedTime,
        lastCheckedAt: checkedAt,
        validationStatus: postCheck.exists ? 'ok' : 'error',
        rowCount: analyzed.rowCount,
        updatedBy,
      });

      state.modules[mod] = {
        module: mod,
        status: postCheck.exists ? 'published' : 'error',
        percent: postCheck.exists ? 100 : 95,
        verified: postCheck.exists,
        stageLabel: postCheck.exists ? 'Verificado 100%' : 'Sin confirmar',
        fileName: candidate.name,
        driveFileId: candidate.fileId,
        rowCount: analyzed.rowCount,
        message: postCheck.exists
          ? `Publicado y verificado (${analyzed.rowCount.toLocaleString('es-PE')} registros).`
          : 'Se guardó pero no se pudo confirmar lectura del manifiesto.',
        updatedAt: checkedAt,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error procesando archivo de Drive.';
      state.modules[mod] = {
        module: mod,
        status: 'error',
        percent: 0,
        verified: false,
        stageLabel: 'Error',
        fileName: candidate.name,
        driveFileId: candidate.fileId,
        rowCount: 0,
        message: msg,
        updatedAt: new Date().toISOString(),
      };
      await saveDriveSyncState({
        module: mod,
        driveFileId: candidate.fileId,
        fileName: candidate.name,
        mimeType: candidate.mimeType,
        modifiedTime: candidate.modifiedTime,
        lastCheckedAt: new Date().toISOString(),
        validationStatus: 'error',
        rowCount: 0,
        errorMessage: msg.slice(0, 800),
        updatedBy,
      }).catch(() => {});
    }
    emit();
  }

  const verifiedCount = modules.filter((m) => state.modules[m].verified).length;
  const errorCount = modules.filter((m) => state.modules[m].status === 'error').length;

  state.running = false;
  state.currentStep =
    errorCount > 0
      ? `Verificación completada: ${verifiedCount}/${modules.length} módulos al 100%, ${errorCount} requieren atención.`
      : `Todos los módulos actualizados y verificados al 100% (${verifiedCount}/${modules.length}).`;

  emit();
  return state;
}
