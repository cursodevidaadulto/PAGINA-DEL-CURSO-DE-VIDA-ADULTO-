import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { AnimatePresence, motion } from 'motion/react';
import { AdminModule } from './components/AdminModule';
import { AuthModal } from './components/AuthModal';
import { DriveDocumentPreviewModal } from './components/DriveDocumentPreviewModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { IndicatorsModule } from './components/IndicatorsModule';
import { MorbiditiesModule } from './components/MorbiditiesModule';
import { PatientsModule } from './components/PatientsModule';
import { QualityModule } from './components/QualityModule';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import {
  auth,
  clearDriveAccessToken,
  getDriveAccessToken,
  signInWithGoogleDrive,
  testConnection,
} from './firebase';
import {
  derivePlatformStatusFromFirestore,
  ensureUserProfile,
  fetchAllPublicManifests,
  fetchDriveCatalog,
  fetchDriveSyncStates,
  saveDriveCatalogToFirestore,
} from './services/firestoreService';
import {
  listDriveRepositoryFiles,
  syncDriveModulesToFirestore,
} from './services/googleDriveService';
import {
  AdminSessionState,
  DriveDocumentItem,
  DriveSyncState,
  ModuleId,
  PlatformStatusInfo,
  PublicManifest,
  PublicModuleKey,
  UserProfile,
} from './types';

