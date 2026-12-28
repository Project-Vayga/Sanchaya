import React, { useEffect, useRef, useState } from 'react';
import { EMPTY_KOSH_SESSION, EMPTY_VAULT } from './data/seedVault';
import { deleteFileBlob, loadVault, saveFileBlob, saveVault } from './lib/storage';
import { fetchOpenRouterLiveModels, getBundledCatalog, loadKoshCatalog } from './lib/koshCatalog';
import { loadKoshPrefs, loadLegacyOpenRouterKey, saveKoshPrefs } from './lib/koshVault';
import { koshAutoTagAndDescribe, koshGenerateCoverArt } from './lib/koshRouter';
import { useDevicePosture } from './lib/posture';
import { createRelocatedConfig } from './lib/vaultSync';
import { clipWebOrYouTubeUrl, type ParsedImportResult } from './lib/importer';
import type {
  BookmarkItem,
  CloudProvider,
  ContentBlock,
  GateStatus,
  HighlightColor,
  KoshCatalog,
  KoshCatalogModel,
  KoshPrefs,
  KoshRuntimeSession,
  ReaderPrefs,
  SanchayaItem,
  SketchStroke,
  SortMode,
  VaultState,
  ViewMode,
} from './types/sanchaya';
import { TopBar } from './components/TopBar';
import { ShelvesScreen } from './components/ShelvesScreen';
import { FolderScreen } from './components/FolderScreen';
import { BookmarksScreen } from './components/BookmarksScreen';
import { ReaderScreen } from './components/ReaderScreen';
import { MandalaScreen } from './components/MandalaScreen';
import { VaultModal } from './components/VaultModal';
import { ImportModal } from './components/ImportModal';
import { KoshModal } from './components/KoshModal';
import { ExportModal } from './components/ExportModal';
import { FormatterModal } from './components/FormatterModal';

