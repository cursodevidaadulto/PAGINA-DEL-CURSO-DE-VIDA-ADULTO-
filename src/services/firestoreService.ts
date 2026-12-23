import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BOOTSTRAPPED_ADMIN_EMAILS,
  db,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import {
  CartillaResource,
  DataModuleKey,
  DriveDocumentItem,
  DriveSyncState,
  ModuleUpdateInfo,
  NominalManifest,
  NominalModuleKey,
  NominalRecord,
  PlatformStatusInfo,
  PublicManifest,
  PublicModuleKey,
  UploadHistoryItem,
  UserProfile,
} from '../types';
import { AnalyzedExcelResult } from './excelAnalyzers';

const MAX_ROWS_PER_BATCH = 300;
const MAX_BYTES_PER_BATCH = 700_000;
const MAX_BATCH_IDS = 600;
const READ_CONCURRENCY = 10;
const WRITE_BATCH_GROUP = 4;

export interface PublishBatchProgress {
  percent: number;
  processed: number;
  pending: number;
  total: number;
  label: string;
}

// In-memory client caches keyed by versionId (minimizes Firestore reads on filter/pagination/tab switches)
const publicBatchCache = new Map<string, { versionId: string; rows: unknown[] }>();
const nominalDataCache = new Map<
  NominalModuleKey,
  { versionId: string; manifest: NominalManifest; rows: NominalRecord[] }
>();
const nominalInFlight = new Map<
  NominalModuleKey,
  Promise<{ manifest: NominalManifest | null; rows: NominalRecord[] }>
>();

export function invalidateFirestoreCaches(module?: DataModuleKey): void {
  if (!module) {
    publicBatchCache.clear();
    nominalDataCache.clear();
    return;
  }
  const pubKey: PublicModuleKey =
    module === 'pacientes'
      ? 'pacientes_resumen'
      : module === 'calidad'
      ? 'calidad_resumen'
      : module;
  publicBatchCache.delete(pubKey);
  if (module === 'pacientes' || module === 'calidad') {
    nominalDataCache.delete(module);
  }
}

export function timestampToIso(raw: unknown): string {
  if (!raw) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number') {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  if (typeof raw === 'object') {
    const rec = raw as { toDate?: () => Date; seconds?: number };
    if (typeof rec.toDate === 'function') {
      const d = rec.toDate();
      return Number.isNaN(d.getTime()) ? '' : d.toISOString();
    }
    if (typeof rec.seconds === 'number') {
      return new Date(rec.seconds * 1000).toISOString();
    }
  }
  return '';
}

