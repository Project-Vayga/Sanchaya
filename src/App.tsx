import React, { useEffect, useRef, useState } from 'react';
import { EMPTY_KOSH_SESSION, EMPTY_VAULT, SMART_SHELF_UNSORTED, SMART_SHELF_VIDEOS } from './data/seedVault';
import { deleteFileBlob, listLocalBlobIds, loadFileBlob, loadVault, saveFileBlob, savePrivateProgressEntry, saveVault } from './lib/storage';
import {
  fetchOpenRouterImageModels,
  fetchOpenRouterLiveModels,
  getBundledCatalog,
  loadKoshCatalog,
} from './lib/koshCatalog';
import {
  clearCachedGoogleAuth,
  getCachedGoogleAuth,
  loadKoshPrefs,
  loadLegacyOpenRouterKey,
  requestGoogleDriveToken,
  saveKoshPrefs,
  extractInviteCodeFromInput,
  tryAutoUnlockSavedSession,
} from './lib/koshVault';
import {
  checkDriveStaleness,
  downloadCloudItemBlob,
  exportLocalBackupJson,
  mergeVaultStates,
  parseLocalBackupJson,
  pushVaultOnlyToGoogleDrive,
  syncVaultWithGoogleDrive,
  createTeamDriveFolder,
  getDriveFolderInfo,
  parseDriveFolderId,
  syncTeamVaultFolder,
  type StaleCloudReport,
} from './lib/driveSync';
import {
  koshAutoTagAndDescribe,
  koshBundleImportEnrich,
  koshGenerateBespokeSvgCover,
  koshGenerateManthanSynthesis,
  koshGenerateMaterialSummary,
  koshGenerateRasterCoverArt,
} from './lib/koshRouter';
import { reExtractPdfCoverFromBlob } from './lib/coverGenerator';
import { useDevicePosture } from './lib/posture';
import { createRelocatedConfig } from './lib/vaultSync';
import { clipWebOrYouTubeUrl, extractYouTubeVideoId, importLocalFile, type ParsedImportResult } from './lib/importer';
import { subscribeAndroidShare, type SharedAndroidImage } from './lib/nativeBridge';
import { scanSingleFeed } from './lib/feedScanner';
import { resolveFormatPresets } from './lib/formatPresets';
import type {
  BlogFeedSubscription,
  BookmarkItem,
  CloudProvider,
  ContentBlock,
  CoverMode,
  FormatPreset,
  GateStatus,
  HighlightColor,
  HighlightRect,
  HighlightStyle,
  KoshCatalog,
  KoshCatalogModel,
  KoshPrefs,
  KoshRuntimeSession,
  MaterialSummary,
  PageBookmark,
  ReaderPrefs,
  SanchayaItem,
  ShrutiVoiceNote,
  SketchStroke,
  SortMode,
  VaultState,
  TeamVaultConnection,
  ViewMode,
} from './types/sanchaya';
import { TopBar } from './components/TopBar';
import { ShelvesScreen } from './components/ShelvesScreen';
import { FolderScreen } from './components/FolderScreen';
import { BookmarksScreen } from './components/BookmarksScreen';
import { ReaderScreen, type ReadingCheckpoint } from './components/ReaderScreen';
import { MandalaScreen } from './components/MandalaScreen';
import { ImportModal } from './components/ImportModal';
import { KoshModal } from './components/KoshModal';
import { ExportModal } from './components/ExportModal';
import { FormatterModal } from './components/FormatterModal';
import { EditMaterialModal } from './components/EditMaterialModal';
import { SummaryModal } from './components/SummaryModal';
import { AboutModal } from './components/AboutModal';
import { ShareModal } from './components/ShareModal';
import { SearchModal, type SearchJumpTarget } from './components/SearchModal';
import type { SearchScope } from './lib/searchEngine';

type Screen = 'shelves' | 'folder' | 'bookmarks' | 'reader' | 'mandala';
type ActiveModal = 'none' | 'import' | 'kosh' | 'export' | 'share' | 'search' | 'tags' | 'formatter' | 'edit' | 'summary' | 'about';

interface NavSnapshot {
  app: 'sanchaya';
  screen: Screen;
  folderTag: string;
  itemId: string;
  modal: ActiveModal;
}

const SORT_ORDER: SortMode[] = ['recent', 'frequent', 'alpha', 'pinned'];