type Screen = 'shelves' | 'folder' | 'bookmarks' | 'reader' | 'mandala';
type ActiveModal = 'none' | 'import' | 'kosh' | 'vault' | 'export' | 'tags' | 'formatter';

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

  // Navigation & Modal State (anchored to History API so browser/Android back never exits prematurely)
  const [screen, setScreen] = useState<Screen>('shelves');
  const [activeShelfId, setActiveShelfId] = useState('all');
  const [activeFolderTag, setActiveFolderTag] = useState<string>('');
  const [activeItemId, setActiveItemId] = useState<string>('');
  const [activeModal, setActiveModal] = useState<ActiveModal>('none');
  const [importDefaultMode, setImportDefaultMode] = useState<'file' | 'url' | 'manual'>('file');
  const [prefillShare, setPrefillShare] = useState<{ url?: string; title?: string; text?: string } | null>(null);
  const [exportInitialIds, setExportInitialIds] = useState<string[]>([]);

  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [downloadingBmId, setDownloadingBmId] = useState<string | null>(null);
  const [globalToast, setGlobalToast] = useState<string | null>(null);

  const lastRootBackRef = useRef<number>(0);
  const posture = useDevicePosture();

  const notify = (msg: string) => {
    setGlobalToast(msg);
    window.setTimeout(() => setGlobalToast(null), 3000);
  };

  // Load Vault + Live Yantra Kosh Catalog on mount
  useEffect(() => {
    loadVault().then((loaded) => {
      setVault(loaded);
      setHydrated(true);
    });
    loadKoshCatalog(false).then((res) => {
      setKoshCatalog(res.catalog);
      setCatalogSource(res.source);
    });
    fetchOpenRouterLiveModels().then((list) => {
      if (list.length > 0) setLiveOrModels(list);
    });
  }, []);

  useEffect(() => {
    if (hydrated) saveVault(vault);
  }, [vault, hydrated]);

  // Seed anchored history state + handle system/browser Back cleanly without leaving Sanchaya!
  useEffect(() => {
    const rootSnap: NavSnapshot = { app: 'sanchaya', screen: 'shelves', folderTag: '', itemId: '', modal: 'none' };
    try {
      window.history.replaceState({ app: 'sanchaya-guard' }, '');
      window.history.pushState(rootSnap, '');
    } catch {
      // Ignore restricted environments
    }

    const onPopState = (e: PopStateEvent) => {
      const st = e.state as (NavSnapshot | { app?: string }) | null;
      if (st && 'screen' in st && st.app === 'sanchaya') {
        setScreen(st.screen);
        setActiveFolderTag(st.folderTag);
        setActiveItemId(st.itemId);
        setActiveModal(st.modal);
        return;
      }

      // User pressed back at Shelves root: guard against accidental exit!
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
        notify('At Sanchaya Home — press back again to exit');
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const pushSnapshot = (next: Partial<NavSnapshot>) => {
    const snap: NavSnapshot = {
      app: 'sanchaya',
      screen: next.screen ?? screen,
      folderTag: next.folderTag ?? activeFolderTag,
      itemId: next.itemId ?? activeItemId,
      modal: next.modal ?? activeModal,
    };
    setScreen(snap.screen);
    setActiveFolderTag(snap.folderTag);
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
      try {
        window.history.back();
      } catch {
        setActiveModal('none');
      }
      return;
    }
    if (screen !== 'shelves') {
      try {
        window.history.back();
      } catch {
        setScreen(screen === 'reader' && activeFolderTag ? 'folder' : 'shelves');
      }
    }
  };

  // OS Share Sheet / Apple Shortcut URL Intake
  useEffect(() => {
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
  }, []);

  const activeItem = vault.items.find((i) => i.id === activeItemId);
  const folderItems = vault.items.filter((i) => i.tags.includes(activeFolderTag));
  const koshKeyCount = Object.keys(koshSession.keys).filter((k) => Boolean(koshSession.keys[k])).length;

  const triggerSync = () => {
    setSyncing(true);
    window.setTimeout(() => {
      setVault((prev) => ({
        ...prev,
        vaultConfig: { ...prev.vaultConfig, lastSyncedAt: new Date().toISOString() },
      }));
      setSyncing(false);
    }, 550);
  };

  const applyTagsAndDescToItem = (itemId: string, nextTags: string[], nextDesc?: string) => {
    const clean = Array.from(new Set(nextTags.map((t) => t.trim()).filter(Boolean)));
    const now = new Date().toISOString();
    setVault((prev) => {
      const updatedItems = prev.items.map((it) =>
        it.id === itemId
          ? {
              ...it,
              tags: clean.length > 0 ? clean : it.tags,
              description: nextDesc && nextDesc.trim() ? nextDesc.trim() : it.description,
            }
          : it
      );
      const usedTags = new Set<string>();
      updatedItems.forEach((it) => it.tags.forEach((t) => usedTags.add(t)));
      const map = new Map(prev.folders.filter((f) => usedTags.has(f.tag)).map((f) => [f.tag, f]));
      clean.forEach((tag) => {
        const ex = map.get(tag);
        if (ex) map.set(tag, { ...ex, lastActiveAt: now });
        else map.set(tag, { tag, pinned: false, usageCount: 1, lastActiveAt: now });
      });
      return { ...prev, items: updatedItems, folders: Array.from(map.values()) };
    });
  };

  const runKoshAutoTag = async (item: SanchayaItem) => {
    if (koshSession.accessMode === 'locked' || koshKeyCount === 0) {
      notify('Unlock Yantra Kosh (🔑) to run AI auto-tagging.');
      pushSnapshot({ modal: 'kosh' });
      return;
    }
    setBusyItemId(item.id);
    try {
      const res = await koshAutoTagAndDescribe(
        item.title,
        item.paragraphs.slice(0, 8).join('\n'),
        vault.folders.map((f) => f.tag),
        koshCatalog,
        koshPrefs,
        koshSession
      );
      applyTagsAndDescToItem(item.id, res.tags, res.description);
      notify(`Kosh tagged: ${res.tags.join(', ')}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Kosh auto-tagging failed.');
    }
    setBusyItemId(null);
  };

  const runCoverGeneration = async (item: SanchayaItem, useAI: boolean) => {
    if (!useAI) {
      setVault((prev) => ({
        ...prev,
        items: prev.items.map((it) =>
          it.id === item.id
            ? { ...it, coverDataUrl: undefined, coverSource: 'procedural', coverSeed: it.coverSeed + 37 }
            : it
        ),
      }));
      return;
    }
    if (koshSession.accessMode === 'locked' || koshKeyCount === 0) {
      notify('Unlock Yantra Kosh (🔑) to generate AI editorial covers.');
      pushSnapshot({ modal: 'kosh' });
      return;
    }
    setBusyItemId(item.id);
    try {
      const dataUrl = await koshGenerateCoverArt(
        item.title,
        item.description,
        item.tags[0] || 'Research',
        koshCatalog,
        koshPrefs,
        koshSession
      );
      setVault((prev) => ({
        ...prev,
        items: prev.items.map((it) => (it.id === item.id ? { ...it, coverDataUrl: dataUrl, coverSource: 'ai' } : it)),
      }));
      notify('Kosh AI editorial cover saved locally');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Kosh cover generation failed.');
    }
    setBusyItemId(null);
  };

  const openItem = (itemId: string) => {
    setVault((prev) => ({
      ...prev,
      items: prev.items.map((it) => (it.id === itemId ? { ...it, lastOpenedAt: new Date().toISOString() } : it)),
    }));
    setSearchOpen(false);
    setSearchQuery('');
    pushSnapshot({ screen: 'reader', itemId, modal: 'none' });
  };

  const commitImportedItems = async (results: ParsedImportResult[], runAutoTag: boolean) => {
    for (const r of results) {
      if (r.rawBlob) await saveFileBlob(r.item.id, r.rawBlob);
    }
    const now = new Date().toISOString();
    setVault((prev) => {
      const folderMap = new Map(prev.folders.map((f) => [f.tag, f]));
      for (const r of results) {
        for (const tag of r.item.tags) {
          const existing = folderMap.get(tag);
          if (existing) folderMap.set(tag, { ...existing, usageCount: existing.usageCount + 1, lastActiveAt: now });
          else folderMap.set(tag, { tag, pinned: false, usageCount: 1, lastActiveAt: now });
        }
      }
      return {
        ...prev,
        folders: Array.from(folderMap.values()),
        items: [...results.map((r) => r.item), ...prev.items],
      };
    });

    if (results.length === 1) {
      const firstItem = results[0].item;
      pushSnapshot({ screen: 'reader', folderTag: firstItem.tags[0] || '', itemId: firstItem.id, modal: 'none' });
    } else if (results.length > 1) {
      const firstTag = results[0].item.tags[0] || '';
      pushSnapshot({ screen: 'folder', folderTag: firstTag, modal: 'none' });
    }

    if (koshSession.accessMode !== 'locked' && koshKeyCount > 0) {
      for (const r of results) {
        if (runAutoTag) runKoshAutoTag(r.item);
        if (koshPrefs.autoCoverWhenMissing && !r.item.coverDataUrl) runCoverGeneration(r.item, true);
      }
    }
  };

  const handleDownloadBookmarkToReadingRoom = async (bm: BookmarkItem) => {
    setDownloadingBmId(bm.id);
    try {
      const clipped = await clipWebOrYouTubeUrl(bm.url, {
        tags: bm.tags.length > 0 ? bm.tags : ['Reading Room'],
        shelfId: 'study',
        jinaApiKey: koshPrefs.jinaApiKey,
      });
      // Remove from Bookmarks and move straight into Reading Room!
      setVault((prev) => ({
        ...prev,
        bookmarks: prev.bookmarks.filter((b) => b.id !== bm.id),
      }));
      await commitImportedItems([clipped], false);
      notify(`Moved "${clipped.item.title}" to Reading Room`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not download bookmark.');
    }
    setDownloadingBmId(null);
  };

  const updateReaderPrefs = (patch: Partial<ReaderPrefs>) => {
    setVault((prev) => ({ ...prev, readerPrefs: { ...prev.readerPrefs, ...patch } }));
  };

  const handleSaveFormattedMaterial = (patch: {
    title: string;
    author: string;
    description: string;
    blocks: ContentBlock[];
  }) => {
    if (!activeItem) return;
    const paragraphs = patch.blocks.filter((b) => b.type !== 'img' && b.type !== 'hr' && b.text).map((b) => b.text!.trim());
    setVault((prev) => ({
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
            }
          : it
      ),
    }));
    notify('Formatted material saved');
  };

  const renderSharedModals = () => (
    <>
      {activeModal === 'import' && (
        <ImportModal
          existingTags={vault.folders.map((f) => f.tag)}
          defaultTag={screen === 'folder' ? activeFolderTag : undefined}
          defaultMode={importDefaultMode}
          activeShelfId={activeShelfId}
          koshAccessMode={koshSession.accessMode}
          koshPrefs={koshPrefs}
          prefillShare={prefillShare}
          onClose={() => {
            setPrefillShare(null);
            stepBack();
          }}
          onImportedFiles={commitImportedItems}
          onSavedBookmark={(bm) => {
            setVault((prev) => ({ ...prev, bookmarks: [bm, ...prev.bookmarks] }));
            notify(`Saved "${bm.title}" to Bookmarks`);
          }}
        />
      )}

      {activeModal === 'kosh' && (
        <KoshModal
          catalog={koshCatalog}
          catalogSource={catalogSource}
          liveOpenRouterModels={liveOrModels}
          prefs={koshPrefs}
          session={koshSession}
          onClose={stepBack}
          onRefreshCatalog={async () => {
            const res = await loadKoshCatalog(true);
            setKoshCatalog(res.catalog);
            setCatalogSource(res.source);
            const orList = await fetchOpenRouterLiveModels();
            if (orList.length > 0) setLiveOrModels(orList);
          }}
          onUpdatePrefs={(next) => {
            setKoshPrefs(next);
            saveKoshPrefs(next);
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
        />
      )}

      {activeModal === 'vault' && (
        <VaultModal
          config={vault.vaultConfig}
          itemCount={vault.items.length}
          bookmarkCount={vault.bookmarks.length}
          onClose={stepBack}
          onSaveVaultConfig={(provider: CloudProvider, customPath?: string) =>
            setVault((prev) => ({ ...prev, vaultConfig: createRelocatedConfig(provider, customPath) }))
          }
        />
      )}

      {activeModal === 'formatter' && activeItem && (
        <FormatterModal
          item={activeItem}
          catalog={koshCatalog}
          koshPrefs={koshPrefs}
          koshSession={koshSession}
          onClose={stepBack}
          onSaveEdits={handleSaveFormattedMaterial}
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
          prefs={vault.readerPrefs}
          catalog={koshCatalog}
          koshPrefs={koshPrefs}
          koshSession={koshSession}
          isLandscapeTablet={posture.isLandscapeTablet}
          onUpdatePrefs={updateReaderPrefs}
          onUpdateProgress={(page, totalPages) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => {
                if (it.id !== activeItem.id) return it;
                const progress = totalPages > 0 ? Math.min(100, Math.round((page / totalPages) * 100)) : it.progress;
                if (it.lastPage === page && it.totalPages === totalPages && it.progress === progress) return it;
                return { ...it, lastPage: page, totalPages, progress };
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
          onAddHighlight={(paragraphIndex: number, quote: string, color: HighlightColor, note?: string, pageNumber?: number) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? {
                      ...it,
                      highlights: [
                        ...it.highlights,
                        { id: `hl-${Date.now()}`, paragraphIndex, pageNumber, quote, color, note, createdAt: new Date().toISOString() },
                      ],
                    }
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
          onGraftToMandala={(quote: string) =>
            setVault((prev) => ({
              ...prev,
              mandalaNodes: [
                ...prev.mandalaNodes,
                {
                  id: `n-${Date.now()}`,
                  label: quote.slice(0, 34) + (quote.length > 34 ? '…' : ''),
                  sourceItemId: activeItem.id,
                  x: 16 + ((prev.mandalaNodes.length * 19) % 58),
                  y: 18 + ((prev.mandalaNodes.length * 21) % 56),
                  kind: 'quote',
                },
              ],
            }))
          }
          onUpdateTags={(tags) => applyTagsAndDescToItem(activeItem.id, tags)}
          onAutoTag={() => runKoshAutoTag(activeItem)}
          onGenerateCover={() => runCoverGeneration(activeItem, true)}
          onAttachOfflineVideo={async (file) => {
            await saveFileBlob(activeItem.id, file);
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => (it.id === activeItem.id ? { ...it, hasLocalBlob: true } : it)),
            }));
          }}
          onOpenFormatter={() => pushSnapshot({ modal: 'formatter' })}
          onOpenExport={() => {
            setExportInitialIds([activeItem.id]);
            pushSnapshot({ modal: 'export' });
          }}
          onOpenKosh={() => pushSnapshot({ modal: 'kosh' })}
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
            ? 'SANCHAYA'
            : screen === 'folder'
            ? activeFolderTag
            : screen === 'bookmarks'
            ? 'Bookmarks Library'
            : 'Mandala & Manthan'
        }
        subtitle={
          screen === 'shelves'
            ? posture.postureLabel
            : screen === 'folder'
            ? `${folderItems.length} material${folderItems.length === 1 ? '' : 's'}`
            : screen === 'bookmarks'
            ? `${vault.bookmarks.length} saved link${vault.bookmarks.length === 1 ? '' : 's'}`
            : 'Creation Studio'
        }
        showBack={screen !== 'shelves'}
        onBack={stepBack}
        searchOpen={searchOpen}
        searchQuery={searchQuery}
        searchPlaceholder={
          screen === 'shelves'
            ? 'Search Reading Room (titles, types, text, tags)…'
            : screen === 'folder'
            ? `Search inside ${activeFolderTag}…`
            : screen === 'bookmarks'
            ? 'Search Bookmarks (titles, URLs, descriptions)…'
            : 'Search Mandala nodes & Manthan cards…'
        }
        onToggleSearch={() => setSearchOpen((v) => !v)}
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
                  screen === 'folder' && folderItems.length > 0
                    ? folderItems.map((i) => i.id)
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
        onOpenMandala={screen !== 'mandala' ? () => pushSnapshot({ screen: 'mandala', modal: 'none' }) : undefined}
        koshAccessMode={koshSession.accessMode}
        koshKeyCount={koshKeyCount}
        onOpenKosh={() => pushSnapshot({ modal: 'kosh' })}
        provider={vault.vaultConfig.provider}
        onOpenVault={() => pushSnapshot({ modal: 'vault' })}
        syncing={syncing}
        onSyncNow={triggerSync}
      />

      {screen === 'shelves' && (
        <ShelvesScreen
          shelves={vault.shelves}
          activeShelfId={activeShelfId}
          onSelectShelf={setActiveShelfId}
          onAddShelf={(name) => setVault((prev) => ({ ...prev, shelves: [...prev.shelves, { id: `sh-${Date.now()}`, name }] }))}
          folders={vault.folders}
          items={vault.items}
          viewMode={viewMode}
          sortMode={sortMode}
          searchQuery={searchQuery}
          onOpenFolder={(tag) => {
            setSearchOpen(false);
            setSearchQuery('');
            pushSnapshot({ screen: 'folder', folderTag: tag, modal: 'none' });
          }}
          onOpenItem={openItem}
          onTogglePinFolder={(tag) =>
            setVault((prev) => ({
              ...prev,
              folders: prev.folders.map((f) => (f.tag === tag ? { ...f, pinned: !f.pinned } : f)),
            }))
          }
          onOpenImport={() => {
            setImportDefaultMode('file');
            pushSnapshot({ modal: 'import' });
          }}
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
          folderTag={activeFolderTag}
          items={folderItems}
          viewMode={viewMode}
          searchQuery={searchQuery}
          koshUnlocked={koshSession.accessMode !== 'locked' && koshKeyCount > 0}
          busyItemId={busyItemId}
          onOpenItem={openItem}
          onOpenImport={() => {
            setImportDefaultMode('file');
            pushSnapshot({ modal: 'import' });
          }}
          onExportItem={(id) => {
            setExportInitialIds([id]);
            pushSnapshot({ modal: 'export' });
          }}
          onDownloadItem={(id) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => (it.id === id ? { ...it, storage: 'local' } : it)),
            }))
          }
          onOffloadItem={(id) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => (it.id === id ? { ...it, storage: 'cloud-only' } : it)),
            }))
          }
          onDeleteItem={(id) => {
            deleteFileBlob(id);
            setVault((prev) => {
              const remaining = prev.items.filter((it) => it.id !== id);
              const activeTags = new Set<string>();
              remaining.forEach((it) => it.tags.forEach((t) => activeTags.add(t)));
              return { ...prev, items: remaining, folders: prev.folders.filter((f) => activeTags.has(f.tag)) };
            });
          }}
          onRegenerateCover={(id, useAI) => {
            const target = vault.items.find((i) => i.id === id);
            if (target) runCoverGeneration(target, useAI);
          }}
          onAutoTagItem={(id) => {
            const target = vault.items.find((i) => i.id === id);
            if (target) runKoshAutoTag(target);
          }}
        />
      )}

      {screen === 'bookmarks' && (
        <BookmarksScreen
          bookmarks={vault.bookmarks}
          viewMode={viewMode}
          searchQuery={searchQuery}
          downloadingId={downloadingBmId}
          onDownloadToReadingRoom={handleDownloadBookmarkToReadingRoom}
          onDeleteBookmark={(id) => setVault((prev) => ({ ...prev, bookmarks: prev.bookmarks.filter((b) => b.id !== id) }))}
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
          searchQuery={searchQuery}
          onUpdateCardStatus={(id: string, status: GateStatus) =>
            setVault((prev) => ({
              ...prev,
              manthanCards: prev.manthanCards.map((c) => (c.id === id ? { ...c, status } : c)),
            }))
          }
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
              shelfId: 'study',
              storage: 'local',
              sizeLabel: '0.2 MB',
              progress: 0,
              lastPage: 1,
              bookmarked: true,
              lastOpenedAt: now,
              language: 'en',
              coverSeed: Math.floor(Math.random() * 900) + 100,
              coverSource: 'procedural',
              paragraphs,
              blocks: paragraphs.map((text) => ({ type: 'p', text })),
              highlights: [],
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
            setActiveFolderTag(creationTag);
            openItem(id);
          }}
        />
      )}

      {renderSharedModals()}
    </div>
  );
};