function makeVersionId(prefix: string): string {
  const clean = prefix.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${clean}_${Date.now()}`;
}

function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    if (value instanceof Date) return value.toISOString() as unknown as T;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (typeof v === 'number' && !Number.isFinite(v)) {
        out[k] = 0;
        continue;
      }
      out[k] = stripUndefinedDeep(v);
    }
    return out as T;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return 0 as unknown as T;
  }
  return value;
}

function estimateJsonBytes(obj: unknown): number {
  try {
    const s = JSON.stringify(obj);
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : s.length * 2;
  } catch {
    return 500;
  }
}

function splitIntoFirestoreChunks<T>(
  rows: T[],
  maxRows = MAX_ROWS_PER_BATCH,
  maxBytes = MAX_BYTES_PER_BATCH
): T[][] {
  if (rows.length === 0) return [[]];
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = 64;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowBytes = estimateJsonBytes(row) + 4;
    if (
      current.length > 0 &&
      (current.length >= maxRows || currentBytes + rowBytes > maxBytes)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = 64;
    }
    current.push(row);
    currentBytes += rowBytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

async function withTimeout<T>(promise: Promise<T>, ms = 20_000, label = 'Operación'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} excedió el tiempo de espera.`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchBatchDocsParallel<T>(
  collectionName: 'public_batches' | 'nominal_batches',
  batchIds: string[]
): Promise<T[]> {
  if (!batchIds.length) return [];
  const resultsByChunk: T[][] = new Array(batchIds.length);

  for (let i = 0; i < batchIds.length; i += READ_CONCURRENCY) {
    const slice = batchIds.slice(i, i + READ_CONCURRENCY);
    await Promise.all(
      slice.map(async (batchId, offset) => {
        const idx = i + offset;
        const path = `${collectionName}/${batchId}`;
        try {
          const snap = await getDoc(doc(db, collectionName, batchId));
          if (snap.exists()) {
            const data = snap.data() as { rows?: T[] };
            resultsByChunk[idx] = Array.isArray(data.rows) ? data.rows : [];
          } else {
            resultsByChunk[idx] = [];
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, path);
        }
      })
    );
  }

  const allRows: T[] = [];
  for (const chunk of resultsByChunk) {
    if (chunk && chunk.length > 0) allRows.push(...chunk);
  }
  return allRows;
}

export async function ensureUserProfile(firebaseUser: User): Promise<UserProfile> {
  const userPath = `users/${firebaseUser.uid}`;
  const userRef = doc(db, 'users', firebaseUser.uid);
  const email = (firebaseUser.email || '').toLowerCase();
  const isBootAdmin =
    Boolean(firebaseUser.emailVerified) && BOOTSTRAPPED_ADMIN_EMAILS.includes(email);

  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      const data = snap.data() as UserProfile;
      return {
        ...data,
        role: isBootAdmin ? 'admin' : data.role,
        nominalAccess: isBootAdmin ? true : data.nominalAccess,
      };
    }

    const newProfile = {
      uid: firebaseUser.uid,
      email: (firebaseUser.email || 'usuario@rissignacio.gob.pe').slice(0, 200),
      displayName: (firebaseUser.displayName || email.split('@')[0] || 'Personal RIS').slice(
        0,
        160
      ),
      role: isBootAdmin ? 'admin' : 'consultor',
      nominalAccess: isBootAdmin,
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(userRef, newProfile);
    return {
      ...newProfile,
      role: newProfile.role as 'admin' | 'consultor',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function fetchAllPublicManifests(): Promise<
  Partial<Record<PublicModuleKey, PublicManifest>>
> {
  const path = 'public_manifests';
  try {
    const snap = await getDocs(collection(db, path));
    const map: Partial<Record<PublicModuleKey, PublicManifest>> = {};
    snap.forEach((docSnap) => {
      const data = docSnap.data() as PublicManifest;
      map[data.module] = data;
    });
    return map;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchPublicBatchRows<T = Record<string, unknown>>(
  manifest: PublicManifest | undefined
): Promise<T[]> {
  if (!manifest || !manifest.batchIds || manifest.batchIds.length === 0) return [];

  const cached = publicBatchCache.get(manifest.module);
  if (cached && cached.versionId === manifest.versionId) {
    return cached.rows as T[];
  }

  const allRows = await fetchBatchDocsParallel<T>('public_batches', manifest.batchIds);
  publicBatchCache.set(manifest.module, {
    versionId: manifest.versionId,
    rows: allRows,
  });
  return allRows;
}

export async function verifyModuleManifestExists(
  module: DataModuleKey
): Promise<{ exists: boolean; rowCount: number; updatedAt: string; fileName: string }> {
  const pubKey: PublicModuleKey =
    module === 'pacientes'
      ? 'pacientes_resumen'
      : module === 'calidad'
      ? 'calidad_resumen'
      : module;
  try {
    const pubSnap = await getDoc(doc(db, 'public_manifests', pubKey));
    if (!pubSnap.exists()) {
      return { exists: false, rowCount: 0, updatedAt: '', fileName: '' };
    }
    const pubData = pubSnap.data() as PublicManifest;
    const pubCount = Number(pubData.rowCount || 0);
    if (!Array.isArray(pubData.batchIds) || pubData.batchIds.length === 0 || pubCount === 0) {
      return { exists: false, rowCount: 0, updatedAt: '', fileName: '' };
    }

    if (module === 'pacientes' || module === 'calidad') {
      const nomSnap = await getDoc(doc(db, 'nominal_manifests', module));
      if (!nomSnap.exists()) {
        return { exists: false, rowCount: 0, updatedAt: '', fileName: '' };
      }
      const nomData = nomSnap.data() as NominalManifest;
      const nomCount = Number(nomData.rowCount || 0);
      if (!Array.isArray(nomData.batchIds) || nomData.batchIds.length === 0 || nomCount === 0) {
        return { exists: false, rowCount: 0, updatedAt: '', fileName: '' };
      }
      return {
        exists: true,
        rowCount: nomCount,
        updatedAt: timestampToIso(nomData.updatedAt),
        fileName: nomData.fileName || '',
      };
    }

    return {
      exists: true,
      rowCount: pubCount,
      updatedAt: timestampToIso(pubData.updatedAt),
      fileName: pubData.fileName || '',
    };
  } catch {
    return { exists: false, rowCount: 0, updatedAt: '', fileName: '' };
  }
}

export async function fetchNominalModuleData(
  module: NominalModuleKey,
  forceRefresh = false
): Promise<{ manifest: NominalManifest | null; rows: NominalRecord[] }> {
  if (!forceRefresh) {
    const pending = nominalInFlight.get(module);
    if (pending) return pending;
  }

  const loader = (async () => {
    const manifestPath = `nominal_manifests/${module}`;
    try {
      const manifestSnap = await getDoc(doc(db, 'nominal_manifests', module));
      if (!manifestSnap.exists()) {
        return { manifest: null, rows: [] };
      }
      const manifest = manifestSnap.data() as NominalManifest;

      const cached = nominalDataCache.get(module);
      if (!forceRefresh && cached && cached.versionId === manifest.versionId) {
        return { manifest: cached.manifest, rows: cached.rows };
      }

      const rows = await fetchBatchDocsParallel<NominalRecord>(
        'nominal_batches',
        manifest.batchIds || []
      );
      nominalDataCache.set(module, {
        versionId: manifest.versionId,
        manifest,
        rows,
      });
      return { manifest, rows };
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, manifestPath);
    } finally {
      nominalInFlight.delete(module);
    }
  })();

  nominalInFlight.set(module, loader);
  return loader;
}

export async function publishAnalyzedDataset(
  analysis: AnalyzedExcelResult,
  user: UserProfile,
  options?: {
    period?: string;
    onProgress?: (progress: PublishBatchProgress) => void;
  }
): Promise<{ versionId: string; publicBatchCount: number; nominalBatchCount: number }> {
  const versionId = makeVersionId(analysis.module);
  const publicModuleKey: PublicModuleKey =
    analysis.module === 'pacientes'
      ? 'pacientes_resumen'
      : analysis.module === 'calidad'
      ? 'calidad_resumen'
      : analysis.module;

  const isNominal = analysis.module === 'pacientes' || analysis.module === 'calidad';
  const sanitizedPublicRows = stripUndefinedDeep(analysis.publicRows || []);
  const sanitizedNominalRows = isNominal
    ? stripUndefinedDeep(
        (analysis.nominalRows || []).map((row) => {
          const copy: Record<string, unknown> = { ...row };
          delete copy.raw;
          return copy;
        })
      )
    : [];

  const publicChunks = splitIntoFirestoreChunks(sanitizedPublicRows);
  const nominalChunks = isNominal ? splitIntoFirestoreChunks(sanitizedNominalRows) : [];
  const totalChunks = publicChunks.length + nominalChunks.length + 2; // +manifests/history

  if (publicChunks.length > MAX_BATCH_IDS) {
    throw new Error(
      `El archivo consolidado genera ${publicChunks.length} lotes (máximo permitido: ${MAX_BATCH_IDS}).`
    );
  }
  if (nominalChunks.length > MAX_BATCH_IDS) {
    throw new Error(
      `El archivo nominal genera ${nominalChunks.length} lotes (máximo permitido: ${MAX_BATCH_IDS}). Filtre o reduzca columnas innecesarias.`
    );
  }

  let completedChunks = 0;
  const emitProgress = (label: string, processed: number, total: number) => {
    const pct = Math.min(98, Math.max(5, Math.round((completedChunks / Math.max(1, totalChunks)) * 100)));
    options?.onProgress?.({
      percent: pct,
      processed,
      pending: Math.max(0, total - processed),
      total,
      label,
    });
  };

  // 1. Write public batches
  const publicBatchIds: string[] = [];
  for (let i = 0; i < publicChunks.length; i += WRITE_BATCH_GROUP) {
    const slice = publicChunks.slice(i, i + WRITE_BATCH_GROUP);
    const batch = writeBatch(db);
    slice.forEach((rows, offset) => {
      const idx = i + offset;
      const batchId = `pub_${publicModuleKey}_${versionId}_${idx}`;
      publicBatchIds.push(batchId);
      batch.set(doc(db, 'public_batches', batchId), {
        module: publicModuleKey,
        versionId,
        chunkIndex: idx,
        rows,
        createdAt: serverTimestamp(),
      });
    });
    try {
      await withTimeout(batch.commit(), 30_000, 'Publicación de lotes públicos');
      completedChunks += slice.length;
      emitProgress(
        `Publicando resumen (${completedChunks} / ${totalChunks} lotes)...`,
        Math.min(analysis.rowCount, Math.round((completedChunks / totalChunks) * analysis.rowCount)),
        analysis.rowCount
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `public_batches/${publicModuleKey}`);
    }
  }

  // 2. Write public manifest
  const cleanSummary = stripUndefinedDeep(analysis.summary || {});
  const periodStr = (options?.period || '').trim().slice(0, 32);
  const pubManifestPath = `public_manifests/${publicModuleKey}`;
  try {
    await withTimeout(
      setDoc(doc(db, 'public_manifests', publicModuleKey), {
        module: publicModuleKey,
        versionId,
        isDemo: false,
        fileName: analysis.fileName.slice(0, 240),
        rowCount: Math.max(0, Number(analysis.rowCount) || 0),
        establishmentCount: Math.max(0, Number(analysis.establishmentCount) || 0),
        microredCount: Math.max(0, Number(analysis.microredCount) || 0),
        batchIds: publicBatchIds.slice(0, MAX_BATCH_IDS),
        summary: cleanSummary,
        ...(periodStr ? { period: periodStr } : {}),
        updatedBy: (user.displayName || user.email || 'Administrador RIS').slice(0, 160),
        updatedAt: serverTimestamp(),
      }),
      20_000,
      'Manifiesto público'
    );
    completedChunks += 1;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, pubManifestPath);
  }

  // 3. If nominal module, write nominal batches + nominal manifest
  const nominalBatchIds: string[] = [];
  if (isNominal) {
    let writtenNominalRows = 0;
    for (let i = 0; i < nominalChunks.length; i += WRITE_BATCH_GROUP) {
      const slice = nominalChunks.slice(i, i + WRITE_BATCH_GROUP);
      const batch = writeBatch(db);
      slice.forEach((rows, offset) => {
        const idx = i + offset;
        const batchId = `nom_${analysis.module}_${versionId}_${idx}`;
        nominalBatchIds.push(batchId);
        writtenNominalRows += rows.length;
        batch.set(doc(db, 'nominal_batches', batchId), {
          module: analysis.module,
          versionId,
          chunkIndex: idx,
          rows,
          createdAt: serverTimestamp(),
        });
      });
      try {
        await withTimeout(batch.commit(), 30_000, 'Publicación de lotes nominales');
        completedChunks += slice.length;
        emitProgress(
          `Guardando registros nominales en Firestore (${writtenNominalRows.toLocaleString('es-PE')} / ${sanitizedNominalRows.length.toLocaleString('es-PE')})...`,
          writtenNominalRows,
          sanitizedNominalRows.length
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `nominal_batches/${analysis.module}`);
      }
    }

    const nomManifestPath = `nominal_manifests/${analysis.module}`;
    try {
      await withTimeout(
        setDoc(doc(db, 'nominal_manifests', analysis.module), {
          module: analysis.module,
          versionId,
          isDemo: false,
          fileName: analysis.fileName.slice(0, 240),
          rowCount: Math.max(0, Number(analysis.rowCount) || 0),
          batchIds: nominalBatchIds.slice(0, MAX_BATCH_IDS),
          columnHeaders: (analysis.columnHeaders || []).map((h) => String(h).slice(0, 80)).slice(0, 60),
          ...(periodStr ? { period: periodStr } : {}),
          updatedBy: (user.displayName || user.email || 'Administrador RIS').slice(0, 160),
          updatedAt: serverTimestamp(),
        }),
        20_000,
        'Manifiesto nominal'
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, nomManifestPath);
    }
  }

  // 4. Write upload history entry
  const historyId = `hist_${versionId}`;
  const historyPath = `upload_history/${historyId}`;
  const statusLabel: UploadHistoryItem['status'] =
    analysis.errorCount > 0 ? 'Publicado con observaciones' : 'Publicado correctamente';
  try {
    await withTimeout(
      setDoc(doc(db, 'upload_history', historyId), {
        historyId,
        module: analysis.module as DataModuleKey,
        versionId,
        fileName: analysis.fileName.slice(0, 240),
        rowCount: Math.max(0, Number(analysis.rowCount) || 0),
        duplicateCount: Math.max(0, Number(analysis.duplicateCount) || 0),
        status: statusLabel,
        validationNotes: (analysis.validationNotes || '').slice(0, 600),
        ...(periodStr ? { period: periodStr } : {}),
        uploadedByUid: user.uid,
        uploadedByName: (user.displayName || user.email || 'Administrador RIS').slice(0, 160),
        uploadedAt: serverTimestamp(),
        batchIds: (nominalBatchIds.length ? nominalBatchIds : publicBatchIds).slice(0, MAX_BATCH_IDS),
      }),
      20_000,
      'Historial de carga'
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, historyPath);
  }

  // Invalidate in-memory client caches for this module
  invalidateFirestoreCaches(analysis.module);

  options?.onProgress?.({
    percent: 100,
    processed: analysis.rowCount,
    pending: 0,
    total: analysis.rowCount,
    label: 'Publicado correctamente en Firestore.',
  });

  return {
    versionId,
    publicBatchCount: publicBatchIds.length,
    nominalBatchCount: nominalBatchIds.length,
  };
}

export function derivePlatformStatusFromFirestore(
  manifests: Partial<Record<PublicModuleKey, PublicManifest>>,
  driveSyncStates: Record<string, DriveSyncState>
): PlatformStatusInfo {
  const entries: { mod: DataModuleKey; manifest?: PublicManifest }[] = [
    { mod: 'indicadores', manifest: manifests.indicadores },
    { mod: 'pacientes', manifest: manifests.pacientes_resumen },
    { mod: 'calidad', manifest: manifests.calidad_resumen },
    { mod: 'morbilidades', manifest: manifests.morbilidades },
  ];

  const moduleUpdates: Partial<Record<DataModuleKey, ModuleUpdateInfo>> = {};
  let latestIso = '';
  let latestSource = 'Firebase Firestore';
  let latestUpdatedBy = 'Administrador RIS';
  let anyData = false;
  let anyError = false;

  for (const { mod, manifest } of entries) {
    if (!manifest) continue;
    anyData = true;
    const iso = timestampToIso(manifest.updatedAt);
    const syncState = driveSyncStates[mod];
    const isErr = syncState?.validationStatus === 'error';
    if (isErr) anyError = true;
    moduleUpdates[mod] = {
      updatedAt: iso || new Date().toISOString(),
      fileName: manifest.fileName,
      rowCount: manifest.rowCount || 0,
      status: isErr ? 'ERROR' : 'COMPLETADO',
    };
    if (iso && iso >= latestIso) {
      latestIso = iso;
      latestSource = manifest.fileName || 'Firebase Firestore';
      latestUpdatedBy = manifest.updatedBy || 'Administrador RIS';
    }
  }

  return {
    lastUpdatedAt: latestIso,
    status: !anyData ? 'SIN_DATOS' : anyError ? 'CON_OBSERVACIONES' : 'COMPLETADO',
    source: latestSource,
    updatedBy: latestUpdatedBy,
    moduleUpdates,
  };
}

export async function fetchPublishedCartillaResources(): Promise<CartillaResource[]> {
  const path = 'cartilla_resources';
  try {
    const q = query(collection(db, path), where('published', '==', true), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as CartillaResource);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchAdminCartillaResources(): Promise<CartillaResource[]> {
  const path = 'cartilla_resources';
  try {
    const snap = await getDocs(query(collection(db, path), limit(100)));
    return snap.docs.map((d) => d.data() as CartillaResource);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCartillaResource(
  resource: Omit<CartillaResource, 'createdAt' | 'updatedAt'>,
  isNew: boolean
): Promise<void> {
  const path = `cartilla_resources/${resource.resourceId}`;
  try {
    const payload = {
      resourceId: resource.resourceId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
      title: resource.title.trim().slice(0, 200),
      topic: resource.topic,
      resourceType: resource.resourceType,
      summary: resource.summary.trim().slice(0, 600),
      content: resource.content.trim().slice(0, 12000),
      hisCodes: (resource.hisCodes || []).slice(0, 40),
      ...(resource.fileUrl ? { fileUrl: resource.fileUrl.trim().slice(0, 800) } : {}),
      published: Boolean(resource.published),
      authorUid: resource.authorUid,
      updatedAt: serverTimestamp(),
    };

    if (isNew) {
      await setDoc(doc(db, 'cartilla_resources', payload.resourceId), {
        ...payload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'cartilla_resources', payload.resourceId), payload);
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteCartillaResource(resourceId: string): Promise<void> {
  const path = `cartilla_resources/${resourceId}`;
  try {
    await deleteDoc(doc(db, 'cartilla_resources', resourceId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchAllUsers(): Promise<UserProfile[]> {
  const path = 'users';
  try {
    const snap = await getDocs(query(collection(db, path), limit(200)));
    return snap.docs.map((d) => d.data() as UserProfile);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateUserAccess(
  targetUser: UserProfile,
  updates: Partial<Pick<UserProfile, 'nominalAccess' | 'active' | 'role'>>
): Promise<void> {
  const path = `users/${targetUser.uid}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'users', targetUser.uid), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function fetchUploadHistory(): Promise<UploadHistoryItem[]> {
  const path = 'upload_history';
  try {
    const snap = await getDocs(
      query(collection(db, path), orderBy('uploadedAt', 'desc'), limit(60))
    );
    return snap.docs.map((d) => {
      const data = d.data() as UploadHistoryItem;
      return {
        ...data,
        uploadedAt: timestampToIso(data.uploadedAt) || data.uploadedAt,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchDriveCatalog(): Promise<DriveDocumentItem[]> {
  const path = 'drive_catalog';
  try {
    const snap = await getDocs(query(collection(db, path), limit(250)));
    return snap.docs.map((d) => d.data() as DriveDocumentItem);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveDriveCatalogToFirestore(
  items: DriveDocumentItem[],
  syncedBy: string
): Promise<void> {
  const existingSnap = await getDocs(query(collection(db, 'drive_catalog'), limit(250)));
  const incomingIds = new Set(items.map((i) => i.fileId));

  // Remove deleted Drive files from catalog
  const toDelete = existingSnap.docs.filter((d) => !incomingIds.has(d.id));
  for (let i = 0; i < toDelete.length; i += 200) {
    const batch = writeBatch(db);
    toDelete.slice(i, i + 200).forEach((d) => batch.delete(d.ref));
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, 'drive_catalog');
    }
  }

  // Upsert synced files
  for (let i = 0; i < items.length; i += 200) {
    const batch = writeBatch(db);
    items.slice(i, i + 200).forEach((item) => {
      const safeId = item.fileId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
      batch.set(doc(db, 'drive_catalog', safeId), {
        fileId: safeId,
        name: item.name.slice(0, 240),
        mimeType: item.mimeType.slice(0, 160),
        category: item.category,
        targetModule: item.targetModule,
        folderPath: item.folderPath.slice(0, 300),
        sizeBytes: Math.max(0, Number(item.sizeBytes) || 0),
        modifiedTime: item.modifiedTime.slice(0, 64),
        webViewLink: item.webViewLink.slice(0, 600),
        syncedBy: syncedBy.slice(0, 160),
        updatedAt: serverTimestamp(),
      });
    });
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'drive_catalog');
    }
  }

  // Update repository sync state
  const syncPath = 'drive_sync_state/repositorio';
  try {
    await setDoc(doc(db, 'drive_sync_state', 'repositorio'), {
      module: 'repositorio',
      driveFileId: '1YgxzUACQqjVBifrU9_Q5F-EyFT-X36Am',
      fileName: 'Carpeta Central Google Drive',
      mimeType: 'application/vnd.google-apps.folder',
      modifiedTime: new Date().toISOString().slice(0, 64),
      lastCheckedAt: new Date().toISOString().slice(0, 64),
      validationStatus: 'ok',
      rowCount: items.length,
      updatedBy: syncedBy.slice(0, 160),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, syncPath);
  }
}

export async function fetchDriveSyncStates(): Promise<Record<string, DriveSyncState>> {
  const path = 'drive_sync_state';
  try {
    const snap = await getDocs(collection(db, path));
    const map: Record<string, DriveSyncState> = {};
    snap.forEach((d) => {
      const data = d.data() as DriveSyncState;
      map[data.module] = data;
    });
    return map;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveDriveSyncState(
  state: Omit<DriveSyncState, 'updatedAt'>
): Promise<void> {
  const path = `drive_sync_state/${state.module}`;
  try {
    await setDoc(doc(db, 'drive_sync_state', state.module), {
      module: state.module,
      driveFileId: state.driveFileId.slice(0, 160),
      fileName: state.fileName.slice(0, 240),
      mimeType: state.mimeType.slice(0, 160),
      modifiedTime: state.modifiedTime.slice(0, 64),
      lastCheckedAt: state.lastCheckedAt.slice(0, 64),
      validationStatus: state.validationStatus,
      rowCount: Math.max(0, Number(state.rowCount) || 0),
      ...(state.errorMessage ? { errorMessage: state.errorMessage.slice(0, 800) } : {}),
      updatedBy: state.updatedBy.slice(0, 160),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