export const App: React.FC = () => {
  const [vault, setVault] = useState<VaultState>(EMPTY_VAULT);
  const [hydrated, setHydrated] = useState(false);

  // Full Yantra Kosh State
  const [koshCatalog, setKoshCatalog] = useState<KoshCatalog>(() => getBundledCatalog());
  const [catalogSource, setCatalogSource] = useState<'live' | 'cache' | 'bundled'>('bundled');
  const [liveOrModels, setLiveOrModels] = useState<KoshCatalogModel[]>([]);
  const [liveOrImageModels, setLiveOrImageModels] = useState<KoshCatalogModel[]>([]);
  const [koshPrefs, setKoshPrefs] = useState<KoshPrefs>(() => loadKoshPrefs());
  const [koshSession, setKoshSession] = useState<KoshRuntimeSession>(() => {
    const legacyKey = loadLegacyOpenRouterKey();
    if (legacyKey) {
      return {
        accessMode: 'owned',
        vaultName: 'Migrated Device Key',
        vaultSource: 'local',
        keys: { openrouter: legacyKey },
        rawPayload: null,
      };
    }
    return EMPTY_KOSH_SESSION;
  });

  // Navigation & Modal State
  const [screen, setScreen] = useState<Screen>('shelves');
  const [activeShelfKey, setActiveShelfKey] = useState<string>('');
  const [activeItemId, setActiveItemId] = useState<string>('');
  const [editingItemId, setEditingItemId] = useState<string>('');
  const [summaryItemId, setSummaryItemId] = useState<string>('');
  const [shareItemId, setShareItemId] = useState<string>('');
  const [activeModal, setActiveModal] = useState<ActiveModal>('none');
  const [importDefaultMode, setImportDefaultMode] = useState<'file' | 'url' | 'manual' | 'feeds'>('file');
  const [prefillShare, setPrefillShare] = useState<{ url?: string; title?: string; text?: string; images?: SharedAndroidImage[] } | null>(null);
  const [pendingInviteCode, setPendingInviteCode] = useState<string | null>(null);
  const [exportInitialIds, setExportInitialIds] = useState<string[]>([]);
  const [searchModalScope, setSearchModalScope] = useState<SearchScope>('library');
  const [searchModalInitialQuery, setSearchModalInitialQuery] = useState<string>('');
  const [readerJumpRequest, setReaderJumpRequest] = useState<{ pageNumber?: number; blockIndex?: number; quote?: string; nonce: number } | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [scanningFeeds, setScanningFeeds] = useState(false);
  const scanningFeedsRef = useRef(false);
  const lastFeedScanAtRef = useRef(0);
  const [syncStatusText, setSyncStatusText] = useState<string | null>(null);
  const [staleCloudAlert, setStaleCloudAlert] = useState<StaleCloudReport | null>(null);
  const [googleAuth, setGoogleAuth] = useState(() => getCachedGoogleAuth());
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const vaultRef = useRef<VaultState>(EMPTY_VAULT);
  const syncingRef = useRef(false);
  const sessionPulledRef = useRef(false);
  const skipNextAutoPushRef = useRef(true);
  const editVersionRef = useRef(0);
  const pendingFollowUpPushRef = useRef(false);
  const hasUnsyncedChangesRef = useRef(false);
  const lastStaleCheckAtRef = useRef(0);
  const prevScreenRef = useRef<Screen>('shelves');
  const [busyShelfName, setBusyShelfName] = useState<string | null>(null);
  const [downloadingBmId, setDownloadingBmId] = useState<string | null>(null);
  const [globalToast, setGlobalToast] = useState<string | null>(null);

  const lastRootBackRef = useRef<number>(0);
  const posture = useDevicePosture();

  const notify = (msg: string) => {
    setGlobalToast(msg);
    window.setTimeout(() => setGlobalToast(null), 3200);
  };

  // Load Vault + Auto-Unlock remembered Yantra Kosh Vault + Sync Live Catalog & Image Models
  useEffect(() => {
    loadVault().then((loaded) => {
      vaultRef.current = loaded;
      setVault(loaded);
      if (loaded.koshProcessBindings) {
        setKoshPrefs((prev) => {
          const merged = {
            ...prev,
            bindings: { ...prev.bindings, ...loaded.koshProcessBindings },
            autoTagOnImport:
              typeof loaded.koshAutoTagOnImport === 'boolean' ? loaded.koshAutoTagOnImport : prev.autoTagOnImport,
            autoSvgCoverWhenMissing:
              typeof loaded.koshAutoSvgCoverWhenMissing === 'boolean'
                ? loaded.koshAutoSvgCoverWhenMissing
                : prev.autoSvgCoverWhenMissing,
          };
          saveKoshPrefs(merged);
          return merged;
        });
      }
      setHydrated(true);
      const cached = getCachedGoogleAuth();
      if (cached) setGoogleAuth(cached);
      if (loaded.vaultConfig.provider === 'google' && cached?.accessToken && !sessionPulledRef.current) {
        window.setTimeout(() => {
          runGoogleDriveSync({ interactive: false, quiet: true }).catch(() => {});
        }, 500);
      }
    });
    tryAutoUnlockSavedSession().then((restored) => {
      if (restored) setKoshSession(restored);
    });
    loadKoshCatalog(false).then((res) => {
      setKoshCatalog(res.catalog);
      setCatalogSource(res.source);
    });
    fetchOpenRouterLiveModels().then((list) => {
      if (list.length > 0) setLiveOrModels(list);
    });
    fetchOpenRouterImageModels().then((list) => {
      if (list.length > 0) setLiveOrImageModels(list);
    });
  }, []);

  useEffect(() => {
    vaultRef.current = vault;
    if (hydrated) saveVault(vault);
  }, [vault, hydrated]);

  // Rule 2 & 3: Detect any local change and queue PUSH-ONLY to Google Drive (NEVER pulls back into open screen!)
  useEffect(() => {
    if (!hydrated || vault.vaultConfig.provider !== 'google') return;
    if (skipNextAutoPushRef.current) {
      skipNextAutoPushRef.current = false;
      return;
    }
    editVersionRef.current += 1;
    hasUnsyncedChangesRef.current = true;
    const cached = getCachedGoogleAuth();
    if (!cached?.accessToken) return;

    const timer = window.setTimeout(() => {
      if (syncingRef.current) {
        pendingFollowUpPushRef.current = true;
      } else {
        pushChangesToDrive({ quiet: true }).catch(() => {});
      }
    }, 2400);
    return () => window.clearTimeout(timer);
  }, [
    hydrated,
    vault.items,
    vault.bookmarks,
    vault.feeds,
    vault.folders,
    vault.readerPrefs,
    vault.readerPrefsUpdatedAt,
    vault.formatPresetsUpdatedAt,
    vault.koshPrefsUpdatedAt,
    vault.mandalaNodes,
    vault.manthanCards,
    vault.vaultConfig.provider,
  ]);

  // Rule 2, 3, 5: Exiting a Material immediately flushes PUSH-ONLY (re-entering never triggers a pull-in!)
  useEffect(() => {
    const wasReader = prevScreenRef.current === 'reader';
    prevScreenRef.current = screen;
    if (!hydrated || !wasReader || screen === 'reader') return;
    if (vaultRef.current.vaultConfig.provider !== 'google') return;
    const cached = getCachedGoogleAuth();
    if (!cached?.accessToken) return;
    if (!hasUnsyncedChangesRef.current) return;

    const timer = window.setTimeout(() => {
      if (syncingRef.current) {
        pendingFollowUpPushRef.current = true;
      } else {
        pushChangesToDrive({ quiet: true }).catch(() => {});
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [screen, hydrated]);

  // Background flush (push-only) & Foreground lightweight staleness probe (detects simultaneous iPad/Pixel edits without auto-pulling!)
  useEffect(() => {
    const onVisChange = () => {
      if (vaultRef.current.vaultConfig.provider !== 'google') return;
      const cached = getCachedGoogleAuth();
      if (!cached?.accessToken) return;

      if (document.visibilityState === 'hidden') {
        if (hasUnsyncedChangesRef.current && !syncingRef.current) {
          pushChangesToDrive({ quiet: true }).catch(() => {});
        }
      } else if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (sessionPulledRef.current && !syncingRef.current && now - lastStaleCheckAtRef.current > 20_000) {
          lastStaleCheckAtRef.current = now;
          probeDriveStaleness().catch(() => {});
        }
        if (
          navigator.onLine !== false &&
          (vaultRef.current.feeds || []).some((f) => !f.paused) &&
          Date.now() - lastFeedScanAtRef.current > 30 * 60_000
        ) {
          scanAllFollowedFeeds(true).catch(() => {});
        }
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, []);

  // Anchored In-App Back History Stack
  useEffect(() => {
    const rootSnap: NavSnapshot = { app: 'sanchaya', screen: 'shelves', folderTag: '', itemId: '', modal: 'none' };
    try {
      window.history.replaceState({ app: 'sanchaya-guard' }, '');
      window.history.pushState(rootSnap, '');
    } catch {
      // Ignore
    }

    const onPopState = (e: PopStateEvent) => {
      const st = e.state as (NavSnapshot | { app?: string }) | null;
      if (st && 'screen' in st && st.app === 'sanchaya') {
        setScreen(st.screen);
        setActiveShelfKey(st.folderTag);
        setActiveItemId(st.itemId);
        setActiveModal(st.modal);
        return;
      }

      const now = Date.now();
      if (now - lastRootBackRef.current > 2400) {
        lastRootBackRef.current = now;
        try {
          window.history.pushState(rootSnap, '');
        } catch {
          // Ignore
        }
        setScreen('shelves');
        setActiveModal('none');
        notify('At Sanchaya Library — press back again to exit');
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const pushSnapshot = (next: Partial<NavSnapshot>) => {
    const snap: NavSnapshot = {
      app: 'sanchaya',
      screen: next.screen ?? screen,
      folderTag: next.folderTag ?? activeShelfKey,
      itemId: next.itemId ?? activeItemId,
      modal: next.modal ?? activeModal,
    };
    setScreen(snap.screen);
    setActiveShelfKey(snap.folderTag);
    setActiveItemId(snap.itemId);
    setActiveModal(snap.modal);
    try {
      window.history.pushState(snap, '');
    } catch {
      // Ignore
    }
  };

  const stepBack = () => {
    if (activeModal !== 'none') {
      try { window.history.back(); } catch { setActiveModal('none'); }
      return;
    }
    if (screen !== 'shelves') {
      try { window.history.back(); } catch { setScreen(screen === 'reader' && activeShelfKey ? 'folder' : 'shelves'); }
    }
  };

  // Soft-keyboard aware viewport tracking (Android Fold APK + iOS/iPadOS Safari PWA)
  useEffect(() => {
    const vv = window.visualViewport;
    const syncViewport = () => {
      const h = vv ? vv.height : window.innerHeight;
      document.documentElement.style.setProperty('--vvh', `${Math.round(h)}px`);
      const kbOpen = vv ? window.innerHeight - vv.height > 120 : false;
      document.body.classList.toggle('kb-open', kbOpen);
    };
    const onFocusIn = (ev: FocusEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (target.matches('input, textarea, select') && target.closest('.modal-sheet')) {
        window.setTimeout(() => {
          try {
            target.scrollIntoView({ block: 'center', behavior: 'smooth' });
          } catch {
            // Ignore
          }
        }, 220);
      }
    };
    syncViewport();
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);
    window.addEventListener('resize', syncViewport);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
      window.removeEventListener('resize', syncViewport);
      document.removeEventListener('focusin', onFocusIn);
      document.body.classList.remove('kb-open');
    };
  }, []);

  // 1-tap Shared Kosh Invite deep link (#invite=YKINV1:... or ?invite=...) + OS Share Sheet
  useEffect(() => {
    const rawHashOrSearch = `${window.location.hash || ''} ${window.location.search || ''}`;
    if (/(?:[#?&])invite=/i.test(rawHashOrSearch) || rawHashOrSearch.includes('YKINV1')) {
      const extractedInvite = extractInviteCodeFromInput(rawHashOrSearch);
      if (extractedInvite && extractedInvite.startsWith('YKINV1:')) {
        setPendingInviteCode(extractedInvite);
        pushSnapshot({ modal: 'kosh' });
        window.history.replaceState(null, '', window.location.pathname);
      }
    }

    const params = new URLSearchParams(window.location.search);
    const sharedUrl = params.get('url') || undefined;
    const sharedTitle = params.get('title') || undefined;
    const sharedText = params.get('text') || undefined;
    if (sharedUrl || sharedText) {
      const extractedUrl = sharedUrl || sharedText?.match(/https?:\/\/\S+/)?.[0];
      setPrefillShare({ url: extractedUrl, title: sharedTitle, text: extractedUrl ? undefined : sharedText });
      setImportDefaultMode(extractedUrl ? 'url' : 'manual');
      pushSnapshot({ modal: 'import' });
      window.history.replaceState(null, '', window.location.pathname);
    }

    return subscribeAndroidShare((incoming) => {
      if ((incoming.images && incoming.images.length > 0) || incoming.url || incoming.text) {
        setPrefillShare(incoming);
        setImportDefaultMode(incoming.images && incoming.images.length > 0 ? 'file' : incoming.url ? 'url' : 'manual');
        pushSnapshot({ modal: 'import' });
      }
    });
  }, []);

  const activeItem = vault.items.find((i) => i.id === activeItemId);
  const editingItem = vault.items.find((i) => i.id === editingItemId);
  const summaryItem = vault.items.find((i) => i.id === summaryItemId);
  const shareItem = vault.items.find((i) => i.id === shareItemId);
  const koshKeyCount = Object.keys(koshSession.keys).filter((k) => Boolean(koshSession.keys[k])).length;
  const koshUnlocked = koshSession.accessMode !== 'locked' && koshKeyCount > 0;
  const existingShelfNames = [...vault.folders]
    .sort((a, b) => (b.lastActiveAt || '').localeCompare(a.lastActiveAt || ''))
    .map((f) => f.tag);

  const shelfDisplayName =
    activeShelfKey === SMART_SHELF_VIDEOS
      ? 'Videos'
      : activeShelfKey === SMART_SHELF_UNSORTED
      ? 'Unsorted'
      : activeShelfKey;

  const shelfItems = vault.items.filter((it) => {
    if (activeShelfKey === SMART_SHELF_VIDEOS) return it.kind === 'video';
    if (activeShelfKey === SMART_SHELF_UNSORTED) return it.tags.length === 0 && it.kind !== 'video';
    return it.tags.includes(activeShelfKey);
  });

  const ensureGoogleToken = async (interactive = true): Promise<string> => {
    const cached = getCachedGoogleAuth();
    if (cached?.accessToken) {
      setGoogleAuth(cached);
      return cached.accessToken;
    }
    if (!interactive) throw new Error('AUTH_NEEDED');
    const token = await requestGoogleDriveToken(koshPrefs.googleClientId, '');
    const fresh = getCachedGoogleAuth();
    if (fresh) setGoogleAuth(fresh);
    return token;
  };

  // Read-only staleness check: compares Drive modifiedTime against this device without pulling or overwriting anything
  const probeDriveStaleness = async () => {
    if (syncingRef.current) return;
    const cached = getCachedGoogleAuth();
    if (!cached?.accessToken) return;
    try {
      const res = await checkDriveStaleness({
        accessToken: cached.accessToken,
        localVault: vaultRef.current,
      });
      if (res.stale && res.report) {
        setStaleCloudAlert(res.report);
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'AUTH_EXPIRED') {
        clearCachedGoogleAuth();
        setGoogleAuth(null);
      }
    }
  };

  // Push-only sync: pushes local changes to Drive WITHOUT ever pulling remote settings back into your open screen.
  // If another device wrote to Drive with a later timestamp, halts safely and raises the staleness warning!
  const pushChangesToDrive = async (opts: { quiet?: boolean } = {}) => {
    if (syncingRef.current) {
      pendingFollowUpPushRef.current = true;
      return;
    }
    const cached = getCachedGoogleAuth();
    if (!cached?.accessToken) return;

    syncingRef.current = true;
    setSyncing(true);
    setSyncStatusText('Pushing changes to Drive…');
    const startedEditVer = editVersionRef.current;

    try {
      const res = await pushVaultOnlyToGoogleDrive({
        accessToken: cached.accessToken,
        localVault: vaultRef.current,
        onProgress: (msg) => setSyncStatusText(msg),
      });

      if (res.status === 'stale' && res.staleReport) {
        setStaleCloudAlert(res.staleReport);
        if (!opts.quiet) {
          notify('Newer changes detected on Google Drive — tap Sync Newer Only to pull them safely.');
        }
        return;
      }

      // Pure metadata update ONLY: never touches live items, blocks, readerPrefs, or readerOverrides!
      if (editVersionRef.current === startedEditVer) {
        hasUnsyncedChangesRef.current = false;
      } else {
        pendingFollowUpPushRef.current = true;
      }
      setStaleCloudAlert(null);

      skipNextAutoPushRef.current = true;
      setVault((prev) => {
        const next: VaultState = {
          ...prev,
          vaultConfig: {
            ...prev.vaultConfig,
            driveFolderId: res.folderId,
            driveFilesFolderId: res.filesFolderId,
            driveLibraryFileId: res.libraryFileId || prev.vaultConfig.driveLibraryFileId,
            driveModifiedTime: res.remoteModifiedTime || prev.vaultConfig.driveModifiedTime,
            lastSyncedAt: res.syncedAt,
          },
          items:
            Object.keys(res.uploadedDriveFileIds).length > 0
              ? prev.items.map((it) => {
                  const upId = res.uploadedDriveFileIds[it.id];
                  return upId && !it.driveFileId ? { ...it, driveFileId: upId } : it;
                })
              : prev.items,
        };
        vaultRef.current = next;
        return next;
      });

      if (!opts.quiet) {
        notify(`Saved changes to My Drive/${res.folderName}/`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Drive push failed.';
      if (msg === 'AUTH_EXPIRED') {
        clearCachedGoogleAuth();
        setGoogleAuth(null);
        if (!opts.quiet) notify('Google session expired — tap Sync to reconnect.');
      } else if (!opts.quiet) {
        notify(msg);
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
      setSyncStatusText(null);
      if (pendingFollowUpPushRef.current) {
        pendingFollowUpPushRef.current = false;
        if (vaultRef.current.vaultConfig.provider === 'google' && getCachedGoogleAuth()?.accessToken) {
          window.setTimeout(() => {
            pushChangesToDrive({ quiet: true }).catch(() => {});
          }, 300);
        }
      }
    }
  };

  // Selective pull-merge + push: runs ONCE at session entry / fresh login, OR when user explicitly taps "Sync Newer Only" / Sync
  const runGoogleDriveSync = async (opts: {
    interactive?: boolean;
    quiet?: boolean;
    overrideFolderName?: string;
  } = {}) => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    setSyncStatusText('Connecting to Google Drive…');
    const startedEditVer = editVersionRef.current;

    try {
      const token = await ensureGoogleToken(opts.interactive !== false);
      const latestAuth = getCachedGoogleAuth();
      const baseVault = vaultRef.current;
      const workingVault: VaultState = opts.overrideFolderName
        ? {
            ...baseVault,
            vaultConfig: createRelocatedConfig('google', opts.overrideFolderName, baseVault.vaultConfig),
          }
        : baseVault;

      const res = await syncVaultWithGoogleDrive({
        accessToken: token,
        localVault: workingVault,
        googleEmail: latestAuth?.email,
        onProgress: (msg) => setSyncStatusText(msg),
      });

      sessionPulledRef.current = true;
      setStaleCloudAlert(null);

      // If the user edited live state during the network call, re-merge against LIVE vaultRef so live edits ALWAYS win!
      if (editVersionRef.current !== startedEditVer) {
        const localBlobIds = await listLocalBlobIds();
        const reMerged = mergeVaultStates(vaultRef.current, res.mergedVault, localBlobIds);
        reMerged.vaultConfig = {
          ...vaultRef.current.vaultConfig,
          ...res.mergedVault.vaultConfig,
        };
        skipNextAutoPushRef.current = true;
        vaultRef.current = reMerged;
        setVault(reMerged);
        pendingFollowUpPushRef.current = true;
      } else {
        skipNextAutoPushRef.current = true;
        hasUnsyncedChangesRef.current = false;
        vaultRef.current = res.mergedVault;
        setVault(res.mergedVault);
        if (res.mergedVault.koshProcessBindings) {
          setKoshPrefs((prev) => {
            const nextP = {
              ...prev,
              bindings: { ...prev.bindings, ...res.mergedVault.koshProcessBindings },
              autoTagOnImport:
                typeof res.mergedVault.koshAutoTagOnImport === 'boolean'
                  ? res.mergedVault.koshAutoTagOnImport
                  : prev.autoTagOnImport,
              autoSvgCoverWhenMissing:
                typeof res.mergedVault.koshAutoSvgCoverWhenMissing === 'boolean'
                  ? res.mergedVault.koshAutoSvgCoverWhenMissing
                  : prev.autoSvgCoverWhenMissing,
            };
            saveKoshPrefs(nextP);
            return nextP;
          });
        }
      }

      if (!opts.quiet) {
        const parts: string[] = [];
        if (res.pulledNewItems > 0) parts.push(`+${res.pulledNewItems} new`);
        if (res.pulledUpdatedItems > 0) parts.push(`↻${res.pulledUpdatedItems} updated`);
        if (res.pulledNewBookmarks > 0) parts.push(`+${res.pulledNewBookmarks} bookmark${res.pulledNewBookmarks === 1 ? '' : 's'}`);
        if (res.uploadedBlobs > 0) parts.push(`↑${res.uploadedBlobs} file${res.uploadedBlobs === 1 ? '' : 's'}`);
        notify(`Synced with My Drive/${res.folderName}/${parts.length > 0 ? ` (${parts.join(', ')})` : ''}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Drive sync failed.';
      if (msg === 'AUTH_EXPIRED') {
        clearCachedGoogleAuth();
        setGoogleAuth(null);
        if (!opts.quiet) notify('Google session expired — tap Sync to reconnect.');
      } else if (msg !== 'AUTH_NEEDED' && !opts.quiet) {
        notify(msg);
      }
      if (!opts.quiet) throw err;
    } finally {
      syncingRef.current = false;
      setSyncing(false);
      setSyncStatusText(null);
      if (pendingFollowUpPushRef.current) {
        pendingFollowUpPushRef.current = false;
        if (vaultRef.current.vaultConfig.provider === 'google' && getCachedGoogleAuth()?.accessToken) {
          window.setTimeout(() => {
            pushChangesToDrive({ quiet: true }).catch(() => {});
          }, 300);
        }
      }
    }
  };

  const commitFeedPulledItems = (newItems: SanchayaItem[], updatedFeedMap: Map<string, BlogFeedSubscription>) => {
    const now = new Date().toISOString();
    setVault((prev) => {
      const folderMap = new Map(prev.folders.map((f) => [f.tag, f]));
      for (const it of newItems) {
        for (const tag of it.tags) {
          const ex = folderMap.get(tag);
          if (ex) folderMap.set(tag, { ...ex, usageCount: ex.usageCount + 1, lastActiveAt: now });
          else folderMap.set(tag, { tag, pinned: false, usageCount: 1, lastActiveAt: now });
        }
      }
      const nextFeeds = (prev.feeds || []).map((f) => updatedFeedMap.get(f.id) || f);
      return {
        ...prev,
        folders: Array.from(folderMap.values()),
        items: newItems.length > 0 ? [...newItems, ...prev.items] : prev.items,
        feeds: nextFeeds,
      };
    });
  };

  const scanAllFollowedFeeds = async (quiet = false) => {
    if (scanningFeedsRef.current) return;
    const activeFeeds = (vaultRef.current.feeds || []).filter((f) => !f.paused);
    if (activeFeeds.length === 0) {
      if (!quiet) notify('No active followed blogs to scan.');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (!quiet) notify('Offline — connect to the internet to check blogs.');
      return;
    }
    scanningFeedsRef.current = true;
    setScanningFeeds(true);
    lastFeedScanAtRef.current = Date.now();
    try {
      const existingUrls = new Set(
        vaultRef.current.items.map((it) => it.sourceUrl).filter((u): u is string => Boolean(u))
      );
      const allNew: SanchayaItem[] = [];
      const updatedMap = new Map<string, BlogFeedSubscription>();

      for (const feed of activeFeeds) {
        try {
          const res = await scanSingleFeed(feed, existingUrls);
          updatedMap.set(feed.id, res.updatedFeed);
          for (const it of res.newItems) {
            if (it.sourceUrl) existingUrls.add(it.sourceUrl);
            allNew.push(it);
          }
        } catch {
          // Skip a failing feed without blocking other blogs
        }
      }

      if (updatedMap.size > 0) {
        commitFeedPulledItems(allNew, updatedMap);
      }

      if (allNew.length > 0) {
        notify(`Pulled ${allNew.length} new article${allNew.length === 1 ? '' : 's'} from followed blogs`);
      } else if (!quiet) {
        notify('All followed blogs are up to date.');
      }
    } finally {
      scanningFeedsRef.current = false;
      setScanningFeeds(false);
    }
  };

  // Run one quiet background blog scan 4 seconds after launch if user has followed blogs
  useEffect(() => {
    if (!hydrated) return;
    const hasActive = (vaultRef.current.feeds || []).some((f) => !f.paused);
    if (!hasActive || navigator.onLine === false) return;
    if (Date.now() - lastFeedScanAtRef.current < 30 * 60_000) return;
    const tId = window.setTimeout(() => {
      scanAllFollowedFeeds(true).catch(() => {});
    }, 4000);
    return () => window.clearTimeout(tId);
  }, [hydrated]);

  const ensureGoogleTokenForTeam = async (): Promise<string> => {
    const cached = getCachedGoogleAuth();
    if (cached?.accessToken && cached.expiresAt > Date.now() + 90_000 && cached.teamScope) {
      return cached.accessToken;
    }
    const token = await requestGoogleDriveToken(koshPrefs.googleClientId, 'consent', true);
    const fresh = getCachedGoogleAuth();
    if (fresh) setGoogleAuth(fresh);
    return token;
  };

  const syncTeamVaultsNow = async (onlyTeamId?: string, quiet = false) => {
    const targets = (vaultRef.current.teamVaults || []).filter((tv) =>
      onlyTeamId ? tv.id === onlyTeamId : !tv.paused
    );
    if (targets.length === 0) return;

    const token = await ensureGoogleTokenForTeam();
    const userEmail = getCachedGoogleAuth()?.email || vaultRef.current.vaultConfig.googleEmail || 'member';
    let syncedCount = 0;

    for (const tv of targets) {
      const res = await syncTeamVaultFolder({
        accessToken: token,
        teamVault: tv,
        allLocalItems: vaultRef.current.items,
        deletedItemIds: vaultRef.current.deletedItemIds || {},
        currentUserEmail: userEmail,
        onProgress: (m) => setSyncStatusText(m),
      });
      setVault((prev) => {
        const nonThisTeam = prev.items.filter((it) => it.vaultId !== tv.id);
        const folderMap = new Map(prev.folders.map((f) => [f.tag, f]));
        const now = new Date().toISOString();
        for (const it of res.mergedTeamItems) {
          for (const tag of it.tags) {
            if (!folderMap.has(tag)) {
              folderMap.set(tag, { tag, pinned: false, usageCount: 1, lastActiveAt: now });
            }
          }
        }
        return {
          ...prev,
          folders: Array.from(folderMap.values()),
          teamVaults: (prev.teamVaults || []).map((x) => (x.id === tv.id ? res.updatedVault : x)),
          items: [...res.mergedTeamItems, ...nonThisTeam],
        };
      });
      syncedCount++;
    }
    setSyncStatusText('');
    if (!quiet && syncedCount > 0) {
      notify(`Synced ${syncedCount} team vault${syncedCount === 1 ? '' : 's'}`);
    }
  };

  const handleJoinTeamVault = async (folderLinkOrId: string, label?: string) => {
    const folderId = parseDriveFolderId(folderLinkOrId);
    const token = await ensureGoogleTokenForTeam();
    const info = await getDriveFolderInfo(token, folderId);
    const existing = (vaultRef.current.teamVaults || []).find((tv) => tv.driveFolderId === info.id);
    const tv: TeamVaultConnection = existing || {
      id: `team-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: (label || info.name || 'Team Vault').trim(),
      driveFolderId: info.id,
      driveFolderName: info.name,
      lastSyncedAt: null,
      createdAt: new Date().toISOString(),
    };
    if (!existing) {
      const nextVault = { ...vaultRef.current, teamVaults: [...(vaultRef.current.teamVaults || []), tv] };
      vaultRef.current = nextVault;
      setVault(nextVault);
    }
    await syncTeamVaultsNow(tv.id, true);
    notify(`Connected Team Vault "${tv.name}"`);
  };

  const handleCreateTeamVault = async (name: string): Promise<string> => {
    const token = await ensureGoogleTokenForTeam();
    const created = await createTeamDriveFolder(token, name);
    const tv: TeamVaultConnection = {
      id: `team-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: created.name,
      driveFolderId: created.id,
      driveFolderName: created.name,
      lastSyncedAt: null,
      createdAt: new Date().toISOString(),
    };
    const nextVault = { ...vaultRef.current, teamVaults: [...(vaultRef.current.teamVaults || []), tv] };
    vaultRef.current = nextVault;
    setVault(nextVault);
    await syncTeamVaultsNow(tv.id, true);
    notify(`Created Team Vault "${tv.name}"`);
    return created.webViewLink;
  };

  const handleRemoveTeamVault = (teamVaultId: string) => {
    setVault((prev) => ({
      ...prev,
      teamVaults: (prev.teamVaults || []).filter((tv) => tv.id !== teamVaultId),
      items: prev.items.filter((it) => it.vaultId !== teamVaultId),
      activeVaultFilter: prev.activeVaultFilter === teamVaultId ? 'all' : prev.activeVaultFilter,
    }));
    notify('Disconnected Team Vault');
  };

  const handleJumpToSearchResult = async (target: SearchJumpTarget) => {
    if (screen !== 'reader' || activeItemId !== target.itemId) {
      await openItem(target.itemId);
    }
    setReaderJumpRequest({
      pageNumber: target.pageNumber,
      blockIndex: target.blockIndex,
      quote: target.quote,
      nonce: Date.now(),
    });
  };

  const triggerSync = () => {
    if (vault.vaultConfig.provider !== 'google') {
      pushSnapshot({ modal: 'kosh' });
      return;
    }
    runGoogleDriveSync({ interactive: true, quiet: false }).catch(() => {});
  };

  const handleDownloadCloudItem = async (itemId: string): Promise<boolean> => {
    const target = vaultRef.current.items.find((i) => i.id === itemId);
    if (!target) return false;
    if (target.storage !== 'cloud-only') return true;
    if (!target.driveFileId) {
      setVault((prev) => ({
        ...prev,
        items: prev.items.map((it) => (it.id === itemId ? { ...it, storage: 'local' } : it)),
      }));
      return true;
    }

    setBusyItemId(itemId);
    try {
      const token = await ensureGoogleToken(true);
      notify(`Downloading ${target.sourceFileName || target.title} from Google Drive…`);
      const ok = await downloadCloudItemBlob(token, target);
      if (ok) {
        setVault((prev) => ({
          ...prev,
          items: prev.items.map((it) => (it.id === itemId ? { ...it, storage: 'local', hasLocalBlob: true } : it)),
        }));
        notify('Downloaded offline');
      }
      return ok;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not download file from Drive.';
      if (msg === 'AUTH_EXPIRED') {
        clearCachedGoogleAuth();
        setGoogleAuth(null);
        notify('Google session expired — tap again to reconnect and download.');
      } else {
        notify(msg);
      }
      return false;
    } finally {
      setBusyItemId(null);
    }
  };

  const handleDownloadAllCloudFiles = async () => {
    const pending = vaultRef.current.items.filter((i) => i.storage === 'cloud-only' && i.driveFileId);
    if (pending.length === 0) return;
    setSyncing(true);
    try {
      const token = await ensureGoogleToken(true);
      let done = 0;
      for (const it of pending) {
        setSyncStatusText(`Downloading ${done + 1}/${pending.length}: ${it.title.slice(0, 28)}…`);
        await downloadCloudItemBlob(token, it);
        done++;
        setVault((prev) => ({
          ...prev,
          items: prev.items.map((x) => (x.id === it.id ? { ...x, storage: 'local', hasLocalBlob: true } : x)),
        }));
      }
      notify(`Downloaded ${done} file${done === 1 ? '' : 's'} for offline reading`);
    } finally {
      setSyncing(false);
      setSyncStatusText(null);
    }
  };

  const handleImportBackupFile = async (file: File) => {
    const raw = await file.text();
    const parsed = parseLocalBackupJson(raw);
    const localBlobIds = await listLocalBlobIds();
    const merged = mergeVaultStates(vaultRef.current, parsed, localBlobIds);
    vaultRef.current = merged;
    setVault(merged);
    notify(`Imported backup (${merged.items.length} materials, ${merged.bookmarks.length} bookmarks)`);
  };

  const handleCreateShelf = (name: string) => {
    const clean = name.trim();
    if (!clean) return;
    const now = new Date().toISOString();
    setVault((prev) => {
      if (prev.folders.some((f) => f.tag.toLowerCase() === clean.toLowerCase())) return prev;
      return {
        ...prev,
        folders: [{ tag: clean, pinned: false, usageCount: 1, lastActiveAt: now }, ...prev.folders],
      };
    });
    notify(`Created Shelf "${clean}"`);
  };

  const handleRenameShelf = (oldName: string, newName: string) => {
    const clean = newName.trim();
    if (!clean || clean === oldName) return;
    setVault((prev) => {
      const merged = prev.folders.some((f) => f.tag === clean);
      const nextFolders = merged
        ? prev.folders.filter((f) => f.tag !== oldName)
        : prev.folders.map((f) => (f.tag === oldName ? { ...f, tag: clean } : f));
      const nextItems = prev.items.map((it) => ({
        ...it,
        tags: Array.from(new Set(it.tags.map((t) => (t === oldName ? clean : t)))),
      }));
      return { ...prev, folders: nextFolders, items: nextItems };
    });
    if (activeShelfKey === oldName) setActiveShelfKey(clean);
    notify(`Renamed Shelf to "${clean}"`);
  };

  const handleDeleteShelf = (name: string) => {
    setVault((prev) => ({
      ...prev,
      folders: prev.folders.filter((f) => f.tag !== name),
      items: prev.items.map((it) => ({ ...it, tags: it.tags.filter((t) => t !== name) })),
    }));
    if (activeShelfKey === name) pushSnapshot({ screen: 'shelves', folderTag: '' });
    notify(`Removed Shelf "${name}" (materials kept safe)`);
  };

  const handleGenerateShelfCover = async (shelfName: string) => {
    if (!koshUnlocked) {
      notify('Unlock AI Keys to generate $0 AI Shelf Cover.');
      pushSnapshot({ modal: 'kosh' });
      return;
    }
    setBusyShelfName(shelfName);
    try {
      const taggedTitles = vault.items.filter((i) => i.tags.includes(shelfName)).map((i) => i.title).slice(0, 4).join('; ');
      const svgUri = await koshGenerateBespokeSvgCover(
        `Shelf: ${shelfName}`,
        taggedTitles ? `Curated shelf containing: ${taggedTitles}` : `Curated study shelf for ${shelfName}`,
        [shelfName],
        koshCatalog,
        koshPrefs,
        koshSession
      );
      setVault((prev) => ({
        ...prev,
        folders: prev.folders.map((f) =>
          f.tag === shelfName ? { ...f, customCoverDataUrl: svgUri, coverSource: 'ai-svg' } : f
        ),
      }));
      notify(`AI Shelf cover saved for "${shelfName}"`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Shelf cover generation failed.');
    }
    setBusyShelfName(null);
  };

  const handleSetShelfEmblem = (shelfName: string, emblemId: string) => {
    const now = new Date().toISOString();
    setVault((prev) => ({
      ...prev,
      folders: prev.folders.map((f) =>
        f.tag === shelfName
          ? {
              ...f,
              emblemId,
              customCoverDataUrl: undefined,
              coverCreditName: undefined,
              coverCreditUrl: undefined,
              coverSource: 'emblem',
              coverUpdatedAt: now,
            }
          : f
      ),
    }));
    notify(`Updated subject emblem for "${shelfName}"`);
  };

  const handleUploadShelfCover = (
    shelfName: string,
    dataUrl: string,
    source: 'photo-search' | 'upload' = 'upload',
    credit?: { name?: string; url?: string }
  ) => {
    const now = new Date().toISOString();
    setVault((prev) => ({
      ...prev,
      folders: prev.folders.map((f) =>
        f.tag === shelfName
          ? {
              ...f,
              customCoverDataUrl: dataUrl,
              coverSource: source,
              coverCreditName: credit?.name,
              coverCreditUrl: credit?.url,
              coverUpdatedAt: now,
            }
          : f
      ),
    }));
    notify(`Saved cover photo for "${shelfName}"`);
  };

  const handleResetShelfCover = (shelfName: string) => {
    const now = new Date().toISOString();
    setVault((prev) => ({
      ...prev,
      folders: prev.folders.map((f) =>
        f.tag === shelfName
          ? {
              ...f,
              emblemId: undefined,
              customCoverDataUrl: undefined,
              coverCreditName: undefined,
              coverCreditUrl: undefined,
              coverSource: 'emblem',
              coverUpdatedAt: now,
            }
          : f
      ),
    }));
    notify(`Reset "${shelfName}" to color-coded editorial cover`);
  };

  const handleRemoveItemFromShelf = (itemId: string, shelfTag: string) => {
    const now = new Date().toISOString();
    setVault((prev) => ({
      ...prev,
      items: prev.items.map((it) =>
        it.id === itemId
          ? {
              ...it,
              tags: it.tags.filter((t) => t !== shelfTag),
              contentUpdatedAt: now,
              updatedAt: now,
            }
          : it
      ),
    }));
    notify(`Removed from "${shelfTag}" (kept intact in other shelves)`);
  };

  const handleSendToBuiltInMandala = (selectedItems: SanchayaItem[]) => {
    setVault((prev) => {
      const existingLabels = new Set(prev.mandalaNodes.map((n) => n.label));
      const newNodes = [...prev.mandalaNodes];
      selectedItems.forEach((it) => {
        const titleLabel = it.title.slice(0, 38) + (it.title.length > 38 ? '…' : '');
        if (!existingLabels.has(titleLabel)) {
          existingLabels.add(titleLabel);
          newNodes.push({
            id: `n-mat-${it.id}-${Date.now()}`,
            label: titleLabel,
            sourceItemId: it.id,
            x: 14 + ((newNodes.length * 19) % 60),
            y: 16 + ((newNodes.length * 21) % 58),
            kind: 'idea',
          });
        }
        it.highlights.slice(0, 6).forEach((h) => {
          const qLabel = h.quote.slice(0, 36) + (h.quote.length > 36 ? '…' : '');
          if (!existingLabels.has(qLabel)) {
            existingLabels.add(qLabel);
            newNodes.push({
              id: `n-hl-${h.id}`,
              label: qLabel,
              sourceItemId: it.id,
              x: 14 + ((newNodes.length * 17) % 62),
              y: 18 + ((newNodes.length * 23) % 58),
              kind: 'quote',
            });
          }
        });
      });
      return { ...prev, mandalaNodes: newNodes };
    });
    pushSnapshot({ screen: 'mandala', modal: 'none' });
    notify(`Loaded ${selectedItems.length} material(s) into Mandala Studio`);
  };


  const applyMaterialPatch = (
    itemId: string,
    patch: { title?: string; author?: string; description?: string; tags?: string[] }
  ) => {
    const now = new Date().toISOString();
    setVault((prev) => {
      const cleanTags = patch.tags ? Array.from(new Set(patch.tags.map((t) => t.trim()).filter(Boolean))) : undefined;
      const updatedItems = prev.items.map((it) =>
        it.id === itemId
          ? {
              ...it,
              title: patch.title !== undefined ? patch.title : it.title,
              author: patch.author !== undefined ? patch.author : it.author,
              description: patch.description !== undefined ? patch.description : it.description,
              tags: cleanTags !== undefined ? cleanTags : it.tags,
              contentUpdatedAt: now,
              updatedAt: now,
            }
          : it
      );
      const map = new Map(prev.folders.map((f) => [f.tag, f]));
      (cleanTags || []).forEach((tag) => {
        const ex = map.get(tag);
        if (ex) map.set(tag, { ...ex, lastActiveAt: now });
        else map.set(tag, { tag, pinned: false, usageCount: 1, lastActiveAt: now });
      });
      return { ...prev, items: updatedItems, folders: Array.from(map.values()) };
    });
  };

  const handleSetCoverMode = (itemId: string, mode: CoverMode) => {
    setVault((prev) => ({
      ...prev,
      items: prev.items.map((it) => {
        if (it.id !== itemId) return it;
        const resolvedUrl =
          mode === 'custom'
            ? it.customCoverDataUrl
            : mode === 'native'
            ? it.nativeCoverDataUrl
            : mode === 'ai-svg'
            ? it.aiSvgCoverDataUrl
            : mode === 'ai-raster'
            ? it.aiRasterCoverDataUrl
            : undefined;
        const ts = new Date().toISOString();
        return { ...it, activeCoverMode: mode, coverDataUrl: resolvedUrl, contentUpdatedAt: ts, updatedAt: ts };
      }),
    }));
  };

  const handleSetCustomCover = async (itemId: string, dataUrl: string) => {
    const ts = new Date().toISOString();
    setVault((prev) => ({
      ...prev,
      items: prev.items.map((it) =>
        it.id === itemId
          ? {
              ...it,
              customCoverDataUrl: dataUrl,
              coverDataUrl: dataUrl,
              activeCoverMode: 'custom',
              coverSource: 'ai',
              contentUpdatedAt: ts,
              updatedAt: ts,
            }
          : it
      ),
    }));
    notify('Custom cover saved (original cover preserved)');
  };

  const handleRestoreOriginalCover = async (itemId: string) => {
    const target = vault.items.find((i) => i.id === itemId);
    if (!target) return;

    let restored = target.nativeCoverDataUrl;
    if (!restored && target.materialType === 'PDF' && target.hasLocalBlob) {
      setBusyItemId(itemId);
      const blob = await loadFileBlob(itemId);
      if (blob) restored = await reExtractPdfCoverFromBlob(blob);
      setBusyItemId(null);
    }
    if (!restored && target.materialType === 'YT') {
      const ytId = extractYouTubeVideoId(target.videoUrl || target.sourceUrl || '');
      if (ytId) restored = `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
    }

    if (!restored) {
      notify('No original cover embedded in this material.');
      return;
    }

    setVault((prev) => ({
      ...prev,
      items: prev.items.map((it) =>
        it.id === itemId
          ? {
              ...it,
              nativeCoverDataUrl: restored,
              coverDataUrl: restored,
              activeCoverMode: 'native',
              coverSource: 'native',
            }
          : it
      ),
    }));
    notify('Original cover restored');
  };

  const handleGenerateSvgCover = async (itemId: string) => {
    const target = vault.items.find((i) => i.id === itemId);
    if (!target) return;
    if (!koshUnlocked) {
      notify('Unlock AI Keys to generate $0 AI SVG covers.');
      pushSnapshot({ modal: 'kosh' });
      return;
    }
    setBusyItemId(itemId);
    try {
      const svgUri = await koshGenerateBespokeSvgCover(
        target.title,
        target.description,
        target.tags,
        koshCatalog,
        koshPrefs,
        koshSession
      );
      setVault((prev) => ({
        ...prev,
        items: prev.items.map((it) =>
          it.id === itemId
            ? {
                ...it,
                aiSvgCoverDataUrl: svgUri,
                coverDataUrl: svgUri,
                activeCoverMode: 'ai-svg',
                contentUpdatedAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              }
            : it
        ),
      }));
      notify('Free AI SVG cover saved (original cover kept safe)');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'SVG cover generation failed.');
      throw err;
    } finally {
      setBusyItemId(null);
    }
  };

  const handleGenerateRasterCover = async (itemId: string) => {
    const target = vault.items.find((i) => i.id === itemId);
    if (!target) return;
    if (!koshUnlocked) {
      notify('Unlock AI Keys first.');
      pushSnapshot({ modal: 'kosh' });
      return;
    }
    setBusyItemId(itemId);
    try {
      const dataUrl = await koshGenerateRasterCoverArt(
        target.title,
        target.description,
        target.tags[0] || 'Library',
        koshCatalog,
        koshPrefs,
        koshSession
      );
      setVault((prev) => ({
        ...prev,
        items: prev.items.map((it) =>
          it.id === itemId
            ? {
                ...it,
                aiRasterCoverDataUrl: dataUrl,
                coverDataUrl: dataUrl,
                activeCoverMode: 'ai-raster',
                contentUpdatedAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              }
            : it
        ),
      }));
      notify('AI raster cover saved (original cover kept safe)');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Raster cover failed.');
      throw err;
    } finally {
      setBusyItemId(null);
    }
  };

  const runKoshAutoTag = async (item: SanchayaItem) => {
    if (!koshUnlocked) {
      notify('Unlock AI Keys to run AI auto-tagging.');
      pushSnapshot({ modal: 'kosh' });
      return;
    }
    setBusyItemId(item.id);
    try {
      const noteText = (item.notes || []).map((n) => n.text).join('\n');
      const excerpt = [
        `Type: ${item.materialType}`,
        `Source: ${item.author}`,
        noteText ? `Notes: ${noteText}` : '',
        item.paragraphs.slice(0, 8).join('\n'),
      ]
        .filter(Boolean)
        .join('\n');
      const res = await koshAutoTagAndDescribe(
        item.title,
        excerpt,
        existingShelfNames,
        koshCatalog,
        koshPrefs,
        koshSession
      );
      const mergedTags = res.tags.length > 0 ? Array.from(new Set([...item.tags, ...res.tags])) : item.tags;
      applyMaterialPatch(item.id, {
        tags: mergedTags,
        description: res.description || item.description,
      });
      notify(res.tags.length > 0 ? `Tagged: ${res.tags.join(', ')}` : 'Updated summary');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'AI auto-tagging failed.');
    }
    setBusyItemId(null);
  };

  const handleAutoOrganizeShelf = async () => {
    if (!koshUnlocked) {
      notify('Unlock AI Keys to auto-organize this Shelf.');
      pushSnapshot({ modal: 'kosh' });
      return;
    }
    for (const it of shelfItems.slice(0, 5)) {
      await runKoshAutoTag(it);
    }
  };

  const openItem = async (itemId: string) => {
    const target = vaultRef.current.items.find((i) => i.id === itemId);
    if (target && target.storage === 'cloud-only' && target.driveFileId) {
      const downloaded = await handleDownloadCloudItem(itemId);
      if (!downloaded) return;
    }
    setVault((prev) => ({
      ...prev,
      items: prev.items.map((it) => (it.id === itemId ? { ...it, lastOpenedAt: new Date().toISOString() } : it)),
    }));
    setSearchOpen(false);
    setSearchQuery('');
    pushSnapshot({ screen: 'reader', itemId, modal: 'none' });
  };

  const openSummaryModal = (itemId: string) => {
    setSummaryItemId(itemId);
    pushSnapshot({ modal: 'summary' });
  };

  const handleSaveMaterialSummary = (itemId: string, blurb: string, summary: MaterialSummary) => {
    setVault((prev) => ({
      ...prev,
      items: prev.items.map((it) =>
        it.id === itemId ? { ...it, description: blurb || it.description, summary, contentUpdatedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } : it
      ),
    }));
    notify('Summary saved offline');
  };

  const handleGenerateMaterialSummary = async (itemId: string) => {
    const target = vault.items.find((i) => i.id === itemId);
    if (!target) return;
    if (!koshUnlocked) {
      notify('Unlock AI Keys to generate a reading brief.');
      pushSnapshot({ modal: 'kosh' });
      return;
    }
    setBusyItemId(itemId);
    try {
      const res = await koshGenerateMaterialSummary(target, koshCatalog, koshPrefs, koshSession);
      setVault((prev) => ({
        ...prev,
        items: prev.items.map((it) =>
          it.id === itemId
            ? { ...it, description: res.blurb || it.description, summary: res.summary, contentUpdatedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
            : it
        ),
      }));
      notify('Summary & blurb saved offline');
    } finally {
      setBusyItemId(null);
    }
  };

  const openEditModal = (itemId: string) => {
    setEditingItemId(itemId);
    pushSnapshot({ modal: 'edit' });
  };

  const openShareModal = (itemId: string) => {
    setShareItemId(itemId);
    pushSnapshot({ modal: 'share' });
  };

  const handleCreatePlainNoteFromHighlights = (title: string, body: string) => {
    const id = `note-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const now = new Date().toISOString();
    const paragraphs = body.split(/\n+/).map((p) => p.trim()).filter(Boolean);
    const noteTag = 'Highlights';
    const created: SanchayaItem = {
      id,
      title: title.trim() || 'Highlights Note',
      description: paragraphs[0]?.slice(0, 112) || 'Extracted highlights note',
      author: 'Personal Note',
      kind: 'document',
      materialType: 'TXT',
      tags: [noteTag],
      shelfId: 'all',
      storage: 'local',
      sizeLabel: `${Math.max(1, Math.round(body.length / 1024))} KB`,
      progress: 0,
      lastPage: 1,
      bookmarked: false,
      lastOpenedAt: now,
      contentUpdatedAt: now,
      updatedAt: now,
      language: 'en',
      coverSeed: Math.floor(Math.random() * 900) + 100,
      activeCoverMode: 'procedural',
      coverSource: 'procedural',
      paragraphs,
      blocks: paragraphs.map((text) => ({ type: 'p', text })),
      highlights: [],
      pageBookmarks: [],
      notes: [],
      sketches: [],
    };
    setVault((prev) => {
      const hasTag = prev.folders.some((f) => f.tag === noteTag);
      return {
        ...prev,
        folders: hasTag
          ? prev.folders.map((f) => (f.tag === noteTag ? { ...f, usageCount: f.usageCount + 1, lastActiveAt: now } : f))
          : [{ tag: noteTag, pinned: false, usageCount: 1, lastActiveAt: now }, ...prev.folders],
        items: [created, ...prev.items],
      };
    });
  };

  const commitImportedItems = async (results: ParsedImportResult[], autoEnrichTags: boolean, targetVaultId?: string) => {
    const userEmail = googleAuth?.email || vaultRef.current.vaultConfig.googleEmail || undefined;
    const stampedResults = targetVaultId
      ? results.map((r) => ({ ...r, item: { ...r.item, vaultId: targetVaultId, addedByEmail: userEmail } }))
      : results;
    for (const r of stampedResults) {
      if (r.rawBlob) await saveFileBlob(r.item.id, r.rawBlob);
    }
    const now = new Date().toISOString();
    setVault((prev) => {
      const folderMap = new Map(prev.folders.map((f) => [f.tag, f]));
      for (const r of stampedResults) {
        for (const tag of r.item.tags) {
          const existing = folderMap.get(tag);
          if (existing) folderMap.set(tag, { ...existing, usageCount: existing.usageCount + 1, lastActiveAt: now });
          else folderMap.set(tag, { tag, pinned: false, usageCount: 1, lastActiveAt: now });
        }
      }
      return {
        ...prev,
        folders: Array.from(folderMap.values()),
        items: [...stampedResults.map((r) => r.item), ...prev.items],
      };
    });

    if (results.length === 1) {
      const first = results[0].item;
      const targetShelf = first.tags[0] || (first.kind === 'video' ? SMART_SHELF_VIDEOS : SMART_SHELF_UNSORTED);
      pushSnapshot({ screen: 'reader', folderTag: targetShelf, itemId: first.id, modal: 'none' });
    } else if (results.length > 1) {
      const first = results[0].item;
      const targetShelf = first.tags[0] || (first.kind === 'video' ? SMART_SHELF_VIDEOS : SMART_SHELF_UNSORTED);
      pushSnapshot({ screen: 'folder', folderTag: targetShelf, modal: 'none' });
    }

    // Smart Hybrid 1-Call Background Enrichment (Free-tier quota friendly!)
    // - Never overwrites native covers (PDF, EPUB, YouTube, Web hero image)
    // - Never auto-runs paid raster image generation
    if (koshUnlocked) {
      for (const r of results) {
        const needsTags = autoEnrichTags && koshPrefs.autoTagOnImport && r.item.tags.length === 0;
        const needsSvgCover = koshPrefs.autoSvgCoverWhenMissing && !r.item.nativeCoverDataUrl;
        if (!needsTags && !needsSvgCover) continue;

        koshBundleImportEnrich({
          title: r.item.title,
          excerpt: `Type: ${r.item.materialType}\nSource: ${r.item.author}\n${r.item.paragraphs.slice(0, 7).join('\n')}`,
          existingShelves: existingShelfNames,
          needsTags,
          needsSvgCover,
          catalog: koshCatalog,
          prefs: koshPrefs,
          session: koshSession,
        })
          .then((enriched) => {
            if (enriched.tags.length > 0 || enriched.description) {
              applyMaterialPatch(r.item.id, {
                tags: enriched.tags.length > 0 ? enriched.tags : undefined,
                description: enriched.description || undefined,
              });
            }
            if (enriched.svgDataUri) {
              setVault((prev) => ({
                ...prev,
                items: prev.items.map((it) =>
                  it.id === r.item.id && !it.nativeCoverDataUrl
                    ? {
                        ...it,
                        aiSvgCoverDataUrl: enriched.svgDataUri,
                        coverDataUrl: enriched.svgDataUri,
                        activeCoverMode: 'ai-svg',
                      }
                    : it
                ),
              }));
            }
          })
          .catch(() => {
            // Non-fatal background enrichment skip
          });
      }
    }
  };

  const handleDownloadBookmarkToLibrary = async (bm: BookmarkItem) => {
    setDownloadingBmId(bm.id);
    try {
      const clipped = await clipWebOrYouTubeUrl(bm.url, {
        tags: bm.tags.filter((t) => t.toLowerCase() !== 'saved links'),
        shelfId: 'all',
        jinaApiKey: koshPrefs.jinaApiKey,
      });
      setVault((prev) => ({
        ...prev,
        bookmarks: prev.bookmarks.filter((b) => b.id !== bm.id),
        deletedBookmarkIds: { ...(prev.deletedBookmarkIds || {}), [bm.id]: new Date().toISOString() },
      }));
      await commitImportedItems([clipped], clipped.item.tags.length === 0);
      notify(`Moved "${clipped.item.title}" to Library`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not download bookmark.');
    }
    setDownloadingBmId(null);
  };

  const updateReaderPrefs = (patch: Partial<ReaderPrefs>) => {
    setVault((prev) => ({ ...prev, readerPrefs: { ...prev.readerPrefs, ...patch }, readerPrefsUpdatedAt: new Date().toISOString() }));
  };

  const handleSaveFormattedMaterial = (patch: {
    title: string;
    author: string;
    description: string;
    blocks: ContentBlock[];
  }) => {
    if (!activeItem) return;
    const now = new Date().toISOString();
    const paragraphs = patch.blocks
      .filter((b) => b.type !== 'img' && b.type !== 'hr' && b.type !== 'table' && b.type !== 'video' && b.text)
      .map((b) => b.text!.trim());
    setVault((prev) => {
      const next = {
        ...prev,
        items: prev.items.map((it) =>
          it.id === activeItem.id
            ? {
                ...it,
                title: patch.title,
                author: patch.author,
                description: patch.description,
                blocks: patch.blocks,
                paragraphs,
                contentUpdatedAt: now,
                updatedAt: now,
              }
            : it
        ),
      };
      vaultRef.current = next;
      return next;
    });
    if (vaultRef.current.vaultConfig.provider === 'google' && getCachedGoogleAuth()?.accessToken) {
      notify('Formatted material saved — pushing to Google Drive…');
      window.setTimeout(() => {
        pushChangesToDrive({ quiet: false }).catch(() => {});
      }, 200);
    } else {
      notify('Formatted material saved');
    }
  };

  const renderSharedModals = () => (
    <>
      {activeModal === 'import' && (
        <ImportModal
          existingShelves={existingShelfNames}
          defaultTag={
            screen === 'folder' && activeShelfKey !== SMART_SHELF_VIDEOS && activeShelfKey !== SMART_SHELF_UNSORTED
              ? activeShelfKey
              : undefined
          }
          defaultMode={importDefaultMode}
          koshAccessMode={koshSession.accessMode}
          koshPrefs={koshPrefs}
          koshCatalog={koshCatalog}
          koshSession={koshSession}
          activeFormatPreset={resolveFormatPresets(vault.formatPresets).find((p) => p.id === vault.activeFormatPresetId)}
          feeds={vault.feeds || []}
          scanningFeeds={scanningFeeds}
          onAddFeed={(sub: BlogFeedSubscription, initialItems: SanchayaItem[]) => {
            const now = new Date().toISOString();
            setVault((prev) => {
              const folderMap = new Map(prev.folders.map((f) => [f.tag, f]));
              for (const it of initialItems) {
                for (const tag of it.tags) {
                  const ex = folderMap.get(tag);
                  if (ex) folderMap.set(tag, { ...ex, usageCount: ex.usageCount + 1, lastActiveAt: now });
                  else folderMap.set(tag, { tag, pinned: false, usageCount: 1, lastActiveAt: now });
                }
              }
              return {
                ...prev,
                folders: Array.from(folderMap.values()),
                feeds: [sub, ...(prev.feeds || []).filter((f) => f.feedUrl !== sub.feedUrl)],
                items: initialItems.length > 0 ? [...initialItems, ...prev.items] : prev.items,
              };
            });
          }}
          onUpdateFeed={(feedId: string, patch: Partial<BlogFeedSubscription>) =>
            setVault((prev) => ({
              ...prev,
              feeds: (prev.feeds || []).map((f) => (f.id === feedId ? { ...f, ...patch } : f)),
            }))
          }
          onDeleteFeed={(feedId: string) =>
            setVault((prev) => ({
              ...prev,
              feeds: (prev.feeds || []).filter((f) => f.id !== feedId),
              deletedFeedIds: { ...(prev.deletedFeedIds || {}), [feedId]: new Date().toISOString() },
            }))
          }
          onScanFeedsNow={() => scanAllFollowedFeeds(false)}
          onOpenAiKeys={() => pushSnapshot({ modal: 'kosh' })}
          prefillShare={prefillShare}
          onClose={() => {
            setPrefillShare(null);
            stepBack();
          }}
          teamVaults={vault.teamVaults || []}
          defaultVaultId={vault.activeVaultFilter && vault.activeVaultFilter !== 'all' ? vault.activeVaultFilter : 'personal'}
          onImportedFiles={commitImportedItems}
          onSavedBookmark={(bm) => {
            setVault((prev) => ({ ...prev, bookmarks: [bm, ...prev.bookmarks] }));
            notify(`Saved "${bm.title}" to Bookmarks`);
          }}
        />
      )}

      {activeModal === 'summary' && summaryItem && (
        <SummaryModal
          item={summaryItem}
          koshUnlocked={koshUnlocked}
          onClose={stepBack}
          onGenerateSummary={() => handleGenerateMaterialSummary(summaryItem.id)}
          onSaveSummary={(blurb, summary) => handleSaveMaterialSummary(summaryItem.id, blurb, summary)}
          onOpenKosh={() => pushSnapshot({ modal: 'kosh' })}
        />
      )}

      {activeModal === 'edit' && editingItem && (
        <EditMaterialModal
          item={editingItem}
          existingShelves={existingShelfNames}
          catalog={koshCatalog}
          koshPrefs={koshPrefs}
          koshSession={koshSession}
          onClose={stepBack}
          onSaveMaterial={(patch) => {
            applyMaterialPatch(editingItem.id, patch);
            notify('Saved material & Shelf tags');
          }}
          onSetCoverMode={(mode) => handleSetCoverMode(editingItem.id, mode)}
          onSetCustomCover={(dataUrl) => handleSetCustomCover(editingItem.id, dataUrl)}
          onRestoreOriginalCover={() => handleRestoreOriginalCover(editingItem.id)}
          onGenerateSvgCover={() => handleGenerateSvgCover(editingItem.id)}
          onGenerateRasterCover={() => handleGenerateRasterCover(editingItem.id)}
          onOpenKosh={() => pushSnapshot({ modal: 'kosh' })}
        />
      )}

      {activeModal === 'kosh' && (
        <KoshModal
          catalog={koshCatalog}
          catalogSource={catalogSource}
          liveOpenRouterModels={liveOrModels}
          liveOpenRouterImageModels={liveOrImageModels}
          prefs={koshPrefs}
          session={koshSession}
          googleDriveActive={vault.vaultConfig.provider === 'google'}
          vaultConfig={vault.vaultConfig}
          teamVaults={vault.teamVaults || []}
          onJoinTeamVault={handleJoinTeamVault}
          onCreateTeamVault={handleCreateTeamVault}
          onSyncTeamVaults={(id?: string) => syncTeamVaultsNow(id, false)}
          onRemoveTeamVault={handleRemoveTeamVault}
          itemCount={vault.items.length}
          bookmarkCount={vault.bookmarks.length}
          cloudOnlyCount={vault.items.filter((i) => i.storage === 'cloud-only').length}
          googleConnected={Boolean(googleAuth?.accessToken && googleAuth.expiresAt > Date.now())}
          googleEmail={googleAuth?.email || vault.vaultConfig.googleEmail || ''}
          syncing={syncing}
          syncStatusText={syncStatusText}
          onConnectAndSyncGoogle={async (folderName: string) => {
            await runGoogleDriveSync({ interactive: true, quiet: false, overrideFolderName: folderName });
          }}
          onSyncNow={async () => {
            await runGoogleDriveSync({ interactive: true, quiet: false });
          }}
          onDownloadAllCloudFiles={handleDownloadAllCloudFiles}
          onDisconnectGoogle={() => {
            clearCachedGoogleAuth();
            setGoogleAuth(null);
            setVault((prev) => ({
              ...prev,
              vaultConfig: createRelocatedConfig('local', prev.vaultConfig.driveFolderName, prev.vaultConfig),
            }));
          }}
          onSaveVaultConfig={(provider: CloudProvider, folderName?: string) =>
            setVault((prev) => ({
              ...prev,
              vaultConfig: createRelocatedConfig(provider, folderName, prev.vaultConfig),
            }))
          }
          onExportBackup={async () => { await exportLocalBackupJson(vault); }}
          onImportBackup={handleImportBackupFile}
          initialInviteCode={pendingInviteCode}
          onConsumeInitialInvite={() => setPendingInviteCode(null)}
          onClose={() => {
            setPendingInviteCode(null);
            stepBack();
          }}
          onRefreshCatalog={async () => {
            const res = await loadKoshCatalog(true);
            setKoshCatalog(res.catalog);
            setCatalogSource(res.source);
            const [orList, orImgs] = await Promise.all([fetchOpenRouterLiveModels(), fetchOpenRouterImageModels()]);
            if (orList.length > 0) setLiveOrModels(orList);
            if (orImgs.length > 0) setLiveOrImageModels(orImgs);
          }}
          onUpdatePrefs={(next, syncToDrive) => {
            setKoshPrefs(next);
            saveKoshPrefs(next);
            if (syncToDrive) {
              const now = new Date().toISOString();
              setVault((prev) => ({
                ...prev,
                koshProcessBindings: next.bindings,
                koshAutoTagOnImport: next.autoTagOnImport,
                koshAutoSvgCoverWhenMissing: next.autoSvgCoverWhenMissing,
                koshPrefsUpdatedAt: now,
              }));
            }
          }}
          onUpdateSession={setKoshSession}
          onLockVault={() => setKoshSession(EMPTY_KOSH_SESSION)}
        />
      )}

      {activeModal === 'export' && (
        <ExportModal
          items={vault.items}
          initialSelectedIds={exportInitialIds}
          catalog={koshCatalog}
          koshPrefs={koshPrefs}
          koshSession={koshSession}
          onClose={stepBack}
          onSendToBuiltInMandala={handleSendToBuiltInMandala}
        />
      )}

      {activeModal === 'share' && shareItem && (
        <ShareModal
          item={shareItem}
          onClose={stepBack}
        />
      )}

      {activeModal === 'formatter' && activeItem && (
        <FormatterModal
          item={activeItem}
          catalog={koshCatalog}
          koshPrefs={koshPrefs}
          koshSession={koshSession}
          formatPresets={vault.formatPresets}
          activePresetId={vault.activeFormatPresetId}
          onSelectPreset={(presetId: string) => {
            const now = new Date().toISOString();
            setVault((prev) => ({
              ...prev,
              activeFormatPresetId: presetId,
              formatPresetsUpdatedAt: now,
            }));
          }}
          onSaveCustomPreset={(preset: FormatPreset) => {
            const now = new Date().toISOString();
            setVault((prev) => ({
              ...prev,
              formatPresets: [...(prev.formatPresets || []).filter((p) => p.id !== preset.id), preset],
              activeFormatPresetId: preset.id,
              formatPresetsUpdatedAt: now,
            }));
          }}
          onClose={stepBack}
          onSaveEdits={handleSaveFormattedMaterial}
        />
      )}

      {activeModal === 'search' && (
        <SearchModal
          items={vault.items}
          teamVaults={vault.teamVaults || []}
          activeDocument={screen === 'reader' ? activeItem : null}
          activeFolderTag={screen === 'folder' && activeShelfKey && !activeShelfKey.startsWith('__') ? activeShelfKey : null}
          initialScope={searchModalScope}
          initialQuery={searchModalInitialQuery}
          catalog={koshCatalog}
          koshPrefs={koshPrefs}
          koshSession={koshSession}
          onJumpToResult={handleJumpToSearchResult}
          onOpenAiKeys={() => pushSnapshot({ modal: 'kosh' })}
          onClose={stepBack}
        />
      )}

      {activeModal === 'about' && (
        <AboutModal
          version="1.0.25"
          postureLabel={posture.postureLabel}
          itemCount={vault.items.length}
          bookmarkCount={vault.bookmarks.length}
          shelfCount={existingShelfNames.length}
          provider={vault.vaultConfig.provider}
          googleEmail={googleAuth?.email || vault.vaultConfig.googleEmail}
          lastSyncedAt={vault.vaultConfig.lastSyncedAt}
          koshAccessMode={koshSession.accessMode}
          koshKeyCount={Object.keys(koshSession.keys).length}
          onClose={stepBack}
        />
      )}

      {globalToast && <div className="toast-pill">{globalToast}</div>}
    </>
  );

  if (screen === 'reader' && activeItem) {
    return (
      <>
        <ReaderScreen
          item={activeItem}
          prefs={{ ...vault.readerPrefs, ...(activeItem.readerOverrides || {}) }}
          hasCustomPrefs={Boolean(activeItem.readerOverrides && Object.keys(activeItem.readerOverrides).length > 0)}
          catalog={koshCatalog}
          koshPrefs={koshPrefs}
          koshSession={koshSession}
          isLandscapeTablet={posture.isLandscapeTablet}
          onUpdatePrefs={(patch: Partial<ReaderPrefs>) => {
            const now = new Date().toISOString();
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? {
                      ...it,
                      readerOverrides: { ...(it.readerOverrides || {}), ...patch },
                      overridesUpdatedAt: now,
                    }
                  : it
              ),
            }));
          }}
          onSaveAsDefaultPrefs={() => {
            const now = new Date().toISOString();
            const mergedDefaults: ReaderPrefs = {
              ...vault.readerPrefs,
              ...(activeItem.readerOverrides || {}),
              pdfViewMode: 'original',
            };
            setVault((prev) => ({
              ...prev,
              readerPrefs: mergedDefaults,
              readerPrefsUpdatedAt: now,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? { ...it, readerOverrides: {}, overridesUpdatedAt: now }
                  : it
              ),
            }));
          }}
          onApplyPrefsToAll={() => {
            const now = new Date().toISOString();
            const mergedDefaults: ReaderPrefs = {
              ...vault.readerPrefs,
              ...(activeItem.readerOverrides || {}),
              pdfViewMode: 'original',
            };
            setVault((prev) => ({
              ...prev,
              readerPrefs: mergedDefaults,
              readerPrefsUpdatedAt: now,
              items: prev.items.map((it) => ({
                ...it,
                readerOverrides: {},
                overridesUpdatedAt: now,
              })),
            }));
          }}
          staleAlert={staleCloudAlert}
          onSyncNewerOnly={() => {
            runGoogleDriveSync({ interactive: true, quiet: false }).catch(() => {});
          }}
          onDismissStale={() => setStaleCloudAlert(null)}
          onResetMaterialPrefs={() => {
            const now = new Date().toISOString();
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? { ...it, readerOverrides: {}, overridesUpdatedAt: now }
                  : it
              ),
            }));
          }}
          onUpdateProgress={(cp: ReadingCheckpoint) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => {
                if (it.id !== activeItem.id) return it;
                const nextPage = cp.page !== undefined ? cp.page : it.lastPage;
                const nextTotal = cp.totalPages !== undefined ? cp.totalPages : it.totalPages;
                const nextBlock = cp.blockIndex !== undefined ? cp.blockIndex : it.lastBlockIndex;
                const nextRatio = cp.scrollRatio !== undefined ? cp.scrollRatio : it.lastScrollRatio;
                const nextProg = cp.progress;
                if (
                  it.lastPage === nextPage &&
                  it.totalPages === nextTotal &&
                  it.lastBlockIndex === nextBlock &&
                  it.lastScrollRatio === nextRatio &&
                  it.progress === nextProg
                ) {
                  return it;
                }
                const nowIso = new Date().toISOString();
                if (it.vaultId) {
                  savePrivateProgressEntry(it.id, {
                    progress: nextProg,
                    lastPage: nextPage,
                    totalPages: nextTotal,
                    lastBlockIndex: nextBlock,
                    lastScrollRatio: nextRatio,
                    lastReadAt: nowIso,
                    lastReadDevice: cp.deviceLabel || it.lastReadDevice,
                  });
                }
                return {
                  ...it,
                  lastPage: nextPage,
                  totalPages: nextTotal,
                  lastBlockIndex: nextBlock,
                  lastScrollRatio: nextRatio,
                  progress: nextProg,
                  lastReadAt: nowIso,
                  lastReadDevice: cp.deviceLabel || it.lastReadDevice,
                };
              }),
            }))
          }
          onBack={stepBack}
          onToggleBookmark={() =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => (it.id === activeItem.id ? { ...it, bookmarked: !it.bookmarked } : it)),
            }))
          }
          onAddHighlight={(paragraphIndex: number, quote: string, color: HighlightColor, style: HighlightStyle, note?: string, pageNumber?: number, rects?: HighlightRect[]) => {
            const newId = `hl-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
            const curEmail = (googleAuth?.email || vault.vaultConfig.googleEmail || '').trim().toLowerCase() || undefined;
            const curName = curEmail ? curEmail.split('@')[0] : undefined;
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? {
                      ...it,
                      highlights: [
                        ...it.highlights,
                        {
                          id: newId,
                          paragraphIndex,
                          pageNumber,
                          rects,
                          quote,
                          color,
                          style,
                          note,
                          authorEmail: it.vaultId ? curEmail : undefined,
                          authorName: it.vaultId ? curName : undefined,
                          isPrivate: false,
                          createdAt: new Date().toISOString(),
                        },
                      ],
                    }
                  : it
              ),
            }));
            return newId;
          }}
          onUpdateHighlight={(highlightId: string, patch) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? {
                      ...it,
                      highlights: it.highlights.map((h) => (h.id === highlightId ? { ...h, ...patch } : h)),
                    }
                  : it
              ),
            }))
          }
          onDeleteHighlight={(highlightId: string) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? { ...it, highlights: it.highlights.filter((h) => h.id !== highlightId) }
                  : it
              ),
            }))
          }
          onAddNote={(text: string, pageNumber?: number, isPrivate?: boolean) => {
            const curEmail = (googleAuth?.email || vault.vaultConfig.googleEmail || '').trim().toLowerCase() || undefined;
            const curName = curEmail ? curEmail.split('@')[0] : undefined;
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? {
                      ...it,
                      notes: [
                        {
                          id: `nt-${Date.now()}`,
                          pageNumber,
                          text,
                          authorEmail: it.vaultId ? curEmail : undefined,
                          authorName: it.vaultId ? curName : undefined,
                          isPrivate: Boolean(isPrivate),
                          createdAt: new Date().toISOString(),
                        },
                        ...(it.notes || []),
                      ],
                    }
                  : it
              ),
            }));
          }}
          onDeleteNote={(noteId: string) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? { ...it, notes: (it.notes || []).filter((n) => n.id !== noteId) }
                  : it
              ),
            }))
          }
          onAddSketchStroke={(stroke: SketchStroke) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => (it.id === activeItem.id ? { ...it, sketches: [...it.sketches, stroke] } : it)),
            }))
          }
          onUndoSketch={(pageNumber?: number) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => {
                if (it.id !== activeItem.id) return it;
                const copy = [...it.sketches];
                for (let i = copy.length - 1; i >= 0; i--) {
                  if (!pageNumber || (copy[i].pageNumber || 1) === pageNumber) {
                    copy.splice(i, 1);
                    break;
                  }
                }
                return { ...it, sketches: copy };
              }),
            }))
          }
          onEraseSketch={(strokeId: string) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id ? { ...it, sketches: it.sketches.filter((s) => s.id !== strokeId) } : it
              ),
            }))
          }
          onClearSketches={(pageNumber?: number) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? { ...it, sketches: pageNumber ? it.sketches.filter((s) => (s.pageNumber || 1) !== pageNumber) : [] }
                  : it
              ),
            }))
          }
          onAddSketchNote={(dataUrl: string, pageNumber?: number, title?: string) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? {
                      ...it,
                      sketchNotes: [
                        { id: `skn-${Date.now()}`, pageNumber, title, dataUrl, createdAt: new Date().toISOString() },
                        ...(it.sketchNotes || []),
                      ],
                    }
                  : it
              ),
            }))
          }
          onDeleteSketchNote={(sketchNoteId: string) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? { ...it, sketchNotes: (it.sketchNotes || []).filter((s) => s.id !== sketchNoteId) }
                  : it
              ),
            }))
          }
          onAddShrutiNote={(note: Omit<ShrutiVoiceNote, 'id' | 'createdAt'>) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? {
                      ...it,
                      shrutiNotes: [
                        { id: `shr-${Date.now()}`, ...note, createdAt: new Date().toISOString() },
                        ...(it.shrutiNotes || []),
                      ],
                    }
                  : it
              ),
            }))
          }
          onDeleteShrutiNote={(shrutiId: string) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? { ...it, shrutiNotes: (it.shrutiNotes || []).filter((s) => s.id !== shrutiId) }
                  : it
              ),
            }))
          }
          onExtractZipFile={async (file: File) => {
            const parsed = await importLocalFile(file, {
              tags: activeItem.tags,
              shelfId: 'all',
            });
            await commitImportedItems([parsed], parsed.item.tags.length === 0);
            notify(`Extracted "${parsed.item.title}" to Library`);
          }}
          onUpdateTags={(tags) => applyMaterialPatch(activeItem.id, { tags })}
          onAutoTag={() => runKoshAutoTag(activeItem)}
          onGenerateSvgCover={() => handleGenerateSvgCover(activeItem.id).catch(() => {})}
          onAttachOfflineVideo={async (file) => {
            await saveFileBlob(activeItem.id, file);
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => (it.id === activeItem.id ? { ...it, hasLocalBlob: true } : it)),
            }));
          }}
          onMarkVideoBlockOffline={(blockIndex: number, blobKey: string) => {
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => {
                if (it.id !== activeItem.id || !it.blocks) return it;
                const nextBlocks = it.blocks.map((b, i) => (i === blockIndex ? { ...b, offlineBlobKey: blobKey } : b));
                return { ...it, blocks: nextBlocks };
              }),
            }));
          }}
          deviceLabel={posture.postureLabel.split(' (')[0]}
          onAddPageBookmark={(bm: Omit<PageBookmark, 'id' | 'createdAt'>) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? {
                      ...it,
                      pageBookmarks: [
                        ...(it.pageBookmarks || []),
                        { id: `pbm-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, ...bm, createdAt: new Date().toISOString() },
                      ],
                    }
                  : it
              ),
            }))
          }
          onDeletePageBookmark={(bookmarkId: string) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? { ...it, pageBookmarks: (it.pageBookmarks || []).filter((b) => b.id !== bookmarkId) }
                  : it
              ),
            }))
          }
          onCreatePlainNoteFromHighlights={handleCreatePlainNoteFromHighlights}
          onCreateOcrArticle={(data) => {
            const id = `mat-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
            const now = new Date().toISOString();
            const paragraphs = data.blocks
              .filter((b) => b.type !== 'img' && b.type !== 'hr' && b.type !== 'table' && b.type !== 'video' && b.text)
              .map((b) => b.text!.trim());
            const created: SanchayaItem = {
              id,
              title: data.title,
              description: data.description,
              author: data.author,
              kind: 'document',
              materialType: 'TXT',
              tags: data.tags,
              shelfId: 'all',
              storage: 'local',
              sizeLabel: `${Math.max(1, Math.round(paragraphs.join('\n').length / 1024))} KB`,
              progress: 0,
              lastPage: 1,
              bookmarked: false,
              lastOpenedAt: now,
              contentUpdatedAt: now,
              updatedAt: now,
              language: 'en',
              coverSeed: Math.floor(Math.random() * 900) + 100,
              activeCoverMode: 'procedural',
              coverSource: 'procedural',
              hasLocalBlob: false,
              paragraphs,
              blocks: data.blocks,
              highlights: [],
              pageBookmarks: [],
              notes: [],
              sketches: [],
            };
            setVault((prev) => ({ ...prev, items: [created, ...prev.items] }));
            openItem(id);
          }}
          onOpenShare={() => openShareModal(activeItem.id)}
          onOpenSummary={() => openSummaryModal(activeItem.id)}
          onOpenEditMaterial={() => openEditModal(activeItem.id)}
          onOpenFormatter={() => pushSnapshot({ modal: 'formatter' })}
          onOpenExport={() => {
            setExportInitialIds([activeItem.id]);
            pushSnapshot({ modal: 'export' });
          }}
          onOpenKosh={() => pushSnapshot({ modal: 'kosh' })}
          existingShelves={existingShelfNames}
          teamVaultName={activeItem.vaultId ? (vault.teamVaults || []).find((tv) => tv.id === activeItem.vaultId)?.name : undefined}
          currentUserEmail={googleAuth?.email || vault.vaultConfig.googleEmail || ''}
          jumpRequest={readerJumpRequest}
          onOpenGlobalSearch={(initQ?: string) => {
            setSearchModalScope('document');
            setSearchModalInitialQuery(initQ || '');
            pushSnapshot({ modal: 'search' });
          }}
        />
        {renderSharedModals()}
      </>
    );
  }

  return (
    <div className="app-shell">
      <TopBar
        title={
          screen === 'shelves'
            ? 'Sanchaya'
            : screen === 'folder'
            ? shelfDisplayName
            : screen === 'bookmarks'
            ? 'Bookmarks'
            : 'Mandala & Manthan'
        }
        subtitle={
          screen === 'shelves'
            ? 'Curate, Contemplate, Create'
            : screen === 'folder'
            ? `${shelfItems.length} material${shelfItems.length === 1 ? '' : 's'}`
            : screen === 'bookmarks'
            ? `${vault.bookmarks.length} saved link${vault.bookmarks.length === 1 ? '' : 's'}`
            : 'Creation Studio'
        }
        showBack={screen !== 'shelves'}
        onBack={stepBack}
        onOpenAbout={() => pushSnapshot({ modal: 'about' })}
        searchOpen={searchOpen}
        searchQuery={searchQuery}
        searchPlaceholder={
          screen === 'shelves'
            ? 'Search Library (titles, types, text, Shelves)…'
            : screen === 'folder'
            ? `Search inside ${shelfDisplayName}…`
            : screen === 'bookmarks'
            ? 'Search Bookmarks (titles, URLs, notes)…'
            : 'Search Mandala nodes & Manthan cards…'
        }
        onToggleSearch={() => {
          if (screen === 'shelves' || screen === 'folder') {
            setSearchModalScope(screen === 'folder' && activeShelfKey && !activeShelfKey.startsWith('__') ? 'folder' : 'library');
            setSearchModalInitialQuery('');
            pushSnapshot({ modal: 'search' });
          } else {
            setSearchOpen((v) => !v);
          }
        }}
        onSearchChange={setSearchQuery}
        viewMode={screen === 'mandala' ? undefined : viewMode}
        onToggleViewMode={screen === 'mandala' ? undefined : () => setViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
        onOpenBookmarks={() => {
          setSearchOpen(false);
          setSearchQuery('');
          if (screen === 'bookmarks') stepBack();
          else pushSnapshot({ screen: 'bookmarks', modal: 'none' });
        }}
        bookmarkCount={vault.bookmarks.length}
        inBookmarks={screen === 'bookmarks'}
        onOpenTags={screen === 'shelves' ? () => pushSnapshot({ modal: 'tags' }) : undefined}
        onCycleSort={
          screen === 'shelves'
            ? () => setSortMode((cur) => SORT_ORDER[(SORT_ORDER.indexOf(cur) + 1) % SORT_ORDER.length])
            : undefined
        }
        sortLabel={sortMode}
        onOpenExport={
          vault.items.length > 0 && screen !== 'bookmarks'
            ? () => {
                setExportInitialIds(
                  screen === 'folder' && shelfItems.length > 0
                    ? shelfItems.map((i) => i.id)
                    : vault.items.slice(0, 2).map((i) => i.id)
                );
                pushSnapshot({ modal: 'export' });
              }
            : undefined
        }
        onOpenImport={
          screen !== 'mandala'
            ? () => {
                setImportDefaultMode(screen === 'bookmarks' ? 'url' : 'file');
                pushSnapshot({ modal: 'import' });
              }
            : undefined
        }
        koshAccessMode={koshSession.accessMode}
        koshKeyCount={koshKeyCount}
        onOpenKosh={() => pushSnapshot({ modal: 'kosh' })}
        provider={vault.vaultConfig.provider}
        onOpenVault={() => pushSnapshot({ modal: 'kosh' })}
        syncing={syncing}
        syncLabel={
          syncStatusText ||
          (vault.vaultConfig.provider === 'google'
            ? !getCachedGoogleAuth()?.accessToken
              ? '↻ Google session expired — tap to reconnect auto-sync'
              : vault.vaultConfig.lastSyncedAt
              ? `↻ Auto-synced ${vault.vaultConfig.driveFolderName || 'Sanchaya'} · ${new Date(vault.vaultConfig.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : `↻ Tap to sync My Drive/${vault.vaultConfig.driveFolderName || 'Sanchaya'}/`
            : '☁ Tap to enable Google Drive cross-device sync')
        }
        onSyncNow={triggerSync}
        staleAlert={staleCloudAlert}
        onSyncNewerOnly={() => {
          runGoogleDriveSync({ interactive: true, quiet: false }).catch(() => {});
        }}
        onDismissStale={() => setStaleCloudAlert(null)}
      />

      {screen === 'shelves' && (
        <ShelvesScreen
          folders={vault.folders}
          items={
            !vault.activeVaultFilter || vault.activeVaultFilter === 'all'
              ? vault.items
              : vault.activeVaultFilter === 'personal'
              ? vault.items.filter((it) => !it.vaultId || it.vaultId === 'personal')
              : vault.items.filter((it) => it.vaultId === vault.activeVaultFilter)
          }
          teamVaults={vault.teamVaults || []}
          activeVaultFilter={vault.activeVaultFilter || 'all'}
          onSelectVaultFilter={(vf) => setVault((prev) => ({ ...prev, activeVaultFilter: vf }))}
          viewMode={viewMode}
          sortMode={sortMode}
          searchQuery={searchQuery}
          koshUnlocked={koshUnlocked}
          unsplashKey={koshSession.keys.unsplash}
          busyItemId={busyItemId}
          busyShelfName={busyShelfName}
          onCreateShelf={handleCreateShelf}
          onRenameShelf={handleRenameShelf}
          onDeleteShelf={handleDeleteShelf}
          onSetShelfEmblem={handleSetShelfEmblem}
          onUploadShelfCover={handleUploadShelfCover}
          onResetShelfCover={handleResetShelfCover}
          onOpenShelf={(key) => {
            setSearchOpen(false);
            setSearchQuery('');
            pushSnapshot({ screen: 'folder', folderTag: key, modal: 'none' });
          }}
          onOpenItem={openItem}
          onDownloadItem={(id) => { handleDownloadCloudItem(id); }}
          onEditItem={openEditModal}
          onOpenSummary={openSummaryModal}
          onExportItem={(id) => {
            setExportInitialIds([id]);
            pushSnapshot({ modal: 'export' });
          }}
          onShareItem={(id) => openShareModal(id)}
          onDeleteItem={(id) => {
            deleteFileBlob(id);
            const now = new Date().toISOString();
            setVault((prev) => ({
              ...prev,
              items: prev.items.filter((it) => it.id !== id),
              deletedItemIds: { ...(prev.deletedItemIds || {}), [id]: now },
            }));
          }}
          onGenerateSvgCover={(id) => { handleGenerateSvgCover(id).catch(() => {}); }}
          onRestoreOriginalCover={(id) => { handleRestoreOriginalCover(id); }}
          onTogglePinShelf={(tag) =>
            setVault((prev) => ({
              ...prev,
              folders: prev.folders.map((f) => (f.tag === tag ? { ...f, pinned: !f.pinned } : f)),
            }))
          }
          onOpenImport={() => {
            setImportDefaultMode('file');
            pushSnapshot({ modal: 'import' });
          }}
          onOpenFeeds={() => {
            setImportDefaultMode('feeds');
            pushSnapshot({ modal: 'import' });
          }}
          feedCount={(vault.feeds || []).length}
          onOpenKosh={() => pushSnapshot({ modal: 'kosh' })}
          tagDrawerOpen={activeModal === 'tags'}
          onCloseTagDrawer={stepBack}
          onMergeTags={(fromTag, toTag) =>
            setVault((prev) => ({
              ...prev,
              folders: prev.folders.filter((f) => f.tag !== fromTag),
              items: prev.items.map((it) => ({
                ...it,
                tags: Array.from(new Set(it.tags.map((t) => (t === fromTag ? toTag : t)))),
              })),
            }))
          }
        />
      )}

      {screen === 'folder' && (
        <FolderScreen
          shelfKey={activeShelfKey}
          shelfDisplayName={shelfDisplayName}
          items={shelfItems}
          viewMode={viewMode}
          searchQuery={searchQuery}
          koshUnlocked={koshUnlocked}
          busyItemId={busyItemId}
          onOpenItem={openItem}
          onEditItem={openEditModal}
          onOpenSummary={openSummaryModal}
          onOpenImport={() => {
            setImportDefaultMode('file');
            pushSnapshot({ modal: 'import' });
          }}
          onExportItem={(id) => {
            setExportInitialIds([id]);
            pushSnapshot({ modal: 'export' });
          }}
          onShareItem={(id) => openShareModal(id)}
          onDownloadItem={(id) => { handleDownloadCloudItem(id); }}
          onOffloadItem={(id) => {
            const target = vaultRef.current.items.find((i) => i.id === id);
            if (!target?.driveFileId) {
              notify('Sync to Google Drive first before removing the local copy.');
              return;
            }
            deleteFileBlob(id);
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => (it.id === id ? { ...it, storage: 'cloud-only' } : it)),
            }));
            notify('Removed local copy — stays safe in Google Drive (☁ Sync)');
          }}
          onRemoveFromShelf={handleRemoveItemFromShelf}
          onDeleteItem={(id) => {
            deleteFileBlob(id);
            const now = new Date().toISOString();
            setVault((prev) => ({
              ...prev,
              items: prev.items.filter((it) => it.id !== id),
              deletedItemIds: { ...(prev.deletedItemIds || {}), [id]: now },
            }));
          }}
          onGenerateSvgCover={(id) => { handleGenerateSvgCover(id).catch(() => {}); }}
          onGenerateRasterCover={(id) => { handleGenerateRasterCover(id).catch(() => {}); }}
          onRestoreOriginalCover={(id) => { handleRestoreOriginalCover(id); }}
          onAutoTagItem={(id) => {
            const target = vault.items.find((i) => i.id === id);
            if (target) runKoshAutoTag(target);
          }}
          onAutoOrganizeShelf={handleAutoOrganizeShelf}
        />
      )}

      {screen === 'bookmarks' && (
        <BookmarksScreen
          bookmarks={vault.bookmarks}
          viewMode={viewMode}
          searchQuery={searchQuery}
          downloadingId={downloadingBmId}
          onDownloadToReadingRoom={handleDownloadBookmarkToLibrary}
          onDeleteBookmark={(id) => {
            const now = new Date().toISOString();
            setVault((prev) => ({
              ...prev,
              bookmarks: prev.bookmarks.filter((b) => b.id !== id),
              deletedBookmarkIds: { ...(prev.deletedBookmarkIds || {}), [id]: now },
            }));
          }}
          onOpenAddBookmark={() => {
            setImportDefaultMode('url');
            pushSnapshot({ modal: 'import' });
          }}
        />
      )}

      {screen === 'mandala' && (
        <MandalaScreen
          nodes={vault.mandalaNodes}
          cards={vault.manthanCards}
          items={vault.items}
          koshUnlocked={koshUnlocked}
          searchQuery={searchQuery}
          onUpdateCardStatus={(id: string, status: GateStatus) =>
            setVault((prev) => ({
              ...prev,
              manthanCards: prev.manthanCards.map((c) => (c.id === id ? { ...c, status } : c)),
            }))
          }
          onGenerateManthanCards={async (sourceItems: SanchayaItem[]) => {
            const newCards = await koshGenerateManthanSynthesis(
              sourceItems,
              vault.mandalaNodes,
              koshCatalog,
              koshPrefs,
              koshSession
            );
            setVault((prev) => ({
              ...prev,
              manthanCards: [...newCards, ...prev.manthanCards],
            }));
            notify(`Generated ${newCards.length} Manthan synthesis card(s)`);
          }}
          onOpenKosh={() => pushSnapshot({ modal: 'kosh' })}
          onOpenSourceItem={openItem}
          onPublishCreation={(title: string, body: string) => {
            const id = `cr-${Date.now()}`;
            const now = new Date().toISOString();
            const creationTag = 'Creations';
            const paragraphs = body.split(/\n+/).filter(Boolean);
            const created: SanchayaItem = {
              id,
              title,
              description: paragraphs[0]?.slice(0, 112) || 'Synthesized creation from Manthan',
              author: 'Sanchaya Manthan Creation',
              kind: 'creation',
              materialType: 'CREATION',
              tags: [creationTag],
              shelfId: 'all',
              storage: 'local',
              sizeLabel: '0.2 MB',
              progress: 0,
              lastPage: 1,
              bookmarked: true,
              lastOpenedAt: now,
              language: 'en',
              coverSeed: Math.floor(Math.random() * 900) + 100,
              activeCoverMode: 'procedural',
              coverSource: 'procedural',
              paragraphs,
              blocks: paragraphs.map((text) => ({ type: 'p', text })),
              highlights: [],
              notes: [],
              sketches: [],
            };
            setVault((prev) => {
              const hasTag = prev.folders.some((f) => f.tag === creationTag);
              return {
                ...prev,
                folders: hasTag ? prev.folders : [{ tag: creationTag, pinned: false, usageCount: 1, lastActiveAt: now }, ...prev.folders],
                items: [created, ...prev.items],
              };
            });
            setActiveShelfKey(creationTag);
            openItem(id);
          }}
        />
      )}

      {renderSharedModals()}
    </div>
  );
};