function MainApp() {
  const [activeModule, setActiveModule] = useState<ModuleId>('indicadores');
  const [indicatorMicroredFilter, setIndicatorMicroredFilter] = useState<string | undefined>(
    undefined
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [manifests, setManifests] = useState<Partial<Record<PublicModuleKey, PublicManifest>>>({});
  const [platformStatus, setPlatformStatus] = useState<PlatformStatusInfo | null>(null);

  // Google Drive state
  const [driveAccessToken, setDriveAccessToken] = useState<string | null>(getDriveAccessToken());
  const [driveFiles, setDriveFiles] = useState<DriveDocumentItem[]>([]);
  const [driveSyncStates, setDriveSyncStates] = useState<Record<string, DriveSyncState>>({});
  const [syncingDrive, setSyncingDrive] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<DriveDocumentItem | null>(null);
  const autoSyncCheckedRef = useRef(false);

  // Admin access derives strictly from Google Firebase Auth profile
  const adminSession: AdminSessionState = useMemo(
    () => ({
      initialized: true,
      authenticated: user?.role === 'admin',
      username: user?.role === 'admin' ? user.email || user.displayName : null,
      token: null,
    }),
    [user]
  );

  // Direct Firestore refresh (manifests, Drive catalog, sync state) — works unauthenticated!
  const refreshFromFirestore = useCallback(async () => {
    const [fsManRes, catalogRes, syncStatesRes] = await Promise.allSettled([
      fetchAllPublicManifests(),
      fetchDriveCatalog(),
      fetchDriveSyncStates(),
    ]);

    const nextManifests = fsManRes.status === 'fulfilled' ? fsManRes.value : {};
    const nextSyncStates = syncStatesRes.status === 'fulfilled' ? syncStatesRes.value : {};

    if (fsManRes.status === 'fulfilled') {
      setManifests(nextManifests);
    }
    if (catalogRes.status === 'fulfilled') {
      setDriveFiles(catalogRes.value);
    }
    if (syncStatesRes.status === 'fulfilled') {
      setDriveSyncStates(nextSyncStates);
    }
    if (fsManRes.status === 'fulfilled' || syncStatesRes.status === 'fulfilled') {
      setPlatformStatus(
        derivePlatformStatusFromFirestore(
          fsManRes.status === 'fulfilled' ? nextManifests : {},
          nextSyncStates
        )
      );
    }
  }, []);

  const syncDriveWithToken = useCallback(
    async (
      token: string,
      profile: UserProfile | null,
      options?: { autoPublishChanged?: boolean }
    ): Promise<DriveDocumentItem[]> => {
      setSyncingDrive(true);
      setSyncError(null);
      try {
        const files = await listDriveRepositoryFiles(
          token,
          profile?.displayName || profile?.email || 'Administrador RIS'
        );
        setDriveFiles(files);

        if (profile?.role === 'admin') {
          await saveDriveCatalogToFirestore(
            files,
            profile.displayName || profile.email
          ).catch(() => {});

          if (options?.autoPublishChanged) {
            setIsPublishing(true);
            try {
              const res = await syncDriveModulesToFirestore({
                accessToken: token,
                user: profile,
                modules: ['morbilidades', 'calidad', 'pacientes', 'indicadores'],
                force: false,
                existingFiles: files,
              });
              const anyPublished = Object.values(res.modules).some(
                (m) => m.status === 'published'
              );
              if (anyPublished) {
                await refreshFromFirestore();
              } else {
                const states = await fetchDriveSyncStates().catch(() => ({}));
                setDriveSyncStates(states);
              }
            } finally {
              setIsPublishing(false);
            }
          } else {
            const states = await fetchDriveSyncStates().catch(() => ({}));
            setDriveSyncStates(states);
          }
        }

        return files;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'No se pudo consultar la carpeta compartida en Google Drive.';
        setSyncError(msg);
        throw err;
      } finally {
        setSyncingDrive(false);
      }
    },
    [refreshFromFirestore]
  );

  useEffect(() => {
    void testConnection();
    void refreshFromFirestore();

    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        setUser(null);
        autoSyncCheckedRef.current = false;
        clearDriveAccessToken();
        setDriveAccessToken(null);
        return;
      }
      try {
        const profile = await ensureUserProfile(fbUser);
        setUser(profile);
      } catch (err) {
        console.error('No se pudo sincronizar el perfil del usuario:', err);
      }
    });

    return () => unsub();
  }, [refreshFromFirestore]);

  // Automatic silent Drive freshness check once per admin session when OAuth token is present
  useEffect(() => {
    if (
      user?.role === 'admin' &&
      driveAccessToken &&
      !autoSyncCheckedRef.current &&
      !syncingDrive
    ) {
      autoSyncCheckedRef.current = true;
      void syncDriveWithToken(driveAccessToken, user, { autoPublishChanged: true }).catch(
        () => {}
      );
    }
  }, [user, driveAccessToken, syncingDrive, syncDriveWithToken]);

  const handleGoogleSignIn = async () => {
    const { user: fbUser, accessToken } = await signInWithGoogleDrive();
    const profile = await ensureUserProfile(fbUser);
    setUser(profile);
    if (accessToken) {
      setDriveAccessToken(accessToken);
      if (profile.role === 'admin') {
        autoSyncCheckedRef.current = true;
        void syncDriveWithToken(accessToken, profile, { autoPublishChanged: true }).catch(
          () => {}
        );
      }
    }
  };

  const handleConnectAndSyncDrive = async (): Promise<DriveDocumentItem[] | void> => {
    setSyncError(null);
    if (driveAccessToken) {
      try {
        return await syncDriveWithToken(driveAccessToken, user);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (!/401|invalid authentication|expired|credentials/i.test(msg)) {
          throw err;
        }
        clearDriveAccessToken();
        setDriveAccessToken(null);
      }
    }
    try {
      setSyncingDrive(true);
      const { user: fbUser, accessToken } = await signInWithGoogleDrive();
      const profile = await ensureUserProfile(fbUser);
      setUser(profile);
      if (accessToken) {
        setDriveAccessToken(accessToken);
        return await syncDriveWithToken(accessToken, profile);
      }
      setSyncError('No se obtuvo autorización de lectura de Google Drive.');
    } catch (err) {
      setSyncError(
        err instanceof Error ? err.message : 'No se pudo conectar con Google Drive.'
      );
      throw err;
    } finally {
      setSyncingDrive(false);
    }
  };

  const handleDisconnectDrive = () => {
    clearDriveAccessToken();
    setDriveAccessToken(null);
    setSyncError(null);
  };

  const handleSignOut = async () => {
    await signOut(auth);
    autoSyncCheckedRef.current = false;
    clearDriveAccessToken();
    setDriveAccessToken(null);
    setUser(null);
  };

  const handleNavigate = (module: ModuleId, microredFilter?: string) => {
    if (module === 'indicadores') {
      setIndicatorMicroredFilter(microredFilter);
    }
    setActiveModule(module);
  };

  return (
    <div className="h-screen overflow-hidden bg-[#F8F7F2] text-[#102A43] flex">
      <Sidebar
        activeModule={activeModule}
        onSelectModule={(mod) => handleNavigate(mod)}
        user={user}
        adminSession={adminSession}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onOpenAuth={() => setAuthModalOpen(true)}
        onSignOut={handleSignOut}
      />

      <div className="flex-1 min-w-0 flex flex-col h-screen overflow-hidden">
        <TopBar
          activeModule={activeModule}
          user={user}
          adminSession={adminSession}
          platformStatus={platformStatus}
          isPublishing={isPublishing || syncingDrive}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenAuth={() => setAuthModalOpen(true)}
        />

        <main className="flex-1 overflow-y-auto px-3 sm:px-6 lg:px-8 py-5 pb-24 md:pb-8">
          <div className="max-w-[1440px] w-full mx-auto">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeModule}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              >
                {activeModule === 'indicadores' && (
                  <IndicatorsModule
                    manifest={manifests.indicadores}
                    initialMicrored={indicatorMicroredFilter}
                    driveFiles={driveFiles}
                    manualDocs={[]}
                    onPreviewFile={setPreviewFile}
                  />
                )}
                {activeModule === 'pacientes' && (
                  <PatientsModule
                    manifest={manifests.pacientes_resumen}
                    user={user}
                    adminSession={adminSession}
                    onOpenAuth={() => setAuthModalOpen(true)}
                    driveFiles={driveFiles}
                    manualDocs={[]}
                    onPreviewFile={setPreviewFile}
                  />
                )}
                {activeModule === 'calidad' && (
                  <QualityModule
                    manifest={manifests.calidad_resumen}
                    user={user}
                    adminSession={adminSession}
                    onOpenAuth={() => setAuthModalOpen(true)}
                    driveFiles={driveFiles}
                    manualDocs={[]}
                    onPreviewFile={setPreviewFile}
                  />
                )}
                {activeModule === 'morbilidades' && (
                  <MorbiditiesModule
                    manifest={manifests.morbilidades}
                    driveFiles={driveFiles}
                    manualDocs={[]}
                    onPreviewFile={setPreviewFile}
                  />
                )}
                {activeModule === 'admin' && (
                  <AdminModule
                    user={user}
                    adminSession={adminSession}
                    onGoogleSignIn={handleGoogleSignIn}
                    onSignOut={handleSignOut}
                    onOpenAuth={() => setAuthModalOpen(true)}
                    onDataPublished={refreshFromFirestore}
                    onPublishProgressChange={setIsPublishing}
                    driveFiles={driveFiles}
                    driveSyncStates={driveSyncStates}
                    driveConnected={Boolean(driveAccessToken)}
                    driveAccessToken={driveAccessToken}
                    syncingDrive={syncingDrive}
                    syncError={syncError}
                    onConnectAndSyncDrive={handleConnectAndSyncDrive}
                    onDisconnectDrive={handleDisconnectDrive}
                    onPreviewFile={setPreviewFile}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
      </div>

      <AuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        user={user}
        onGoogleSignIn={handleGoogleSignIn}
        onSignOut={handleSignOut}
      />

      <DriveDocumentPreviewModal
        file={previewFile}
        driveAccessToken={driveAccessToken}
        onClose={() => setPreviewFile(null)}
        onConnectDrive={async () => {
          await handleConnectAndSyncDrive();
        }}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainApp />
    </ErrorBoundary>
  );
}
