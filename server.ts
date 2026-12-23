import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import * as XLSX from 'xlsx';
import {
  createInitialDirectSyncState,
  DirectSyncModuleKey,
  DirectSyncState,
  downloadDriveFileToTemp,
  listDriveFolderFiles,
  parseWorkbookForModule,
} from './server/driveDirectSync';
import { buildStyledNominalWorkbookBuffer } from './server/styledExcelServer';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.cwd(), '.data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const DATASETS_DIR = path.resolve(DATA_DIR, 'datasets');
const AUTH_FILE = path.resolve(DATA_DIR, 'admin_auth.json');
const AUDIT_FILE = path.resolve(DATA_DIR, 'admin_audit.json');
const CONTENT_FILE = path.resolve(DATA_DIR, 'content_store.json');
const DRIVE_SYNC_FILE = path.resolve(DATA_DIR, 'drive_sync_history.json');
const STATUS_FILE = path.resolve(DATA_DIR, 'platform_status.json');
const UPLOAD_HIST_FILE = path.resolve(DATA_DIR, 'upload_history.json');
const HERO_META_FILE = path.resolve(DATA_DIR, 'hero_metadata.json');

const ADMIN_USERNAME = '71044399';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const SIR_BASE_URL = 'https://sir.diresacajamarca.gob.pe/tablero_mando/api';

interface AdminAuthRecord {
  username: string;
  salt: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
  configuredVia: 'env' | 'setup' | 'password_change';
}

interface AuditEntry {
  id: string;
  timestamp: string;
  username: string;
  action: string;
  module: string;
  details: string;
}

interface ContentItem {
  id: string;
  title: string;
  description: string;
  targetModule: 'indicadores' | 'morbilidades' | 'calidad' | 'pacientes' | 'cartilla' | 'general';
  category: 'PDF' | 'Imagen' | 'Documento' | 'Hoja de cálculo' | 'Presentación' | 'Otro';
  period: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  storedFileName?: string;
  published: boolean;
  uploadedBy: string;
  createdAt: string;
  updatedAt: string;
}

interface DriveSyncRecord {
  id: string;
  timestamp: string;
  username: string;
  folderId: string;
  filesFound: number;
  filesSynced: number;
  filesPending: number;
  status: 'COMPLETADO' | 'DESCONECTADO' | 'ERROR';
  notes: string;
}

type DataModuleKey = 'indicadores' | 'morbilidades' | 'calidad' | 'pacientes';

interface ModuleUpdateRecord {
  updatedAt: string;
  fileName: string;
  rowCount: number;
  status: 'COMPLETADO' | 'CON_OBSERVACIONES' | 'ERROR';
}

interface PlatformStatusRecord {
  lastUpdatedAt: string;
  status: 'COMPLETADO' | 'PUBLICANDO' | 'CON_OBSERVACIONES' | 'ERROR' | 'SIN_DATOS' | 'SINCRONIZANDO' | 'PENDIENTE';
  source: string;
  updatedBy: string;
  moduleUpdates?: Partial<Record<DataModuleKey, ModuleUpdateRecord>>;
}

interface AuthenticatedAdminRequest extends Request {
  adminUser?: {
    username: string;
    tokenId: string;
  };
}

function ensureDirectories(): void {
  for (const dir of [DATA_DIR, UPLOADS_DIR, DATASETS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath: string, data: unknown, compact = false): void {
  ensureDirectories();
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(
    tempPath,
    compact ? JSON.stringify(data) : JSON.stringify(data, null, 2),
    'utf-8'
  );
  fs.renameSync(tempPath, filePath);
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function bootstrapAdminFromEnvIfPresent(): void {
  ensureDirectories();
  if (fs.existsSync(AUTH_FILE)) return;
  const envPass = process.env.ADMIN_INITIAL_PASSWORD?.trim();
  if (envPass && envPass.length >= 6) {
    const salt = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    const record: AdminAuthRecord = {
      username: ADMIN_USERNAME,
      salt,
      passwordHash: hashPassword(envPass, salt),
      createdAt: now,
      updatedAt: now,
      configuredVia: 'env',
    };
    writeJsonFile(AUTH_FILE, record);
  }
}

const revokedTokens = new Set<string>();
const failedLoginAttempts = new Map<string, { count: number; resetAt: number }>();

function signAdminToken(username: string): string {
  const payload = {
    sub: username,
    jti: crypto.randomUUID(),
    iat: Date.now(),
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

function verifyAdminToken(token: string): { username: string; tokenId: string } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encodedPayload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(encodedPayload)
      .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const decoded = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf-8')) as {
      sub?: string;
      jti?: string;
      exp?: number;
    };

    if (
      decoded.sub !== ADMIN_USERNAME ||
      !decoded.jti ||
      !decoded.exp ||
      Date.now() > decoded.exp ||
      revokedTokens.has(decoded.jti)
    ) {
      return null;
    }

    return { username: decoded.sub, tokenId: decoded.jti };
  } catch {
    return null;
  }
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim();
}

function requireAdminAuth(
  req: AuthenticatedAdminRequest,
  res: Response,
  next: NextFunction
): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Acceso administrativo requerido. Inicie sesión como administrador.' });
    return;
  }
  const verified = verifyAdminToken(token);
  if (!verified) {
    res.status(403).json({ error: 'Sesión administrativa inválida o expirada.' });
    return;
  }
  req.adminUser = verified;
  next();
}

function appendAudit(username: string, action: string, module: string, details: string): AuditEntry {
  const entries = readJsonFile<AuditEntry[]>(AUDIT_FILE, []);
  const entry: AuditEntry = {
    id: `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    timestamp: new Date().toISOString(),
    username,
    action: action.slice(0, 80),
    module: module.slice(0, 60),
    details: details.slice(0, 400),
  };
  const updated = [entry, ...entries].slice(0, 500);
  writeJsonFile(AUDIT_FILE, updated);
  return entry;
}

function updatePlatformStatus(
  source: string,
  updatedBy: string,
  status: PlatformStatusRecord['status'] = 'COMPLETADO',
  moduleUpdate?: { module: DataModuleKey; fileName: string; rowCount: number; status: ModuleUpdateRecord['status'] }
): PlatformStatusRecord {
  const prev = readJsonFile<PlatformStatusRecord>(STATUS_FILE, {
    lastUpdatedAt: '',
    status: 'SIN_DATOS',
    source: 'Sin información publicada',
    updatedBy: 'Sistema RIS San Ignacio',
    moduleUpdates: {},
  });
  const now = new Date().toISOString();
  const nextUpdates: Partial<Record<DataModuleKey, ModuleUpdateRecord>> = {
    ...(prev.moduleUpdates || {}),
  };
  if (moduleUpdate) {
    nextUpdates[moduleUpdate.module] = {
      updatedAt: now,
      fileName: moduleUpdate.fileName.slice(0, 200),
      rowCount: moduleUpdate.rowCount,
      status: moduleUpdate.status,
    };
  }
  const next: PlatformStatusRecord = {
    lastUpdatedAt: status === 'PUBLICANDO' ? prev.lastUpdatedAt || now : now,
    status,
    source: source.slice(0, 140),
    updatedBy: updatedBy.slice(0, 120),
    moduleUpdates: nextUpdates,
  };
  writeJsonFile(STATUS_FILE, next);
  return next;
}

// Fast in-memory cache for published datasets (invalidated on commit/publish)
const datasetCache = new Map<string, { manifest: Record<string, unknown> | null; rows: Record<string, unknown>[] }>();
const batchPublishSessions = new Map<
  string,
  {
    module: DataModuleKey;
    fileName: string;
    fileHash: string;
    period: string;
    rowCount: number;
    duplicateCount: number;
    errorCount: number;
    establishmentCount: number;
    microredCount: number;
    columnHeaders: string[];
    summary: Record<string, unknown>;
    validationNotes: string;
    publicRows: Record<string, unknown>[];
    nominalRows: Record<string, unknown>[];
    createdAt: number;
    username: string;
  }
>();

// Simple TTL cache for SIR DIRESA Cajamarca proxy
const sirCache = new Map<string, { expiresAt: number; data: unknown }>();
const SIR_CACHE_TTL_MS = 120_000;

async function fetchSirUpstream(
  endpointPath: string,
  allowedParams: Record<string, string | undefined>
): Promise<unknown> {
  const params = new URLSearchParams();
  for (const [key, val] of Object.entries(allowedParams)) {
    if (val !== undefined && val !== '') {
      params.set(key, String(val).slice(0, 120));
    }
  }
  const queryString = params.toString();
  const cacheKey = `${endpointPath}?${queryString}`;
  const cached = sirCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const targetUrl = `${SIR_BASE_URL}/${endpointPath}${queryString ? `?${queryString}` : ''}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const upstreamRes = await fetch(targetUrl, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!upstreamRes.ok) {
      throw new Error(`SIR DIRESA respondió con estado HTTP ${upstreamRes.status}`);
    }
    const json = (await upstreamRes.json()) as unknown;
    sirCache.set(cacheKey, { expiresAt: Date.now() + SIR_CACHE_TTL_MS, data: json });
    return json;
  } finally {
    clearTimeout(timer);
  }
}

const ALLOWED_UPLOAD_MIME_EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-excel': '.xls',
  'text/csv': '.csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.ms-powerpoint': '.ppt',
};

async function startServer(): Promise<void> {
  ensureDirectories();
  bootstrapAdminFromEnvIfPresent();

  const app = express();
  app.use(express.json({ limit: '50mb' }));

  // --- Admin Auth Endpoints ---
  app.get('/api/admin/status', (req: Request, res: Response) => {
    const authRecord = readJsonFile<AdminAuthRecord | null>(AUTH_FILE, null);
    const token = extractBearerToken(req);
    const verified = token ? verifyAdminToken(token) : null;
    res.json({
      initialized: Boolean(authRecord),
      authenticated: Boolean(verified),
      username: verified ? verified.username : null,
      expectedUsername: ADMIN_USERNAME,
      lastPasswordUpdate: authRecord?.updatedAt || null,
    });
  });

  app.post('/api/admin/setup', (req: Request, res: Response) => {
    const existing = readJsonFile<AdminAuthRecord | null>(AUTH_FILE, null);
    if (existing) {
      res.status(409).json({
        error: 'La cuenta administrativa ya fue inicializada. Utilice sus credenciales para ingresar.',
      });
      return;
    }

    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (username !== ADMIN_USERNAME) {
      res.status(400).json({ error: 'El usuario administrador autorizado debe ser 71044399.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({
        error: 'La contraseña administrativa inicial debe tener al menos 8 caracteres.',
      });
      return;
    }

    const salt = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    const record: AdminAuthRecord = {
      username: ADMIN_USERNAME,
      salt,
      passwordHash: hashPassword(password, salt),
      createdAt: now,
      updatedAt: now,
      configuredVia: 'setup',
    };
    writeJsonFile(AUTH_FILE, record);
    const token = signAdminToken(ADMIN_USERNAME);
    appendAudit(ADMIN_USERNAME, 'SETUP_ADMIN', 'admin', 'Configuración inicial segura de contraseña administrativa.');

    res.status(201).json({
      authenticated: true,
      username: ADMIN_USERNAME,
      token,
      message: 'Contraseña administrativa configurada con hash seguro.',
    });
  });

  app.post('/api/admin/login', (req: Request, res: Response) => {
    const clientKey = req.ip || 'local';
    const attemptState = failedLoginAttempts.get(clientKey);
    if (attemptState && attemptState.resetAt > Date.now() && attemptState.count >= 5) {
      res.status(429).json({
        error: 'Demasiados intentos fallidos. Espere 10 minutos antes de intentar nuevamente.',
      });
      return;
    }

    const authRecord = readJsonFile<AdminAuthRecord | null>(AUTH_FILE, null);
    if (!authRecord) {
      res.status(400).json({
        error: 'La contraseña administrativa inicial aún no ha sido configurada.',
      });
      return;
    }

    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    const valid =
      username === ADMIN_USERNAME &&
      password.length > 0 &&
      verifyPassword(password, authRecord.salt, authRecord.passwordHash);

    if (!valid) {
      const currentCount =
        attemptState && attemptState.resetAt > Date.now() ? attemptState.count + 1 : 1;
      failedLoginAttempts.set(clientKey, {
        count: currentCount,
        resetAt: Date.now() + 10 * 60 * 1000,
      });
      appendAudit(
        username || 'desconocido',
        'LOGIN_FALLIDO',
        'admin',
        'Intento de acceso administrativo rechazado.'
      );
      res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
      return;
    }

    failedLoginAttempts.delete(clientKey);
    const token = signAdminToken(ADMIN_USERNAME);
    appendAudit(ADMIN_USERNAME, 'LOGIN_ADMIN', 'admin', 'Inicio de sesión administrativo verificado.');

    res.json({
      authenticated: true,
      username: ADMIN_USERNAME,
      token,
    });
  });

  app.post('/api/admin/change-password', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const authRecord = readJsonFile<AdminAuthRecord | null>(AUTH_FILE, null);

    if (!authRecord || !verifyPassword(currentPassword, authRecord.salt, authRecord.passwordHash)) {
      res.status(401).json({ error: 'La contraseña actual no es correcta.' });
      return;
    }
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'La nueva contraseña debe tener al menos 8 caracteres.' });
      return;
    }

    const salt = crypto.randomBytes(32).toString('hex');
    const updated: AdminAuthRecord = {
      ...authRecord,
      salt,
      passwordHash: hashPassword(newPassword, salt),
      updatedAt: new Date().toISOString(),
      configuredVia: 'password_change',
    };
    writeJsonFile(AUTH_FILE, updated);

    if (req.adminUser?.tokenId) {
      revokedTokens.add(req.adminUser.tokenId);
    }
    const newToken = signAdminToken(ADMIN_USERNAME);
    appendAudit(ADMIN_USERNAME, 'CAMBIO_CONTRASENA', 'admin', 'Contraseña administrativa actualizada.');

    res.json({
      authenticated: true,
      username: ADMIN_USERNAME,
      token: newToken,
      message: 'Contraseña actualizada correctamente.',
    });
  });

  app.post('/api/admin/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const verified = token ? verifyAdminToken(token) : null;
    if (verified) {
      revokedTokens.add(verified.tokenId);
      appendAudit(verified.username, 'LOGOUT_ADMIN', 'admin', 'Cierre de sesión administrativo.');
    }
    res.json({ authenticated: false });
  });

  app.get('/api/admin/audit', requireAdminAuth, (_req: AuthenticatedAdminRequest, res: Response) => {
    const entries = readJsonFile<AuditEntry[]>(AUDIT_FILE, []);
    res.json({ entries });
  });

  app.post('/api/admin/audit', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const action = String(req.body?.action || 'ACCION_ADMIN').trim();
    const moduleName = String(req.body?.module || 'admin').trim();
    const details = String(req.body?.details || '').trim();
    const entry = appendAudit(req.adminUser!.username, action, moduleName, details);
    res.status(201).json({ entry });
  });

  // --- Platform Status, Hero Image & Content Management ---
  app.get('/api/platform/status', (_req: Request, res: Response) => {
    const status = readJsonFile<PlatformStatusRecord>(STATUS_FILE, {
      lastUpdatedAt: '',
      status: 'SIN_DATOS',
      source: 'Sin información publicada',
      updatedBy: 'Sistema RIS San Ignacio',
      moduleUpdates: {},
    });
    const content = readJsonFile<ContentItem[]>(CONTENT_FILE, []);
    const driveHistory = readJsonFile<DriveSyncRecord[]>(DRIVE_SYNC_FILE, []);
    const heroMeta = readJsonFile<{ storedFileName?: string; updatedAt?: string } | null>(
      HERO_META_FILE,
      null
    );
    const heroExists =
      heroMeta?.storedFileName &&
      fs.existsSync(path.resolve(UPLOADS_DIR, path.basename(heroMeta.storedFileName)));
    res.json({
      status,
      publishedDocumentsCount: content.filter((c) => c.published).length,
      lastDriveSync: driveHistory[0] || null,
      heroImageUrl: heroExists
        ? `/api/platform/hero-image?v=${encodeURIComponent(heroMeta?.updatedAt || '1')}`
        : null,
    });
  });

  app.post('/api/admin/publish-status', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const status = (req.body?.status || 'PUBLICANDO') as PlatformStatusRecord['status'];
    const source = String(req.body?.source || 'Publicación administrativa').trim();
    const errorMessage = String(req.body?.errorMessage || '').trim();
    const fileName = String(req.body?.fileName || '').trim();
    const moduleName = String(req.body?.module || '') as DataModuleKey;

    if (status === 'ERROR' && fileName && ['indicadores', 'morbilidades', 'calidad', 'pacientes'].includes(moduleName)) {
      const now = new Date().toISOString();
      const hist = readJsonFile<Record<string, unknown>[]>(UPLOAD_HIST_FILE, []);
      const errEntry = {
        historyId: `hist_err_${Date.now()}`,
        module: moduleName,
        versionId: `err_${Date.now()}`,
        fileName: fileName.slice(0, 240),
        rowCount: 0,
        duplicateCount: 0,
        errorCount: 1,
        status: 'Error de publicación',
        period: now.slice(0, 7),
        validationNotes: errorMessage.slice(0, 400),
        errorMessage: errorMessage.slice(0, 400),
        uploadedByUid: req.adminUser!.username,
        uploadedByName: `Administrador (${req.adminUser!.username})`,
        uploadedAt: now,
      };
      writeJsonFile(UPLOAD_HIST_FILE, [errEntry, ...hist].slice(0, 150));
    }

    const updated = updatePlatformStatus(source, req.adminUser!.username, status);
    res.json({ status: updated });
  });

  app.get('/api/platform/hero-image', (_req: Request, res: Response) => {
    const heroMeta = readJsonFile<{ storedFileName?: string; mimeType?: string } | null>(
      HERO_META_FILE,
      null
    );
    if (!heroMeta?.storedFileName) {
      res.status(404).json({ error: 'Imagen principal aún no sincronizada.' });
      return;
    }
    const safeFilePath = path.resolve(UPLOADS_DIR, path.basename(heroMeta.storedFileName));
    if (!safeFilePath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(safeFilePath)) {
      res.status(404).json({ error: 'Archivo de imagen principal no encontrado.' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-cache');
    res.type(heroMeta.mimeType || 'image/jpeg');
    res.sendFile(safeFilePath);
  });

  app.post('/api/admin/hero-image', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const fileName = String(req.body?.fileName || 'portada_drive.jpg').trim().slice(0, 200);
    const mimeType = String(req.body?.mimeType || 'image/jpeg').trim().toLowerCase();
    const base64Data = typeof req.body?.base64Data === 'string' ? req.body.base64Data : '';
    const driveFileId = String(req.body?.driveFileId || '').trim().slice(0, 140);

    const allowedImageExts: Record<string, string> = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/jpg': '.jpg',
      'image/webp': '.webp',
    };
    const ext = allowedImageExts[mimeType] || (/\.(png|jpe?g|webp)$/i.exec(fileName)?.[0]?.toLowerCase() || '');
    if (!ext || !base64Data) {
      res.status(400).json({ error: 'Se requiere una imagen válida (PNG, JPG o WEBP) en base64.' });
      return;
    }

    const buf = Buffer.from(base64Data, 'base64');
    if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
      res.status(413).json({ error: 'La imagen debe pesar menos de 10 MB.' });
      return;
    }

    const storedFileName = `hero_panel${ext}`;
    const safeTarget = path.resolve(UPLOADS_DIR, path.basename(storedFileName));
    if (!safeTarget.startsWith(UPLOADS_DIR + path.sep)) {
      res.status(400).json({ error: 'Ruta de destino inválida.' });
      return;
    }
    fs.writeFileSync(safeTarget, buf);

    const now = new Date().toISOString();
    writeJsonFile(HERO_META_FILE, {
      storedFileName,
      mimeType,
      fileName,
      driveFileId,
      updatedAt: now,
      updatedBy: req.adminUser!.username,
    });
    updatePlatformStatus(`Imagen principal Drive: ${fileName}`, req.adminUser!.username);
    appendAudit(
      req.adminUser!.username,
      'ACTUALIZAR_PORTADA_DRIVE',
      'inicio',
      `Imagen de portada actualizada desde Google Drive: "${fileName}".`
    );

    res.status(201).json({
      heroImageUrl: `/api/platform/hero-image?v=${encodeURIComponent(now)}`,
      fileName,
      updatedAt: now,
    });
  });

  app.get('/api/content', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const isAdmin = Boolean(token && verifyAdminToken(token));
    const items = readJsonFile<ContentItem[]>(CONTENT_FILE, []);
    const visible = isAdmin ? items : items.filter((item) => item.published);
    res.json({ items: visible });
  });

  app.post('/api/content', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const title = String(req.body?.title || '').trim().slice(0, 200);
    const description = String(req.body?.description || '').trim().slice(0, 600);
    const targetModule = String(req.body?.targetModule || 'general') as ContentItem['targetModule'];
    const category = String(req.body?.category || 'Otro') as ContentItem['category'];
    const period = String(req.body?.period || new Date().toISOString().slice(0, 7)).slice(0, 32);
    const fileName = String(req.body?.fileName || 'documento').trim().slice(0, 200);
    const mimeType = String(req.body?.mimeType || 'application/octet-stream').trim().slice(0, 140);
    const published = req.body?.published !== false;
    const base64Data = typeof req.body?.base64Data === 'string' ? req.body.base64Data : '';

    if (!title || !fileName) {
      res.status(400).json({ error: 'Título y nombre de archivo son obligatorios.' });
      return;
    }

    const id = `doc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    let storedFileName: string | undefined;
    let sizeBytes = Number(req.body?.sizeBytes || 0);

    if (base64Data) {
      const extFromMime = ALLOWED_UPLOAD_MIME_EXT[mimeType.toLowerCase()];
      const rawExt = path.extname(fileName).toLowerCase();
      const allowedExts = new Set(Object.values(ALLOWED_UPLOAD_MIME_EXT));
      const safeExt = extFromMime || (allowedExts.has(rawExt) ? rawExt : '');
      if (!safeExt) {
        res.status(400).json({
          error: 'Formato de archivo no permitido. Use PDF, Excel (.xlsx/.xls/.csv), Word (.docx/.doc), PowerPoint o imágenes PNG/JPG/WEBP.',
        });
        return;
      }

      const buf = Buffer.from(base64Data, 'base64');
      if (buf.length > 12 * 1024 * 1024) {
        res.status(413).json({ error: 'El archivo excede el límite máximo de 12 MB.' });
        return;
      }
      storedFileName = `${id}${safeExt}`;
      fs.writeFileSync(path.join(UPLOADS_DIR, storedFileName), buf);
      sizeBytes = buf.length;
    }

    const now = new Date().toISOString();
    const item: ContentItem = {
      id,
      title,
      description,
      targetModule,
      category,
      period,
      fileName,
      mimeType,
      sizeBytes,
      storedFileName,
      published,
      uploadedBy: req.adminUser!.username,
      createdAt: now,
      updatedAt: now,
    };

    const existing = readJsonFile<ContentItem[]>(CONTENT_FILE, []);
    writeJsonFile(CONTENT_FILE, [item, ...existing]);
    updatePlatformStatus(`Carga manual: ${fileName}`, req.adminUser!.username);
    appendAudit(
      req.adminUser!.username,
      'CARGA_CONTENIDO',
      targetModule,
      `Archivo "${fileName}" (${category}, periodo ${period}) ${published ? 'publicado' : 'guardado en borrador'}.`
    );

    res.status(201).json({ item });
  });

  app.patch('/api/content/:id', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const items = readJsonFile<ContentItem[]>(CONTENT_FILE, []);
    const idx = items.findIndex((c) => c.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Documento no encontrado.' });
      return;
    }

    const current = items[idx];
    const updated: ContentItem = {
      ...current,
      title: typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 200) : current.title,
      description:
        typeof req.body?.description === 'string'
          ? req.body.description.trim().slice(0, 600)
          : current.description,
      targetModule: req.body?.targetModule || current.targetModule,
      period: typeof req.body?.period === 'string' ? req.body.period.slice(0, 32) : current.period,
      published: typeof req.body?.published === 'boolean' ? req.body.published : current.published,
      updatedAt: new Date().toISOString(),
    };
    items[idx] = updated;
    writeJsonFile(CONTENT_FILE, items);
    updatePlatformStatus(`Actualización de contenido: ${updated.title}`, req.adminUser!.username);
    appendAudit(
      req.adminUser!.username,
      'ACTUALIZAR_CONTENIDO',
      updated.targetModule,
      `Actualizado "${updated.title}" (Publicado: ${updated.published ? 'Sí' : 'No'}).`
    );
    res.json({ item: updated });
  });

  app.delete('/api/content/:id', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const items = readJsonFile<ContentItem[]>(CONTENT_FILE, []);
    const target = items.find((c) => c.id === id);
    if (!target) {
      res.status(404).json({ error: 'Documento no encontrado.' });
      return;
    }

    if (target.storedFileName) {
      const filePath = path.resolve(UPLOADS_DIR, path.basename(target.storedFileName));
      if (filePath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    }

    const remaining = items.filter((c) => c.id !== id);
    writeJsonFile(CONTENT_FILE, remaining);
    updatePlatformStatus('Eliminación de documento', req.adminUser!.username);
    appendAudit(
      req.adminUser!.username,
      'ELIMINAR_CONTENIDO',
      target.targetModule,
      `Eliminado documento "${target.title}" (${target.fileName}).`
    );
    res.json({ deleted: true });
  });

  app.get('/api/content/file/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const items = readJsonFile<ContentItem[]>(CONTENT_FILE, []);
    const target = items.find((c) => c.id === id);
    if (!target || !target.storedFileName) {
      res.status(404).json({ error: 'Archivo no disponible.' });
      return;
    }

    if (!target.published) {
      const token = extractBearerToken(req);
      if (!token || !verifyAdminToken(token)) {
        res.status(403).json({ error: 'Documento no publicado.' });
        return;
      }
    }

    const safeFilePath = path.resolve(UPLOADS_DIR, path.basename(target.storedFileName));
    if (!safeFilePath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(safeFilePath)) {
      res.status(404).json({ error: 'Archivo físico no encontrado.' });
      return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    const inlineAllowed =
      target.mimeType === 'application/pdf' || target.mimeType.startsWith('image/');
    res.setHeader(
      'Content-Disposition',
      `${inlineAllowed ? 'inline' : 'attachment'}; filename="${encodeURIComponent(target.fileName)}"`
    );
    res.type(target.mimeType || 'application/octet-stream');
    res.sendFile(safeFilePath);
  });

  // --- Admin Drive Sync Tracking ---
  app.get('/api/admin/drive-sync-history', requireAdminAuth, (_req: AuthenticatedAdminRequest, res: Response) => {
    const history = readJsonFile<DriveSyncRecord[]>(DRIVE_SYNC_FILE, []);
    res.json({ history });
  });

  app.post('/api/admin/drive-sync-history', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const record: DriveSyncRecord = {
      id: `drv_${Date.now()}`,
      timestamp: new Date().toISOString(),
      username: req.adminUser!.username,
      folderId: String(req.body?.folderId || '1YgxzUACQqjVBifrU9_Q5F-EyFT-X36Am').slice(0, 128),
      filesFound: Number(req.body?.filesFound || 0),
      filesSynced: Number(req.body?.filesSynced || 0),
      filesPending: Number(req.body?.filesPending || 0),
      status: req.body?.status || 'COMPLETADO',
      notes: String(req.body?.notes || '').slice(0, 300),
    };
    const existing = readJsonFile<DriveSyncRecord[]>(DRIVE_SYNC_FILE, []);
    writeJsonFile(DRIVE_SYNC_FILE, [record, ...existing].slice(0, 100));
    if (record.status === 'COMPLETADO') {
      updatePlatformStatus('Sincronización Google Drive', req.adminUser!.username);
    }
    appendAudit(
      req.adminUser!.username,
      `DRIVE_${record.status}`,
      'drive',
      `${record.notes || `Archivos encontrados: ${record.filesFound}, sincronizados: ${record.filesSynced}`}`
    );
    res.status(201).json({ record });
  });

  // --- Helper: Persist finalized module dataset atomically + invalidate cache ---
  function commitPublishedModuleDataset(params: {
    moduleName: DataModuleKey;
    fileName: string;
    fileHash?: string;
    rowCount: number;
    duplicateCount: number;
    errorCount: number;
    establishmentCount: number;
    microredCount: number;
    columnHeaders: string[];
    publicRows: Record<string, unknown>[];
    nominalRows: Record<string, unknown>[];
    summary: Record<string, unknown>;
    period: string;
    validationNotes: string;
    username: string;
    force?: boolean;
  }): { manifest: Record<string, unknown>; historyEntry: Record<string, unknown>; deduplicated: boolean } {
    const {
      moduleName,
      fileName,
      fileHash,
      rowCount,
      duplicateCount,
      errorCount,
      establishmentCount,
      microredCount,
      columnHeaders,
      publicRows,
      nominalRows,
      summary,
      period,
      validationNotes,
      username,
      force,
    } = params;

    const publicModuleKey =
      moduleName === 'pacientes'
        ? 'pacientes_resumen'
        : moduleName === 'calidad'
        ? 'calidad_resumen'
        : moduleName;

    const publicCacheKey = `public_${publicModuleKey}`;
    const existingPublic =
      datasetCache.get(publicCacheKey) ||
      readJsonFile<{ manifest: Record<string, unknown> | null; rows: Record<string, unknown>[] } | null>(
        path.join(DATASETS_DIR, `public_${publicModuleKey}.json`),
        null
      );

    const existingSummary = (existingPublic?.manifest?.summary || {}) as Record<string, unknown>;
    const needsSchemaUpgrade =
      moduleName === 'pacientes' && Number(existingSummary.schemaVersion || 1) < 2;

    // Idempotent skip if exact fileHash + module + period already published with current schema
    if (
      !force &&
      !needsSchemaUpgrade &&
      fileHash &&
      existingPublic?.manifest &&
      existingPublic.manifest.fileHash === fileHash &&
      existingPublic.manifest.period === period
    ) {
      const hist = readJsonFile<Record<string, unknown>[]>(UPLOAD_HIST_FILE, []);
      return {
        manifest: existingPublic.manifest,
        historyEntry: hist[0] || {
          historyId: `hist_dedup_${Date.now()}`,
          module: moduleName,
          fileName,
          rowCount,
          status: errorCount > 0 ? 'Publicado con observaciones' : 'Publicado correctamente',
          uploadedAt: new Date().toISOString(),
        },
        deduplicated: true,
      };
    }

    const versionId = `${moduleName}_${Date.now()}`;
    const now = new Date().toISOString();
    const hasObs = errorCount > 0 || duplicateCount > 0;
    const outcomeStatus = errorCount > 0 ? 'CON_OBSERVACIONES' : 'COMPLETADO';
    const historyOutcome =
      errorCount > 0 ? 'Publicado con observaciones' : 'Publicado correctamente';

    const manifest: Record<string, unknown> = {
      module: publicModuleKey,
      versionId,
      isDemo: false,
      fileName: fileName.slice(0, 240),
      fileHash: fileHash || '',
      rowCount,
      duplicateCount,
      errorCount,
      establishmentCount,
      microredCount,
      summary,
      period: period.slice(0, 32),
      updatedBy: `Admin ${username}`,
      updatedAt: now,
    };

    const publicPayload = { manifest, rows: publicRows };
    writeJsonFile(path.join(DATASETS_DIR, `public_${publicModuleKey}.json`), publicPayload, true);
    datasetCache.set(publicCacheKey, publicPayload);

    if (moduleName === 'pacientes' || moduleName === 'calidad') {
      const nominalCacheKey = `nominal_${moduleName}`;
      const nominalPayload = {
        manifest: {
          module: moduleName,
          versionId,
          isDemo: false,
          fileName: manifest.fileName,
          fileHash: fileHash || '',
          rowCount,
          columnHeaders,
          period: manifest.period,
          updatedBy: manifest.updatedBy,
          updatedAt: now,
        },
        rows: nominalRows,
      };
      writeJsonFile(path.join(DATASETS_DIR, `nominal_${moduleName}.json`), nominalPayload, true);
      datasetCache.set(nominalCacheKey, nominalPayload);
    }

    const hist = readJsonFile<Record<string, unknown>[]>(UPLOAD_HIST_FILE, []);
    const histEntry = {
      historyId: `hist_${versionId}`,
      module: moduleName,
      versionId,
      fileName: manifest.fileName,
      fileHash: fileHash || '',
      rowCount,
      duplicateCount,
      errorCount,
      status: historyOutcome,
      period: manifest.period,
      validationNotes: validationNotes.slice(0, 600),
      uploadedByUid: username,
      uploadedByName: `Administrador (${username})`,
      uploadedAt: now,
    };
    writeJsonFile(UPLOAD_HIST_FILE, [histEntry, ...hist].slice(0, 150));

    updatePlatformStatus(
      `${moduleName}: ${fileName}`,
      username,
      outcomeStatus,
      {
        module: moduleName,
        fileName: String(manifest.fileName),
        rowCount,
        status: outcomeStatus,
      }
    );

    appendAudit(
      username,
      'PUBLICAR_DATASET',
      moduleName,
      `Archivo "${fileName}" (${rowCount} filas${hasObs ? `, ${duplicateCount} dup., ${errorCount} obs.` : ''}) → ${historyOutcome}.`
    );

    return { manifest, historyEntry: histEntry, deduplicated: false };
  }

  // --- Batched / Incremental Dataset Upload (Fast & Progress-Tracked) ---
  app.post('/api/admin/datasets/:module/session', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const moduleName = String(req.params.module || '') as DataModuleKey;
    if (!['indicadores', 'morbilidades', 'calidad', 'pacientes'].includes(moduleName)) {
      res.status(400).json({ error: 'Módulo no válido.' });
      return;
    }

    const sessionId = `pub_${moduleName}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const fileName = String(req.body?.fileName || 'archivo.xlsx').slice(0, 240);
    const fileHash = String(req.body?.fileHash || '').slice(0, 128);
    const period = String(req.body?.period || new Date().toISOString().slice(0, 7)).slice(0, 32);

    // Quick check if identical fileHash already published for this module & period
    const publicModuleKey =
      moduleName === 'pacientes'
        ? 'pacientes_resumen'
        : moduleName === 'calidad'
        ? 'calidad_resumen'
        : moduleName;
    const existingPublic =
      datasetCache.get(`public_${publicModuleKey}`) ||
      readJsonFile<{ manifest: Record<string, unknown> | null; rows: Record<string, unknown>[] } | null>(
        path.join(DATASETS_DIR, `public_${publicModuleKey}.json`),
        null
      );

    if (
      !req.body?.force &&
      fileHash &&
      existingPublic?.manifest?.fileHash === fileHash &&
      existingPublic?.manifest?.period === period
    ) {
      updatePlatformStatus(
        `${moduleName}: ${fileName}`,
        req.adminUser!.username,
        'COMPLETADO',
        {
          module: moduleName,
          fileName,
          rowCount: Number(existingPublic.manifest.rowCount || 0),
          status: 'COMPLETADO',
        }
      );
      res.json({
        sessionId,
        alreadyPublished: true,
        manifest: existingPublic.manifest,
      });
      return;
    }

    batchPublishSessions.set(sessionId, {
      module: moduleName,
      fileName,
      fileHash,
      period,
      rowCount: Number(req.body?.rowCount || 0),
      duplicateCount: Number(req.body?.duplicateCount || 0),
      errorCount: Number(req.body?.errorCount || 0),
      establishmentCount: Number(req.body?.establishmentCount || 0),
      microredCount: Number(req.body?.microredCount || 0),
      columnHeaders: Array.isArray(req.body?.columnHeaders) ? req.body.columnHeaders : [],
      summary: (req.body?.summary as Record<string, unknown>) || {},
      validationNotes: String(req.body?.validationNotes || ''),
      publicRows: Array.isArray(req.body?.publicRows) ? req.body.publicRows : [],
      nominalRows: [],
      createdAt: Date.now(),
      username: req.adminUser!.username,
    });

    updatePlatformStatus(`Publicando ${moduleName}: ${fileName}`, req.adminUser!.username, 'PUBLICANDO');
    res.status(201).json({ sessionId, alreadyPublished: false });
  });

  app.post('/api/admin/datasets/:module/batch', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const sessionId = String(req.body?.sessionId || '');
    const session = batchPublishSessions.get(sessionId);
    if (!session || session.username !== req.adminUser!.username) {
      res.status(404).json({ error: 'Sesión de publicación expirada o inválida.' });
      return;
    }
    if (Array.isArray(req.body?.publicRowsChunk)) {
      session.publicRows.push(...req.body.publicRowsChunk);
    }
    if (Array.isArray(req.body?.nominalRowsChunk)) {
      session.nominalRows.push(...req.body.nominalRowsChunk);
    }
    res.json({
      receivedPublic: session.publicRows.length,
      receivedNominal: session.nominalRows.length,
    });
  });

  app.post('/api/admin/datasets/:module/commit', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const sessionId = String(req.body?.sessionId || '');
    const session = batchPublishSessions.get(sessionId);
    if (!session || session.username !== req.adminUser!.username) {
      res.status(404).json({ error: 'Sesión de publicación no encontrada.' });
      return;
    }
    batchPublishSessions.delete(sessionId);

    const committed = commitPublishedModuleDataset({
      moduleName: session.module,
      fileName: session.fileName,
      fileHash: session.fileHash,
      rowCount: session.rowCount,
      duplicateCount: session.duplicateCount,
      errorCount: session.errorCount,
      establishmentCount: session.establishmentCount,
      microredCount: session.microredCount,
      columnHeaders: session.columnHeaders,
      publicRows: session.publicRows,
      nominalRows: session.nominalRows,
      summary: session.summary,
      period: session.period,
      validationNotes: session.validationNotes,
      username: req.adminUser!.username,
      force: true,
    });

    res.status(201).json(committed);
  });

  // --- Single-shot Server-side Module Datasets (Fast fallback / small-medium files) ---
  app.post('/api/admin/datasets/:module', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const moduleName = String(req.params.module || '') as DataModuleKey;
    if (!['indicadores', 'morbilidades', 'calidad', 'pacientes'].includes(moduleName)) {
      res.status(400).json({ error: 'Módulo no válido.' });
      return;
    }

    const result = commitPublishedModuleDataset({
      moduleName,
      fileName: String(req.body?.fileName || 'archivo.xlsx'),
      fileHash: String(req.body?.fileHash || ''),
      rowCount: Number(req.body?.rowCount || 0),
      duplicateCount: Number(req.body?.duplicateCount || 0),
      errorCount: Number(req.body?.errorCount || 0),
      establishmentCount: Number(req.body?.establishmentCount || 0),
      microredCount: Number(req.body?.microredCount || 0),
      columnHeaders: Array.isArray(req.body?.columnHeaders) ? req.body.columnHeaders : [],
      publicRows: Array.isArray(req.body?.publicRows) ? req.body.publicRows : [],
      nominalRows: Array.isArray(req.body?.nominalRows) ? req.body.nominalRows : [],
      summary: (req.body?.summary as Record<string, unknown>) || {},
      period: String(req.body?.period || new Date().toISOString().slice(0, 7)),
      validationNotes: String(req.body?.validationNotes || ''),
      username: req.adminUser!.username,
      force: Boolean(req.body?.force),
    });

    res.status(201).json(result);
  });

  app.get('/api/admin/upload-history', requireAdminAuth, (_req: AuthenticatedAdminRequest, res: Response) => {
    const history = readJsonFile<Record<string, unknown>[]>(UPLOAD_HIST_FILE, []);
    res.json({ history });
  });

  app.get('/api/datasets/public', (_req: Request, res: Response) => {
    const keys = ['morbilidades', 'indicadores', 'calidad_resumen', 'pacientes_resumen'];
    const manifests: Record<string, unknown> = {};
    for (const k of keys) {
      const cached = datasetCache.get(`public_${k}`);
      const payload =
        cached ||
        readJsonFile<{ manifest?: Record<string, unknown> | null; rows: Record<string, unknown>[] } | null>(
          path.join(DATASETS_DIR, `public_${k}.json`),
          null
        );
      if (payload?.manifest) {
        if (!cached) {
          datasetCache.set(`public_${k}`, {
            manifest: payload.manifest,
            rows: Array.isArray(payload.rows) ? payload.rows : [],
          });
        }
        manifests[k] = payload.manifest;
      }
    }
    res.json({ manifests });
  });

  function readCachedDataset(
    cacheKey: string,
    fileName: string
  ): { manifest: Record<string, unknown> | null; rows: Record<string, unknown>[] } {
    const cached = datasetCache.get(cacheKey);
    if (cached) return cached;
    const loaded = readJsonFile<{
      manifest: Record<string, unknown> | null;
      rows: Record<string, unknown>[];
    } | null>(path.join(DATASETS_DIR, fileName), null);
    const normalized = {
      manifest: loaded?.manifest || null,
      rows: Array.isArray(loaded?.rows) ? loaded!.rows : [],
    };
    if (normalized.manifest) {
      datasetCache.set(cacheKey, normalized);
    }
    return normalized;
  }

  function applyServerPaginationAndFilter(
    rows: Record<string, unknown>[],
    req: Request
  ): { rows: Record<string, unknown>[]; total: number; page: number; totalPages: number } {
    const search = String(req.query.search || '').trim().toLowerCase();
    const microred = String(req.query.microred || '').trim().toLowerCase();
    const pageParam = Number(req.query.page || 0);
    const limitParam = Number(req.query.limit || 0);

    let filtered = rows;
    if (microred && microred !== 'todas' && microred !== 'todos') {
      filtered = filtered.filter((r) =>
        String(r.microred || r.Microred || r.MICRORED || '')
          .toLowerCase()
          .includes(microred)
      );
    }
    if (search) {
      filtered = filtered.filter((r) =>
        Object.values(r).some((v) => String(v ?? '').toLowerCase().includes(search))
      );
    }

    const total = filtered.length;
    if (pageParam > 0 && limitParam > 0) {
      const safeLimit = Math.min(200, Math.max(10, limitParam));
      const totalPages = Math.max(1, Math.ceil(total / safeLimit));
      const safePage = Math.min(totalPages, Math.max(1, pageParam));
      const start = (safePage - 1) * safeLimit;
      return {
        rows: filtered.slice(start, start + safeLimit),
        total,
        page: safePage,
        totalPages,
      };
    }

    return { rows: filtered, total, page: 1, totalPages: 1 };
  }

  // =========================================================================
  // DIRECT GOOGLE DRIVE SYNC (Public shared folder or Bearer OAuth token)
  // =========================================================================
  const DEFAULT_DRIVE_FOLDER_ID = '1YgxzUACQqjVBifrU9_Q5F-EyFT-X36Am';
  let directSyncState: DirectSyncState = createInitialDirectSyncState(DEFAULT_DRIVE_FOLDER_ID);

  app.get('/api/admin/drive/direct-sync/status', (_req: Request, res: Response) => {
    res.json(directSyncState);
  });

  app.post('/api/admin/drive/direct-sync', requireAdminAuth, async (req: AuthenticatedAdminRequest, res: Response) => {
    if (directSyncState.running) {
      res.status(409).json({
        error: 'Ya hay una sincronización directa en curso.',
        state: directSyncState,
      });
      return;
    }

    const folderId = String(req.body?.folderId || DEFAULT_DRIVE_FOLDER_ID)
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 128);
    const driveAccessToken = typeof req.body?.driveAccessToken === 'string' && req.body.driveAccessToken.trim()
      ? req.body.driveAccessToken.trim()
      : undefined;
    const requestedModulesRaw = Array.isArray(req.body?.modules)
      ? (req.body.modules as string[])
      : ['morbilidades', 'calidad', 'pacientes'];
    const validMods: DirectSyncModuleKey[] = (['morbilidades', 'calidad', 'pacientes'] as DirectSyncModuleKey[]).filter((m) =>
      requestedModulesRaw.includes(m)
    );
    const targetMods: DirectSyncModuleKey[] = validMods.length > 0 ? validMods : ['morbilidades', 'calidad', 'pacientes'];
    const force = Boolean(req.body?.force);

    directSyncState = createInitialDirectSyncState(folderId);
    directSyncState.running = true;
    directSyncState.startedAt = new Date().toISOString();
    directSyncState.currentStep = 'Consultando carpeta institucional de Google Drive...';
    directSyncState.percent = 5;

    const username = req.adminUser!.username;
    const runSyncJob = async () => {
      try {
        updatePlatformStatus('Sincronizando directo desde Google Drive...', username, 'SINCRONIZANDO');
        const files = await listDriveFolderFiles(folderId, driveAccessToken);

        let filesSynced = 0;
        let filesErrors = 0;

        for (let idx = 0; idx < targetMods.length; idx++) {
          const mod = targetMods[idx];
          const modState = directSyncState.modules[mod];
          const basePct = 10 + Math.round((idx / targetMods.length) * 85);
          const endPct = 10 + Math.round(((idx + 1) / targetMods.length) * 85);
          const modLabel =
            mod === 'pacientes' ? 'Seguimiento Nominal' : mod === 'calidad' ? 'Control de Calidad' : 'Morbilidades';

          directSyncState.currentModule = mod;
          const matchFile = files.find(
            (f) => f.targetModule === mod && /\.(xlsx|xls|csv)$/i.test(f.name)
          );

          if (!matchFile) {
            modState.status = 'error';
            modState.message = `No se encontró hoja de cálculo para ${modLabel} en la carpeta de Drive.`;
            filesErrors++;
            directSyncState.percent = endPct;
            continue;
          }

          modState.fileName = matchFile.name;
          modState.driveFileId = matchFile.id;
          modState.status = 'downloading';
          modState.message = `Descargando "${matchFile.name}"...`;
          directSyncState.currentStep = `Descargando ${modLabel} desde Google Drive...`;
          directSyncState.percent = basePct + 4;

          const t0 = Date.now();
          let tempPath = '';
          try {
            const dl = await downloadDriveFileToTemp(matchFile, driveAccessToken);
            tempPath = dl.tempPath;

            modState.status = 'processing';
            modState.message = `Procesando ${(dl.sizeBytes / (1024 * 1024)).toFixed(1)} MB de ${modLabel}...`;
            directSyncState.currentStep = `Analizando y consolidando ${modLabel}...`;
            directSyncState.percent = basePct + Math.round((endPct - basePct) * 0.55);

            // Parse workbook in async tick so HTTP status polling stays responsive
            await new Promise<void>((resolve) => setImmediate(resolve));
            const parsed = parseWorkbookForModule(mod, tempPath, matchFile.name, dl.fileHash);

            const committed = commitPublishedModuleDataset({
              moduleName: mod,
              fileName: parsed.fileName,
              fileHash: parsed.fileHash,
              rowCount: parsed.rowCount,
              duplicateCount: parsed.duplicateCount,
              errorCount: parsed.errorCount,
              establishmentCount: parsed.establishmentCount,
              microredCount: parsed.microredCount,
              columnHeaders: parsed.columnHeaders,
              publicRows: parsed.publicRows,
              nominalRows: parsed.nominalRows,
              summary: parsed.summary,
              period: parsed.period,
              validationNotes: parsed.validationNotes,
              username,
              force,
            });

            modState.status = committed.deduplicated ? 'unchanged' : 'published';
            modState.rowCount = parsed.rowCount;
            modState.establishmentCount = parsed.establishmentCount;
            modState.microredCount = parsed.microredCount;
            modState.errorCount = parsed.errorCount;
            modState.updatedAt = new Date().toISOString();
            modState.durationMs = Date.now() - t0;
            modState.message = committed.deduplicated
              ? `Sin cambios (${parsed.rowCount.toLocaleString('es-PE')} reg. ya vigentes).`
              : `Publicado: ${parsed.rowCount.toLocaleString('es-PE')} registros en ${parsed.establishmentCount} Establecimientos de Salud (${(modState.durationMs / 1000).toFixed(1)}s).`;
            filesSynced++;
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Error procesando archivo de Drive.';
            modState.status = 'error';
            modState.message = msg;
            modState.durationMs = Date.now() - t0;
            filesErrors++;
          } finally {
            if (tempPath && fs.existsSync(tempPath)) {
              try {
                fs.unlinkSync(tempPath);
              } catch {
                // ignore cleanup error
              }
            }
          }

          directSyncState.percent = endPct;
        }

        const driveHist = readJsonFile<Record<string, unknown>[]>(DRIVE_SYNC_FILE, []);
        driveHist.unshift({
          id: `drv_${Date.now()}`,
          timestamp: new Date().toISOString(),
          username,
          folderId,
          filesFound: files.length,
          filesSynced,
          filesPending: 0,
          status: filesErrors === targetMods.length ? 'ERROR' : 'COMPLETADO',
          notes: `Sincronización directa Drive (${targetMods.join(', ')}): ${filesSynced} publicados, ${filesErrors} errores.`,
        });
        writeJsonFile(DRIVE_SYNC_FILE, driveHist.slice(0, 100));

        updatePlatformStatus(
          `Google Drive (${filesSynced}/${targetMods.length} módulos actualizados)`,
          username,
          filesErrors > 0 && filesSynced === 0 ? 'ERROR' : 'COMPLETADO'
        );

        directSyncState.percent = 100;
        directSyncState.currentModule = null;
        directSyncState.currentStep =
          filesErrors === 0
            ? 'Todos los módulos fueron actualizados correctamente desde Google Drive.'
            : `Finalizado con ${filesSynced} módulo(s) actualizado(s) y ${filesErrors} error(es).`;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Error general al sincronizar Google Drive.';
        directSyncState.currentStep = msg;
        updatePlatformStatus('Error sincronizando Google Drive', username, 'ERROR');
        for (const mod of targetMods) {
          if (directSyncState.modules[mod].status === 'pending' || directSyncState.modules[mod].status === 'downloading') {
            directSyncState.modules[mod].status = 'error';
            directSyncState.modules[mod].message = msg;
          }
        }
      } finally {
        directSyncState.running = false;
        directSyncState.finishedAt = new Date().toISOString();
      }
    };

    // Optional synchronous wait for CLI/API callers when ?wait=true
    if (String(req.query.wait || '') === 'true' || Boolean(req.body?.wait)) {
      await runSyncJob();
      res.json(directSyncState);
      return;
    }

    // Async background execution so UI never hangs or times out on 15MB files
    void runSyncJob();
    res.status(202).json({ started: true, state: directSyncState });
  });

  app.get('/api/datasets/public/:module', (req: Request, res: Response, next: NextFunction) => {
    const mod = String(req.params.module || '');
    if (mod === 'calidad-nominal' || mod === 'pacientes-nominal') {
      next();
      return;
    }
    if (!['morbilidades', 'indicadores', 'calidad_resumen', 'pacientes_resumen'].includes(mod)) {
      res.status(400).json({ error: 'Módulo público inválido.' });
      return;
    }
    const dataset = readCachedDataset(`public_${mod}`, `public_${mod}.json`);
    const paged = applyServerPaginationAndFilter(dataset.rows, req);
    res.json({
      manifest: dataset.manifest,
      rows: paged.rows,
      total: paged.total,
      page: paged.page,
      totalPages: paged.totalPages,
    });
  });

  const NOMINAL_ACTIVITY_KEYS = [
    'vc_fr',
    'exa_lab',
    'pres_art',
    'cons_evs',
    'eval_nut',
    'eval_oral',
    'cons_sm',
    'tam_vif',
    'tam_ad',
    'tam_td',
    'ag_visual',
    'tam_vih',
    'cancer',
  ] as const;

  function expandNominalPatientRow(r: Record<string, unknown>, idx: number): Record<string, unknown> {
    if ('mr' in r && 'ip' in r) {
      let actividadesDetalle: Record<string, boolean> | undefined;
      if (typeof r.af === 'string' && r.af.length >= NOMINAL_ACTIVITY_KEYS.length) {
        actividadesDetalle = {};
        for (let i = 0; i < NOMINAL_ACTIVITY_KEYS.length; i++) {
          actividadesDetalle[NOMINAL_ACTIVITY_KEYS[i]] = r.af[i] === '1';
        }
      }
      return {
        nro: idx + 1,
        dni: r.dni ?? '—',
        apellidosNombres: r.n ?? 'Paciente',
        genero: r.g === 'F' ? 'Femenino' : r.g === 'M' ? 'Masculino' : 'No especificado',
        edad: Number(r.e ?? 0),
        fechaNacimiento: r.fn || '—',
        mesCumpleanos: r.mc || 'Sin dato',
        direccion: r.d || '—',
        microred: r.mr || 'San Ignacio',
        establecimiento: r.ip || '—',
        condicionPaquete: r.cp || 'NO CUMPLE',
        actividadesProgramadas: Number(r.pr ?? 12),
        actividadesRealizadas: Number(r.re ?? 0),
        actividadesPendientes: Number(r.pe ?? 0),
        listaPendientes: r.lp || '—',
        listaRealizadas: r.lr || '—',
        porcentajeCumplimiento: Number(r.pc ?? 0),
        estadoSeguimiento: r.es || 'Pendiente',
        semaforo: r.sm || 'rojo',
        ...(actividadesDetalle ? { actividadesDetalle } : {}),
        ...(r.cv && typeof r.cv === 'object' ? { actividadesValores: r.cv } : {}),
      };
    }
    return r;
  }

  function filterNominalRowsServer(
    mod: string,
    rows: Record<string, unknown>[],
    query: Request['query']
  ): Record<string, unknown>[] {
    const qMicrored = String(query.microred || '').trim().toLowerCase();
    const qIpress = String(query.ipress || '').trim().toLowerCase();
    const qSearch = String(query.search || '').trim().toLowerCase();
    const qDni = String(query.dni || '').trim().toLowerCase();
    const qGenero = String(query.genero || '').trim().toLowerCase();
    const qEdad = String(query.edad || '').trim();
    const qMesCumple = String(query.mesCumple || '').trim().toLowerCase();
    const qCondicion = String(query.condicion || '').trim().toLowerCase();
    const qSemaforo = String(query.semaforo || '').trim().toLowerCase();
    const qPendientes = String(query.pendientes || '').trim().toLowerCase();
    const qDireccion = String(query.direccion || '').trim().toLowerCase();
    // Calidad extra filters
    const qPeriodo = String(query.periodo || '').trim();
    const qDesde = String(query.desde || '').trim();
    const qHasta = String(query.hasta || '').trim();
    const qPersonal = String(query.personal || '').trim().toLowerCase();
    const qProfesion = String(query.profesion || '').trim().toLowerCase();
    const qDniPersonal = String(query.dniPersonal || '').trim().toLowerCase();
    const qTipoError = String(query.tipoError || '').trim().toLowerCase();
    const qGravedad = String(query.gravedad || '').trim().toLowerCase();
    const qLote = String(query.lote || '').trim().toLowerCase();
    const qHoja = String(query.hoja || '').trim().toLowerCase();
    const qRegistro = String(query.registro || '').trim().toLowerCase();

    let edadMin: number | null = null;
    let edadMax: number | null = null;
    if (qEdad) {
      const m = qEdad.match(/^(\d+)\s*-\s*(\d+)$/);
      if (m) {
        edadMin = Number(m[1]);
        edadMax = Number(m[2]);
      } else if (/^\d+$/.test(qEdad)) {
        edadMin = Number(qEdad);
        edadMax = Number(qEdad);
      }
    }

    const filtered: Record<string, unknown>[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (mod === 'pacientes' && 'mr' in r) {
        if (qMicrored && qMicrored !== 'todas' && qMicrored !== 'todos') {
          if (!String(r.mr || '').toLowerCase().includes(qMicrored)) continue;
        }
        if (qIpress && qIpress !== 'todos' && qIpress !== 'todas') {
          if (String(r.ip || '').toLowerCase() !== qIpress) continue;
        }
        if (qDni && !String(r.dni || '').toLowerCase().includes(qDni)) continue;
        if (qGenero && qGenero !== 'todos') {
          const g = r.g === 'F' ? 'femenino' : r.g === 'M' ? 'masculino' : '';
          if (g !== qGenero) continue;
        }
        if (edadMin !== null && edadMax !== null) {
          const e = Number(r.e ?? -1);
          if (e < edadMin || e > edadMax) continue;
        }
        if (qMesCumple && qMesCumple !== 'todos') {
          if (String(r.mc || '').toLowerCase() !== qMesCumple) continue;
        }
        if (qCondicion && qCondicion !== 'todas' && qCondicion !== 'todos') {
          const isCumple = String(r.cp || '').toUpperCase() === 'CUMPLE';
          const cvObj = r.cv && typeof r.cv === 'object' ? (r.cv as Record<string, string>) : null;
          const hasActivity = (cvObj ? Object.keys(cvObj).length > 0 : false) || Number(r.re ?? 0) > 0;
          if (qCondicion === 'cumple' && !isCumple) continue;
          if (qCondicion === 'no cumple' && (isCumple || !hasActivity)) continue;
          if ((qCondicion === 'sin atenciones' || qCondicion === 'sin atencion') && (isCumple || hasActivity)) continue;
        }
        if (qSemaforo && qSemaforo !== 'todos') {
          if (String(r.sm || '').toLowerCase() !== qSemaforo) continue;
        }
        if (qPendientes && qPendientes !== 'todas' && qPendientes !== 'todos') {
          const pe = Number(r.pe ?? 0);
          if (qPendientes === 'con pendientes' && pe <= 0) continue;
          if (qPendientes === 'sin pendientes' && pe > 0) continue;
          if (qPendientes === 'en riesgo' && r.sm !== 'naranja') continue;
        }
        if (qDireccion && !String(r.d || '').toLowerCase().includes(qDireccion)) continue;
        if (
          qSearch &&
          !String(r.n || '').toLowerCase().includes(qSearch) &&
          !String(r.dni || '').toLowerCase().includes(qSearch) &&
          !String(r.ip || '').toLowerCase().includes(qSearch)
        ) {
          continue;
        }
        filtered.push(r);
      } else if (mod === 'calidad') {
        const obsUnicaVal = r.obs_unica ?? r.OBS_UNICA;
        if (obsUnicaVal !== undefined && obsUnicaVal !== null && Number(obsUnicaVal) <= 0) continue;
        if (
          String(r.estado_subsanacion || '').toLowerCase() === 'conforme' ||
          String(r.nivel_gravedad || '').toLowerCase() === 'conforme' ||
          String(r.tipo_error || '').toLowerCase() === 'sin observación' ||
          String(r.tipo_error || '').toLowerCase() === 'sin observacion'
        ) {
          continue;
        }
        if (qMicrored && qMicrored !== 'todas' && qMicrored !== 'todos') {
          if (!String(r.microred || '').toLowerCase().includes(qMicrored)) continue;
        }
        if (qIpress && qIpress !== 'todos' && qIpress !== 'todas') {
          if (String(r.establecimiento || '').toLowerCase() !== qIpress) continue;
        }
        if (qPeriodo && qPeriodo !== 'Todos' && String(r.periodo || '') !== qPeriodo) continue;
        const fd = String(r.fecha_deteccion || '');
        if (qDesde && /^\d{4}-\d{2}-\d{2}$/.test(fd) && fd < qDesde) continue;
        if (qHasta && /^\d{4}-\d{2}-\d{2}$/.test(fd) && fd > qHasta) continue;
        if (qPersonal && qPersonal !== 'todos' && !String(r.nombre_personal || '').toLowerCase().includes(qPersonal)) continue;
        if (qProfesion && qProfesion !== 'todos' && qProfesion !== 'todas' && String(r.profesion || '').toLowerCase() !== qProfesion) continue;
        if (qDniPersonal && !String(r.dni_personal || '').toLowerCase().includes(qDniPersonal)) continue;
        if (qTipoError && qTipoError !== 'todos' && !String(r.tipo_error || '').toLowerCase().includes(qTipoError)) continue;
        if (qGravedad && qGravedad !== 'todos' && String(r.nivel_gravedad || '').toLowerCase() !== qGravedad) continue;
        if (qLote && !String(r.lote || '').toLowerCase().includes(qLote)) continue;
        if (qHoja && !String(r.hoja || '').toLowerCase().includes(qHoja)) continue;
        if (qRegistro && !String(r.registro || '').toLowerCase().includes(qRegistro)) continue;
        if (
          qSearch &&
          !String(r.nombre_paciente || '').toLowerCase().includes(qSearch) &&
          !String(r.dni_paciente || '').toLowerCase().includes(qSearch) &&
          !String(r.nombre_personal || '').toLowerCase().includes(qSearch) &&
          !String(r.tipo_error || '').toLowerCase().includes(qSearch) &&
          !String(r.establecimiento || '').toLowerCase().includes(qSearch)
        ) {
          continue;
        }
        filtered.push(r);
      } else {
        // Generic fallback
        if (qMicrored && qMicrored !== 'todas' && qMicrored !== 'todos') {
          if (!String(r.microred || r.Microred || '').toLowerCase().includes(qMicrored)) continue;
        }
        if (
          qSearch &&
          !Object.values(r).some((v) => String(v ?? '').toLowerCase().includes(qSearch))
        ) {
          continue;
        }
        filtered.push(r);
      }
    }
    return filtered;
  }

  app.get('/api/datasets/nominal/:module', requireAdminAuth, (req: AuthenticatedAdminRequest, res: Response) => {
    const mod = String(req.params.module || '');
    if (!['pacientes', 'calidad'].includes(mod)) {
      res.status(400).json({ error: 'Módulo nominal inválido.' });
      return;
    }
    const dataset = readCachedDataset(`nominal_${mod}`, `nominal_${mod}.json`);
    const filtered = filterNominalRowsServer(mod, dataset.rows, req.query);
    const total = filtered.length;
    const pageParam = Number(req.query.page || 0);
    const limitParam = Number(req.query.limit || 0);

    // Compute fast aggregated counts over filtered rows
    const stats: Record<string, unknown> = { total };
    if (mod === 'pacientes') {
      let verde = 0, ambar = 0, naranja = 0, rojo = 0;
      for (let i = 0; i < filtered.length; i++) {
        const sm = filtered[i].sm;
        if (sm === 'verde') verde++;
        else if (sm === 'ambar') ambar++;
        else if (sm === 'naranja') naranja++;
        else rojo++;
      }
      stats.semaforoCounts = { verde, ambar, naranja, rojo };
    } else if (mod === 'calidad') {
      const staffRankMap = new Map<string, { microred: string; establecimiento: string; personal: string; profesion: string; count: number; topError: Record<string, number> }>();
      let criticos = 0, altos = 0, moderados = 0, leves = 0;
      const pacSet = new Set<string>();
      const staffSet = new Set<string>();
      const estSet = new Set<string>();
      for (let i = 0; i < filtered.length; i++) {
        const r = filtered[i];
        const sev = String(r.nivel_gravedad || '');
        if (sev === 'Crítico') criticos++;
        else if (sev === 'Alto') altos++;
        else if (sev === 'Moderado') moderados++;
        else if (sev === 'Leve') leves++;
        const dp = String(r.dni_paciente || '');
        if (dp && dp !== '—') pacSet.add(dp);
        const ds = String(r.dni_personal || r.nombre_personal || '');
        if (ds && ds !== '—') staffSet.add(ds);
        const est = String(r.establecimiento || '');
        if (est) estSet.add(est);
        const pKey = `${r.microred}__${est}__${r.nombre_personal}`;
        const cur = staffRankMap.get(pKey) || {
          microred: String(r.microred || ''),
          establecimiento: est,
          personal: String(r.nombre_personal || 'No especificado'),
          profesion: String(r.profesion || ''),
          count: 0,
          topError: {},
        };
        cur.count++;
        const te = String(r.tipo_error || '');
        if (te) cur.topError[te] = (cur.topError[te] || 0) + 1;
        staffRankMap.set(pKey, cur);
      }
      stats.severityCounts = { Crítico: criticos, Alto: altos, Moderado: moderados, Leve: leves };
      stats.pacientesAfectados = pacSet.size;
      stats.personalConErrores = staffSet.size;
      stats.establecimientos = estSet.size;
      stats.topResponsables = Array.from(staffRankMap.values())
        .sort((a, b) => b.count - a.count)
        .slice(0, 30)
        .map((x, idx) => ({
          posicion: idx + 1,
          microred: x.microred,
          establecimiento: x.establecimiento,
          personal: x.personal,
          profesion: x.profesion,
          cantidadErrores: x.count,
          participacionPct: total > 0 ? Number(((x.count / total) * 100).toFixed(1)) : 0,
          tipoPredominante: Object.entries(x.topError).sort((a, b) => b[1] - a[1])[0]?.[0] || '—',
        }));
    }

    let outRows: Record<string, unknown>[];
    let safePage = 1;
    let totalPages = 1;
    if (pageParam > 0 && limitParam > 0) {
      const safeLimit = Math.min(200, Math.max(10, limitParam));
      totalPages = Math.max(1, Math.ceil(total / safeLimit));
      safePage = Math.min(totalPages, Math.max(1, pageParam));
      const start = (safePage - 1) * safeLimit;
      outRows = filtered.slice(start, start + safeLimit);
    } else {
      // Cap unpaginated response safely for huge datasets
      outRows = filtered.slice(0, mod === 'pacientes' ? 2000 : 12000);
    }

    if (mod === 'pacientes') {
      outRows = outRows.map((r, i) => expandNominalPatientRow(r, (safePage - 1) * (limitParam || 40) + i));
    }

    res.json({
      manifest: dataset.manifest,
      rows: outRows,
      total,
      page: safePage,
      totalPages,
      stats,
    });
  });

  app.get('/api/datasets/export/nominal/:module', requireAdminAuth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const mod = String(req.params.module || '');
    if (!['pacientes', 'calidad'].includes(mod)) {
      res.status(400).json({ error: 'Módulo inválido.' });
      return;
    }
    const dataset = readCachedDataset(`nominal_${mod}`, `nominal_${mod}.json`);
    const filtered = filterNominalRowsServer(mod, dataset.rows, req.query);
    if (filtered.length === 0) {
      res.status(404).json({ error: 'No hay registros que coincidan con los filtros seleccionados.' });
      return;
    }

    const maxExport = Math.min(filtered.length, 60000);
    let exportRows: Record<string, unknown>[];

    if (mod === 'pacientes') {
      exportRows = filtered.slice(0, maxExport).map((raw, i) => {
        const r = expandNominalPatientRow(raw, i);
        return {
          'N.º': i + 1,
          DNI: r.dni,
          'Apellidos y Nombres': r.apellidosNombres,
          Género: r.genero,
          Edad: r.edad,
          'Fecha Nac.': r.fechaNacimiento,
          'Mes Cumpleaños': r.mesCumpleanos,
          Dirección: r.direccion,
          Microred: r.microred,
          Establecimiento: r.establecimiento,
          'Condición Paquete': r.condicionPaquete,
          'Act. Prog.': r.actividadesProgramadas,
          'Act. Realizadas': r.actividadesRealizadas,
          'Act. Pendientes': r.actividadesPendientes,
          'Detalle Pendientes': r.listaPendientes,
          '% Cumplimiento': `${r.porcentajeCumplimiento}%`,
          Semáforo:
            r.semaforo === 'verde'
              ? 'VERDE - COMPLETO'
              : r.semaforo === 'ambar'
              ? 'ÁMBAR - PARCIAL'
              : r.semaforo === 'naranja'
              ? 'NARANJA - EN RIESGO'
              : 'ROJO - PENDIENTE',
          Estado: r.estadoSeguimiento,
        };
      });
    } else {
      exportRows = filtered.slice(0, maxExport).map((r, i) => ({
        'N.º': i + 1,
        Fecha: r.fecha_deteccion,
        Semana: r.semana || '',
        Microred: r.microred,
        Establecimiento: r.establecimiento,
        Profesión: r.profesion || '',
        UPS: r.ups || '',
        'DNI Personal': r.dni_personal,
        'Nombre Personal': r.nombre_personal,
        'DNI Paciente': r.dni_paciente,
        'Nombre Paciente': r.nombre_paciente,
        Lote: r.lote,
        Hoja: r.hoja,
        Registro: r.registro,
        'Código HIS': r.codigo_item || '',
        'Tipo de Error / Observación': r.tipo_error,
        Gravedad: r.nivel_gravedad,
        Estado: r.estado_subsanacion,
      }));
    }

    const activeFilters: string[] = [];
    for (const [k, v] of Object.entries(req.query)) {
      const val = String(v || '').trim();
      if (val && val !== 'Todas' && val !== 'Todos' && !['page', 'limit'].includes(k)) {
        activeFilters.push(`${k}: ${val}`);
      }
    }

    try {
      const buf = await buildStyledNominalWorkbookBuffer(exportRows, {
        sheetName: mod === 'pacientes' ? 'Seguimiento_Nominal' : 'Control_Calidad',
        title:
          mod === 'pacientes'
            ? 'Seguimiento Nominal de Pacientes (30 a 59 años)'
            : 'Control de Calidad HIS — Observaciones Únicas',
        filtersSummary: activeFilters.length ? activeFilters.join(' | ') : 'Todos los registros',
      });

      const fname =
        mod === 'pacientes'
          ? `RIS_San_Ignacio_Seguimiento_Nominal_Filtrado_${new Date().toISOString().slice(0, 10)}.xlsx`
          : `RIS_San_Ignacio_Control_Calidad_Filtrado_${new Date().toISOString().slice(0, 10)}.xlsx`;

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
      res.send(buf);
    } catch (err) {
      console.error('Error generando Excel nominal:', err);
      res.status(500).json({ error: 'No se pudo generar el archivo Excel.' });
    }
  });

  // Public read-only endpoints for Control de Calidad unique observations (explicitly visible to all users)
  function buildCalidadExportRows(filtered: Record<string, unknown>[], maxExport: number) {
    return filtered.slice(0, maxExport).map((r, i) => ({
      'N.º': i + 1,
      Fecha: r.fecha_deteccion,
      Semana: r.semana || '',
      Microred: /^externos?$/i.test(String(r.microred || '').trim())
        ? 'No pertenece a Red'
        : r.microred,
      Establecimiento: r.establecimiento,
      Profesión: r.profesion || '',
      UPS: r.ups || '',
      'DNI Personal': r.dni_personal,
      'Nombre Personal': r.nombre_personal,
      'DNI Paciente': r.dni_paciente,
      'Nombre Paciente': r.nombre_paciente,
      Lote: r.lote,
      Hoja: r.hoja,
      Registro: r.registro,
      'Código HIS': r.codigo_item || '',
      'Tipo de Error / Observación': r.tipo_error,
      Gravedad: r.nivel_gravedad,
      Estado: r.estado_subsanacion,
    }));
  }

  app.get('/api/datasets/public/calidad-nominal', (req: Request, res: Response) => {
    const dataset = readCachedDataset('nominal_calidad', 'nominal_calidad.json');
    const allValid = filterNominalRowsServer('calidad', dataset.rows, {});
    const filtered = filterNominalRowsServer('calidad', dataset.rows, req.query);
    const total = filtered.length;
    const pageParam = Number(req.query.page || 1);
    const limitParam = Number(req.query.limit || 40);
    const safeLimit = Math.min(200, Math.max(10, limitParam));
    const totalPages = Math.max(1, Math.ceil(total / safeLimit));
    const safePage = Math.min(totalPages, Math.max(1, pageParam));
    const start = (safePage - 1) * safeLimit;
    const outRows = filtered.slice(start, start + safeLimit);

    // Filter options for Profesional (names) scoped by selected Microred/IPRESS when applicable
    const scopeQuery: Request['query'] = {};
    if (req.query.microred) scopeQuery.microred = req.query.microred;
    if (req.query.ipress) scopeQuery.ipress = req.query.ipress;
    const scopedForNames = Object.keys(scopeQuery).length
      ? filterNominalRowsServer('calidad', allValid, scopeQuery)
      : allValid;

    const profSet = new Set<string>();
    for (let i = 0; i < scopedForNames.length; i++) {
      const nm = String(scopedForNames[i].nombre_personal || '').trim();
      if (nm && nm !== '—' && nm.toUpperCase() !== 'NO ESPECIFICADO') profSet.add(nm);
    }

    let criticos = 0, altos = 0, moderados = 0, leves = 0;
    const pacSet = new Set<string>();
    const staffSet = new Set<string>();
    const estSet = new Set<string>();
    for (let i = 0; i < filtered.length; i++) {
      const r = filtered[i];
      const sev = String(r.nivel_gravedad || '');
      if (sev === 'Crítico') criticos++;
      else if (sev === 'Alto') altos++;
      else if (sev === 'Moderado') moderados++;
      else if (sev === 'Leve') leves++;
      const dp = String(r.dni_paciente || '').trim();
      if (dp && dp !== '—') pacSet.add(dp);
      const ds = String(r.dni_personal || r.nombre_personal || '').trim();
      if (ds && ds !== '—') staffSet.add(ds);
      const est = String(r.establecimiento || '').trim();
      if (est) estSet.add(est);
    }

    res.json({
      manifest: dataset.manifest,
      rows: outRows,
      total,
      page: safePage,
      totalPages,
      profesionales: Array.from(profSet).sort((a, b) => a.localeCompare(b, 'es')),
      stats: {
        total,
        severityCounts: { Crítico: criticos, Alto: altos, Moderado: moderados, Leve: leves },
        pacientesAfectados: pacSet.size,
        personalConErrores: staffSet.size,
        establecimientos: estSet.size,
      },
    });
  });

  app.get('/api/datasets/public/calidad-nominal/export', async (req: Request, res: Response) => {
    const dataset = readCachedDataset('nominal_calidad', 'nominal_calidad.json');
    const filtered = filterNominalRowsServer('calidad', dataset.rows, req.query);
    if (filtered.length === 0) {
      res.status(404).json({ error: 'No hay registros que coincidan con los filtros seleccionados.' });
      return;
    }

    const exportRows = buildCalidadExportRows(filtered, Math.min(filtered.length, 60000));
    const activeFilters: string[] = [];
    for (const [k, v] of Object.entries(req.query)) {
      const val = String(v || '').trim();
      if (val && val !== 'Todas' && val !== 'Todos' && !['page', 'limit'].includes(k)) {
        const displayVal = /^externos?$/i.test(val) ? 'No pertenece a Red' : val;
        activeFilters.push(`${k}: ${displayVal}`);
      }
    }

    try {
      const buf = await buildStyledNominalWorkbookBuffer(exportRows, {
        sheetName: 'Nominal_Observaciones',
        title: 'Control de Calidad HIS — Nominal Observaciones',
        filtersSummary: activeFilters.length ? activeFilters.join(' | ') : 'Todos los registros',
      });
      const fname = `RIS_San_Ignacio_Nominal_Observaciones_${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
      res.send(buf);
    } catch (err) {
      console.error('Error generando Excel nominal observaciones:', err);
      res.status(500).json({ error: 'No se pudo generar el archivo Excel.' });
    }
  });

  app.get('/api/datasets/public/pacientes-nominal', (req: Request, res: Response) => {
    const dataset = readCachedDataset('nominal_pacientes', 'nominal_pacientes.json');
    const filtered = filterNominalRowsServer('pacientes', dataset.rows, req.query);
    const total = filtered.length;
    const rawPage = Number(req.query.page || 1);
    const rawLimit = Number(req.query.limit || 20);
    const safeLimit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(10, Math.floor(rawLimit))) : 20;
    const totalPages = Math.max(1, Math.ceil(total / safeLimit));
    const safePage = Number.isFinite(rawPage) ? Math.min(totalPages, Math.max(1, Math.floor(rawPage))) : 1;
    const start = (safePage - 1) * safeLimit;

    const MONTH_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    const extractMonthIdx = (val: unknown): number => {
      if (typeof val !== 'string' || !val) return -1;
      const dmy = val.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
      if (dmy) {
        const m = Number(dmy[2]) - 1;
        return m >= 0 && m <= 11 ? m : -1;
      }
      const ymd = val.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (ymd) {
        const m = Number(ymd[2]) - 1;
        return m >= 0 && m <= 11 ? m : -1;
      }
      return -1;
    };

    const today = new Date();
    const todayUtcMs = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
    const currentYear = today.getFullYear();

    const daysUntilBirthday = (fn: unknown): { days: number; nextYear: number; month: number; day: number } | null => {
      if (typeof fn !== 'string' || !fn) return null;
      let birthY = 0;
      let month = 0;
      let day = 0;
      const ymd = fn.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      const dmy = fn.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
      if (ymd) {
        birthY = Number(ymd[1]);
        month = Number(ymd[2]);
        day = Number(ymd[3]);
      } else if (dmy) {
        day = Number(dmy[1]);
        month = Number(dmy[2]);
        birthY = Number(dmy[3]);
      } else {
        return null;
      }
      if (month < 1 || month > 12 || day < 1 || day > 31) return null;
      let nextYear = currentYear;
      let nextMs = Date.UTC(nextYear, month - 1, Math.min(day, month === 2 ? 28 : day));
      if (nextMs < todayUtcMs) {
        nextYear = currentYear + 1;
        nextMs = Date.UTC(nextYear, month - 1, Math.min(day, month === 2 ? 28 : day));
      }
      const days = Math.round((nextMs - todayUtcMs) / 86_400_000);
      return { days, nextYear, month, day, ...(birthY > 0 ? { birthY } : {}) } as { days: number; nextYear: number; month: number; day: number };
    };

    let verde = 0;
    let ambar = 0;
    let naranja = 0;
    let rojo = 0;
    let cumpleCount = 0;
    let noCumpleCount = 0;
    let sinAtencionesCount = 0;

    const monthlyIniciados = new Array<number>(12).fill(0);
    const monthlyEjecutados = new Array<number>(12).fill(0);
    const monthlyCumplieron = new Array<number>(12).fill(0);

    const compCounts: Record<string, number> = {
      'Valoración Clínica': 0,
      'Ex. Laboratorio': 0,
      'Presión Arterial': 0,
      'Consejería EVS': 0,
      'Eval. Nutricional': 0,
      'Salud Bucal': 0,
      'Salud Mental': 0,
      'Evaluación Ocular': 0,
      'Planif. Familiar': 0,
      'Tam. Cáncer': 0,
      'Tam. VIH/Sífilis': 0,
      'Tamizaje TBC': 0,
      'Sesiones Educ./Demo.': 0,
    };

    const mrMap = new Map<string, { microred: string; total: number; cumple: number; noCumple: number; sinAtenciones: number }>();

    interface BdayCandidate {
      row: Record<string, unknown>;
      idx: number;
      days: number;
      edadCumplir: number;
      diaMesCumple: string;
      condicion: 'CUMPLE' | 'NO CUMPLE' | 'SIN ATENCIONES';
    }
    const bdayList: BdayCandidate[] = [];
    let bdayTotal = 0;
    let bdayHoy = 0;
    let bdayProx7 = 0;
    let bdaySinCumplir = 0;

    for (let i = 0; i < filtered.length; i++) {
      const r = filtered[i];
      const sm = r.sm;
      if (sm === 'verde') verde++;
      else if (sm === 'ambar') ambar++;
      else if (sm === 'naranja') naranja++;
      else rojo++;

      const cv = r.cv && typeof r.cv === 'object' ? (r.cv as Record<string, string>) : null;
      const isCumple = String(r.cp || '').toUpperCase() === 'CUMPLE';
      const hasAny = (cv ? Object.keys(cv).length > 0 : false) || Number(r.re ?? 0) > 0;
      const condLabel: 'CUMPLE' | 'NO CUMPLE' | 'SIN ATENCIONES' = isCumple
        ? 'CUMPLE'
        : hasAny
        ? 'NO CUMPLE'
        : 'SIN ATENCIONES';

      if (isCumple) cumpleCount++;
      else if (hasAny) noCumpleCount++;
      else sinAtencionesCount++;

      // Microred aggregation
      const mrName = String(r.mr || 'Sin Microred');
      let mr = mrMap.get(mrName);
      if (!mr) {
        mr = { microred: mrName, total: 0, cumple: 0, noCumple: 0, sinAtenciones: 0 };
        mrMap.set(mrName, mr);
      }
      mr.total++;
      if (isCumple) mr.cumple++;
      else if (hasAny) mr.noCumple++;
      else mr.sinAtenciones++;

      if (cv) {
        // Monthly PAI Iniciado / Ejecutado / Cumplieron
        const mIni = extractMonthIdx(cv['8']);
        if (mIni >= 0) monthlyIniciados[mIni]++;
        const mEje = extractMonthIdx(cv['9']);
        if (mEje >= 0) monthlyEjecutados[mEje]++;
        if (isCumple) {
          const mC = mEje >= 0 ? mEje : mIni >= 0 ? mIni : extractMonthIdx(cv['10']);
          if (mC >= 0) monthlyCumplieron[mC]++;
        }

        // Component coverage
        if (cv['10']) compCounts['Valoración Clínica']++;
        if (cv['11']) compCounts['Ex. Laboratorio']++;
        if (cv['13']) compCounts['Presión Arterial']++;
        if (cv['16']) compCounts['Consejería EVS']++;
        if (cv['17']) compCounts['Eval. Nutricional']++;
        if (cv['21'] || cv['22'] || cv['26']) compCounts['Salud Bucal']++;
        if (cv['28'] || cv['29'] || cv['30'] || cv['31']) compCounts['Salud Mental']++;
        if (cv['32'] || cv['35']) compCounts['Evaluación Ocular']++;
        if (cv['36'] || cv['37'] || cv['40']) compCounts['Planif. Familiar']++;
        if (cv['41'] || cv['42'] || cv['43'] || cv['44'] || cv['45'] || cv['46'] || cv['47']) compCounts['Tam. Cáncer']++;
        if (cv['48'] || cv['49'] || cv['50']) compCounts['Tam. VIH/Sífilis']++;
        if (cv['51'] || cv['52'] || cv['53']) compCounts['Tamizaje TBC']++;
        if (cv['54'] || cv['55']) compCounts['Sesiones Educ./Demo.']++;
      }

      // 15-day upcoming birthday alert
      const bday = daysUntilBirthday(r.fn);
      if (bday && bday.days >= 0 && bday.days <= 15) {
        bdayTotal++;
        if (bday.days === 0) bdayHoy++;
        if (bday.days <= 7) bdayProx7++;
        if (!isCumple) bdaySinCumplir++;
        const fnStr = String(r.fn || '');
        const birthYMatch = fnStr.match(/^(\d{4})/);
        const birthY = birthYMatch ? Number(birthYMatch[1]) : 0;
        const edadCumplir = birthY > 1900 ? bday.nextYear - birthY : Number(r.e ?? 0) + (bday.days === 0 ? 0 : 1);
        bdayList.push({
          row: r,
          idx: i,
          days: bday.days,
          edadCumplir,
          diaMesCumple: `${String(bday.day).padStart(2, '0')}/${String(bday.month).padStart(2, '0')}`,
          condicion: condLabel,
        });
      }
    }

    bdayList.sort((a, b) => {
      if (a.days !== b.days) return a.days - b.days;
      const rank = (c: string) => (c === 'SIN ATENCIONES' ? 0 : c === 'NO CUMPLE' ? 1 : 2);
      return rank(a.condicion) - rank(b.condicion);
    });

    const monthlySeries = MONTH_SHORT.map((mes, idx) => ({
      mes,
      iniciados: monthlyIniciados[idx],
      ejecutados: monthlyEjecutados[idx],
      cumplieron: monthlyCumplieron[idx],
    }));

    const componentCoverage = Object.entries(compCounts)
      .map(([label, cantidad]) => ({
        label,
        cantidad,
        pct: total > 0 ? Number(((cantidad / total) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.cantidad - a.cantidad);

    const porMicrored = Array.from(mrMap.values())
      .map((m) => ({
        ...m,
        microredShort: m.microred === 'San José de Lourdes' ? 'S.J. Lourdes' : m.microred,
        pctCumple: m.total > 0 ? Number(((m.cumple / m.total) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.pctCumple - a.pctCumple);

    const bdayWindowRaw = String(req.query.bdayWindow || '15').toLowerCase();
    const bdayWindow: 'hoy' | '7' | '15' =
      bdayWindowRaw === 'hoy' || bdayWindowRaw === '0'
        ? 'hoy'
        : bdayWindowRaw === '7'
        ? '7'
        : '15';
    const bdayFiltered = bdayList.filter((b) =>
      bdayWindow === 'hoy' ? b.days === 0 : bdayWindow === '7' ? b.days <= 7 : b.days <= 15
    );
    const bdayLimit = Math.min(60, Math.max(6, Number(req.query.bdayLimit || 24)));
    const bdayFilteredTotal = bdayFiltered.length;
    const bdayTotalPages = Math.max(1, Math.ceil(bdayFilteredTotal / bdayLimit));
    const bdayPage = Math.min(bdayTotalPages, Math.max(1, Number(req.query.bdayPage || 1)));
    const bdayStart = (bdayPage - 1) * bdayLimit;

    const birthdayAlerts = {
      total: bdayTotal,
      hoy: bdayHoy,
      prox7Dias: bdayProx7,
      sinCumplir: bdaySinCumplir,
      window: bdayWindow,
      filteredTotal: bdayFilteredTotal,
      page: bdayPage,
      totalPages: bdayTotalPages,
      items: bdayFiltered.slice(bdayStart, bdayStart + bdayLimit).map((b) => ({
        ...expandNominalPatientRow(b.row, b.idx),
        diasRestantes: b.days,
        edadCumplir: b.edadCumplir,
        diaMesCumple: b.diaMesCumple,
        condicionSeguimiento: b.condicion,
      })),
    };

    const outRows = filtered
      .slice(start, start + safeLimit)
      .map((r, i) => expandNominalPatientRow(r, start + i));

    res.json({
      manifest: dataset.manifest,
      rows: outRows,
      total,
      page: safePage,
      totalPages,
      stats: {
        total,
        semaforoCounts: { verde, ambar, naranja, rojo },
        conditionCounts: {
          cumple: cumpleCount,
          noCumple: noCumpleCount,
          sinAtenciones: sinAtencionesCount,
        },
        monthlySeries,
        componentCoverage,
        porMicrored,
        birthdayAlerts,
      },
    });
  });

  app.get('/api/datasets/public/pacientes-nominal/export', async (req: Request, res: Response) => {
    const dataset = readCachedDataset('nominal_pacientes', 'nominal_pacientes.json');
    const filtered = filterNominalRowsServer('pacientes', dataset.rows, req.query);
    if (filtered.length === 0) {
      res.status(404).json({ error: 'No hay registros que coincidan con los filtros seleccionados.' });
      return;
    }

    const EXPORT_ACTIVITY_COLS: [number, string][] = [
      [8, 'PAI Iniciado'], [9, 'PAI Ejecutado'],
      [10, 'Valoración Clínica'], [11, 'Examen de Laboratorio'], [12, 'Factor de Riesgo'],
      [13, 'Presión Arterial'], [14, 'Valor Sistólico'], [15, 'Valor Diastólico'], [16, 'Consejería EVS'],
      [17, 'Evaluación Nutricional'], [18, 'Riesgo Nutricional'], [19, 'IMC'], [20, 'Consejería Alimentación Saludable'],
      [21, 'Evaluación Oral'], [22, 'Higiene Oral 1'], [23, 'Higiene Oral 2'],
      [24, 'Asesoría Nutricional 1'], [25, 'Asesoría Nutricional 2'], [26, 'Profilaxis Dental 1'], [27, 'Profilaxis Dental 2'],
      [28, 'Consejería Salud Mental'], [29, 'Tamizaje VIF'], [30, 'Tamizaje Alcohol y Drogas'], [31, 'Tamizaje Trastornos Depresivos'],
      [32, 'Agudeza Visual'], [33, 'Valor Ojo Derecho'], [34, 'Valor Ojo Izquierdo'], [35, 'Consejería Salud Ocular'],
      [36, 'Consejería SSR'], [37, 'Atención Planificación Familiar'], [38, 'Método Anticonceptivo'],
      [39, 'Riesgo Reproductivo'], [40, 'Consejería Planificación Familiar'],
      [41, 'VPH'], [42, 'IVAA'], [43, 'PAP'], [44, 'Mama'], [45, 'Próstata'], [46, 'Colon y Recto'], [47, 'Piel'],
      [48, 'Consejería Pre Test VIH'], [49, 'Tamizaje VIH/Sífilis'], [50, 'Consejería VIH'],
      [51, 'Sintomático Respiratorio'], [52, '1ra muestra TBC'], [53, '2da muestra TBC'],
      [54, 'Sesiones Demostrativas'], [55, 'Sesiones Educativas'],
    ];

    const maxExport = Math.min(filtered.length, 60000);
    const exportRows = new Array<Record<string, unknown>>(maxExport);
    for (let i = 0; i < maxExport; i++) {
      const raw = filtered[i];
      const isCompact = 'mr' in raw && 'ip' in raw;
      const vals = (
        isCompact
          ? raw.cv && typeof raw.cv === 'object'
            ? raw.cv
            : {}
          : raw.actividadesValores && typeof raw.actividadesValores === 'object'
          ? raw.actividadesValores
          : {}
      ) as Record<string, string>;
      const gRaw = isCompact ? raw.g : undefined;
      const sem = String((isCompact ? raw.sm : raw.semaforo) || 'rojo');
      const rowObj: Record<string, unknown> = {
        'N.º': i + 1,
        DNI: isCompact ? raw.dni ?? '—' : raw.dni ?? '—',
        'Apellidos y Nombres': isCompact ? raw.n ?? 'Paciente' : raw.apellidosNombres ?? 'Paciente',
        'Fecha Nac.': isCompact ? raw.fn || '—' : raw.fechaNacimiento || '—',
        Edad: Number((isCompact ? raw.e : raw.edad) ?? 0),
        Género: isCompact
          ? gRaw === 'F'
            ? 'Femenino'
            : gRaw === 'M'
            ? 'Masculino'
            : 'No especificado'
          : raw.genero ?? 'No especificado',
        Microred: (isCompact ? raw.mr : raw.microred) || 'San Ignacio',
        'Establecimiento de Salud': (isCompact ? raw.ip : raw.establecimiento) || '—',
        Dirección: (isCompact ? raw.d : raw.direccion) || '—',
        'Mes Cumpleaños': (isCompact ? raw.mc : raw.mesCumpleanos) || 'Sin dato',
        'Condición Paquete': (isCompact ? raw.cp : raw.condicionPaquete) || 'NO CUMPLE',
      };
      for (let c = 0; c < EXPORT_ACTIVITY_COLS.length; c++) {
        const [colIdx, label] = EXPORT_ACTIVITY_COLS[c];
        rowObj[label] = vals[String(colIdx)] || '';
      }
      rowObj['Act. Prog.'] = Number((isCompact ? raw.pr : raw.actividadesProgramadas) ?? 12);
      rowObj['Act. Realizadas'] = Number((isCompact ? raw.re : raw.actividadesRealizadas) ?? 0);
      rowObj['Act. Pendientes'] = Number((isCompact ? raw.pe : raw.actividadesPendientes) ?? 0);
      rowObj['Detalle Pendientes'] = (isCompact ? raw.lp : raw.listaPendientes) || '—';
      rowObj['% Cumplimiento'] = `${Number((isCompact ? raw.pc : raw.porcentajeCumplimiento) ?? 0)}%`;
      rowObj['Semáforo'] =
        sem === 'verde'
          ? 'VERDE - COMPLETO'
          : sem === 'ambar'
          ? 'ÁMBAR - PARCIAL'
          : sem === 'naranja'
          ? 'NARANJA - EN RIESGO'
          : 'ROJO - PENDIENTE';
      rowObj['Estado'] = (isCompact ? raw.es : raw.estadoSeguimiento) || 'Pendiente';
      exportRows[i] = rowObj;
    }

    const activeFilters: string[] = [];
    for (const [k, v] of Object.entries(req.query)) {
      const val = String(v || '').trim();
      if (
        val &&
        val !== 'Todas' &&
        val !== 'Todos' &&
        !['page', 'limit', 'bdayWindow', 'bdayPage', 'bdayLimit'].includes(k)
      ) {
        activeFilters.push(`${k}: ${val}`);
      }
    }

    try {
      const buf = await buildStyledNominalWorkbookBuffer(exportRows, {
        sheetName: 'Seguimiento_Nominal',
        title: 'Seguimiento Nominal del Adulto — RIS San Ignacio',
        filtersSummary: activeFilters.length ? activeFilters.join(' | ') : 'Todos los registros',
      });
      const fname = `RIS_San_Ignacio_Seguimiento_Nominal_${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
      res.send(buf);
    } catch (err) {
      console.error('Error generando Excel seguimiento nominal:', err);
      res.status(500).json({ error: 'No se pudo generar el archivo Excel.' });
    }
  });

  // --- SIR DIRESA Cajamarca Proxy Endpoints (Strictly Allowlisted) ---
  app.get('/api/sir/filtros', async (_req: Request, res: Response) => {
    try {
      const data = await fetchSirUpstream('filtros', {});
      res.json({ source: 'SIR DIRESA Cajamarca', fetchedAt: new Date().toISOString(), data });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'No se pudo consultar filtros de SIR DIRESA Cajamarca.',
      });
    }
  });

  app.get('/api/sir/periodo-reciente', async (_req: Request, res: Response) => {
    try {
      const data = await fetchSirUpstream('periodo_reciente', {});
      res.json({ source: 'SIR DIRESA Cajamarca', fetchedAt: new Date().toISOString(), data });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Error consultando periodo reciente SIR.',
      });
    }
  });

  app.get('/api/sir/proceso-control', async (req: Request, res: Response) => {
    try {
      const curso = (req.query.curso as string | undefined) || '5';
      const rawMes = String(req.query.mes || '').trim();
      const params: Record<string, string | undefined> = {
        anio: req.query.anio as string | undefined,
        curso,
      };
      if (curso === '2') {
        params.subcurso = (req.query.subcurso as string | undefined) || '0';
      }
      if (rawMes && rawMes.toUpperCase() !== 'TODOS') {
        params.mes = rawMes;
      }
      const data = await fetchSirUpstream('proceso_control', params);
      res.json({ source: 'SIR DIRESA Cajamarca', fetchedAt: new Date().toISOString(), data });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Error consultando fecha de procesamiento SIR.',
      });
    }
  });

  const handleSirFilteredEndpoint = async (
    endpoint: string,
    req: Request,
    res: Response
  ): Promise<void> => {
    try {
      const curso = (req.query.curso as string | undefined) || '5';
      const rawNivel = req.query.nivel as string | undefined;
      const nivel = rawNivel === 'ipress' ? 'eess' : rawNivel;
      const rawMes = String(req.query.mes || '').trim();
      const mesParam = rawMes && rawMes.toUpperCase() !== 'TODOS' ? rawMes : undefined;
      const renipress = (req.query.renipress as string | undefined) || undefined;
      const puertaEntrada =
        (req.query.puerta_entrada as string | undefined) ||
        (req.query.puerta as string | undefined) ||
        undefined;
      const data = await fetchSirUpstream(endpoint, {
        curso,
        subcurso: curso === '2' ? (req.query.subcurso as string | undefined) || '0' : undefined,
        anio: req.query.anio as string | undefined,
        mes: mesParam,
        provincia: req.query.provincia as string | undefined,
        distrito: req.query.distrito as string | undefined,
        red: req.query.red as string | undefined,
        microred: req.query.microred as string | undefined,
        renipress,
        ris: req.query.ris as string | undefined,
        zona: req.query.zona as string | undefined,
        puerta_entrada: puertaEntrada,
        categoria: req.query.categoria as string | undefined,
        grupo_etario: req.query.grupo_etario as string | undefined,
        indicador: req.query.indicador as string | undefined,
        nivel,
      });
      res.json({ source: 'SIR DIRESA Cajamarca', fetchedAt: new Date().toISOString(), data });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : `No se pudo consultar ${endpoint} en SIR DIRESA Cajamarca.`,
      });
    }
  };

  app.get('/api/sir/resumen', (req, res) => void handleSirFilteredEndpoint('resumen', req, res));
  app.get('/api/sir/cmi', (req, res) => void handleSirFilteredEndpoint('cmi', req, res));
  app.get('/api/sir/grafica', (req, res) => void handleSirFilteredEndpoint('grafica', req, res));
  app.get('/api/sir/tendencia', (req, res) => void handleSirFilteredEndpoint('tendencia', req, res));

  app.get('/api/sir/ficha', async (req: Request, res: Response) => {
    try {
      const indicador = String(req.query.indicador || '').trim();
      if (!indicador) {
        res.status(400).json({ error: 'ID de indicador requerido.' });
        return;
      }
      const data = await fetchSirUpstream('ficha', { indicador });
      res.json({ source: 'SIR DIRESA Cajamarca', fetchedAt: new Date().toISOString(), data });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Error consultando ficha técnica SIR.',
      });
    }
  });

  // --- Vite Middleware (Dev) or Static Assets (Prod) ---
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Servidor Curso de Vida Adulto RIS San Ignacio escuchando en http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Error fatal al iniciar servidor:', err);
  process.exit(1);
});
