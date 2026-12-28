import React, { useEffect, useState } from 'react';
import { EMPTY_VAULT } from './data/seedVault';
import { deleteFileBlob, loadVault, saveFileBlob, saveVault } from './lib/storage';
import { clearKeyVault, loadKeyVault, saveKeyVault } from './lib/keyVault';
import { useDevicePosture } from './lib/posture';
import { createRelocatedConfig } from './lib/vaultSync';
import { generateAICoverWithOpenRouter, suggestTagsWithAI } from './lib/openrouter';
import type { ParsedImportResult } from './lib/importer';
import type {
  CloudProvider,
  GateStatus,
  HighlightColor,
  KeyVaultConfig,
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
import { ReaderScreen } from './components/ReaderScreen';
import { MandalaScreen } from './components/MandalaScreen';
import { VaultModal } from './components/VaultModal';
import { ImportModal } from './components/ImportModal';
import { KeyVaultModal } from './components/KeyVaultModal';
import { ExportModal } from './components/ExportModal';

type Screen = 'shelves' | 'folder' | 'reader' | 'mandala';
const SORT_ORDER: SortMode[] = ['recent', 'frequent', 'alpha', 'pinned'];

export const App: React.FC = () => {
  const [vault, setVault] = useState<VaultState>(EMPTY_VAULT);
  const [keyVault, setKeyVault] = useState<KeyVaultConfig>(() => loadKeyVault());
  const [hydrated, setHydrated] = useState(false);
  const [screen, setScreen] = useState<Screen>('shelves');
  const [activeShelfId, setActiveShelfId] = useState('all');
  const [activeFolderTag, setActiveFolderTag] = useState<string>('');
  const [activeItemId, setActiveItemId] = useState<string>('');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [tagDrawerOpen, setTagDrawerOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [prefillShare, setPrefillShare] = useState<{ url?: string; title?: string; text?: string } | null>(null);
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [keyVaultModalOpen, setKeyVaultModalOpen] = useState(false);
  const [exportInitialIds, setExportInitialIds] = useState<string[] | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [globalToast, setGlobalToast] = useState<string | null>(null);

  const posture = useDevicePosture();

  const notify = (msg: string) => {
    setGlobalToast(msg);
    window.setTimeout(() => setGlobalToast(null), 3000);
  };

  useEffect(() => {
    loadVault().then((loaded) => {
      setVault(loaded);
      setHydrated(true);
    });
  }, []);

  useEffect(() => {
    if (hydrated) {
      saveVault(vault);
    }
  }, [vault, hydrated]);

  // OS Share Sheet / Apple Shortcut URL Intake (?share=1&url=...&title=...&text=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sharedUrl = params.get('url') || undefined;
    const sharedTitle = params.get('title') || undefined;
    const sharedText = params.get('text') || undefined;
    if (sharedUrl || sharedText) {
      const extractedUrl = sharedUrl || sharedText?.match(/https?:\/\/\S+/)?.[0];
      setPrefillShare({ url: extractedUrl, title: sharedTitle, text: extractedUrl ? undefined : sharedText });
      setImportOpen(true);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  // Native Android / Browser Back-Gesture support (Reader -> Folder -> Shelves)
  const navigateTo = (nextScreen: Screen, folderTag?: string, itemId?: string) => {
    if (folderTag !== undefined) setActiveFolderTag(folderTag);
    if (itemId !== undefined) setActiveItemId(itemId);
    setScreen(nextScreen);
    try {
      window.history.pushState(
        { screen: nextScreen, folderTag: folderTag ?? activeFolderTag, itemId: itemId ?? activeItemId },
        ''
      );
    } catch {
      // Ignore history API restrictions
    }
  };

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const st = e.state as { screen?: Screen; folderTag?: string; itemId?: string } | null;
      if (st?.screen) {
        if (st.folderTag !== undefined) setActiveFolderTag(st.folderTag);
        if (st.itemId !== undefined) setActiveItemId(st.itemId);
        setScreen(st.screen);
      } else {
        setScreen('shelves');
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const activeItem = vault.items.find((i) => i.id === activeItemId);
  const folderItems = vault.items.filter((i) => i.tags.includes(activeFolderTag));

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

  const applyTagsToItem = (itemId: string, nextTags: string[]) => {
    const clean = Array.from(new Set(nextTags.map((t) => t.trim()).filter(Boolean)));
    if (clean.length === 0) return;
    const now = new Date().toISOString();
    setVault((prev) => {
      const updatedItems = prev.items.map((it) => (it.id === itemId ? { ...it, tags: clean } : it));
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

  const runAiAutoTagForItem = async (item: SanchayaItem) => {
    if (!keyVault.openRouterApiKey.trim()) {
      notify('Add your OpenRouter key in Key Vault (🔑) first.');
      setKeyVaultModalOpen(true);
      return;
    }
    setBusyItemId(item.id);
    try {
      const excerpt = item.paragraphs.slice(0, 8).join('\n');
      const suggested = await suggestTagsWithAI(
        item.title,
        excerpt,
        vault.folders.map((f) => f.tag),
        keyVault
      );
      applyTagsToItem(item.id, suggested);
      notify(`AI tagged: ${suggested.join(', ')}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'AI tagging failed.');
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
    if (!keyVault.openRouterApiKey.trim()) {
      notify('Add your OpenRouter key in Key Vault (🔑) to generate AI covers.');
      setKeyVaultModalOpen(true);
      return;
    }
    setBusyItemId(item.id);
    try {
      const excerpt = item.paragraphs.slice(0, 4).join(' ');
      const dataUrl = await generateAICoverWithOpenRouter(
        item.title,
        excerpt,
        item.tags[0] || 'Research',
        keyVault
      );
      setVault((prev) => ({
        ...prev,
        items: prev.items.map((it) =>
          it.id === item.id ? { ...it, coverDataUrl: dataUrl, coverSource: 'ai' } : it
        ),
      }));
      notify('AI editorial cover saved locally');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'AI cover generation failed.');
    }
    setBusyItemId(null);
  };

  const openItem = (itemId: string) => {
    setVault((prev) => ({
      ...prev,
      items: prev.items.map((it) =>
        it.id === itemId ? { ...it, lastOpenedAt: new Date().toISOString() } : it
      ),
    }));
    setSearchOpen(false);
    setSearchQuery('');
    navigateTo('reader', activeFolderTag, itemId);
  };

  const commitImportedItems = async (results: ParsedImportResult[], runAutoTag: boolean) => {
    for (const r of results) {
      if (r.rawBlob) {
        await saveFileBlob(r.item.id, r.rawBlob);
      }
    }
    const now = new Date().toISOString();
    setVault((prev) => {
      const folderMap = new Map(prev.folders.map((f) => [f.tag, f]));
      for (const r of results) {
        for (const tag of r.item.tags) {
          const existing = folderMap.get(tag);
          if (existing) {
            folderMap.set(tag, { ...existing, usageCount: existing.usageCount + 1, lastActiveAt: now });
          } else {
            folderMap.set(tag, { tag, pinned: false, usageCount: 1, lastActiveAt: now });
          }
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
      navigateTo('reader', firstItem.tags[0] || '', firstItem.id);
    } else if (results.length > 1) {
      const firstTag = results[0].item.tags[0];
      if (firstTag) navigateTo('folder', firstTag);
    }

    // Background optional OpenRouter auto-tagging & missing-cover art
    if (keyVault.openRouterApiKey.trim()) {
      for (const r of results) {
        if (runAutoTag) {
          runAiAutoTagForItem(r.item);
        }
        if (keyVault.autoCoverWhenMissing && !r.item.coverDataUrl) {
          runCoverGeneration(r.item, true);
        }
      }
    }
  };

  const updateReaderPrefs = (patch: Partial<ReaderPrefs>) => {
    setVault((prev) => ({ ...prev, readerPrefs: { ...prev.readerPrefs, ...patch } }));
  };

  if (screen === 'reader' && activeItem) {
    return (
      <>
        <ReaderScreen
          item={activeItem}
          prefs={vault.readerPrefs}
          keyVault={keyVault}
          isWideSpread={posture.isWideSpread}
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
          onBack={() => navigateTo(activeFolderTag ? 'folder' : 'shelves', activeFolderTag)}
          onToggleBookmark={() =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id ? { ...it, bookmarked: !it.bookmarked } : it
              ),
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
              items: prev.items.map((it) =>
                it.id === activeItem.id ? { ...it, sketches: [...it.sketches, stroke] } : it
              ),
            }))
          }
          onClearSketches={(pageNumber?: number) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id
                  ? {
                      ...it,
                      sketches: pageNumber
                        ? it.sketches.filter((s) => (s.pageNumber || 1) !== pageNumber)
                        : [],
                    }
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
          onUpdateTags={(tags) => applyTagsToItem(activeItem.id, tags)}
          onAutoTag={() => runAiAutoTagForItem(activeItem)}
          onGenerateCover={() => runCoverGeneration(activeItem, true)}
          onAttachOfflineVideo={async (file) => {
            await saveFileBlob(activeItem.id, file);
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === activeItem.id ? { ...it, hasLocalBlob: true } : it
              ),
            }));
          }}
          onOpenExport={() => setExportInitialIds([activeItem.id])}
        />
        {exportInitialIds && (
          <ExportModal
            items={vault.items}
            initialSelectedIds={exportInitialIds}
            keyVault={keyVault}
            onClose={() => setExportInitialIds(null)}
          />
        )}
        {keyVaultModalOpen && (
          <KeyVaultModal
            keys={keyVault}
            onClose={() => setKeyVaultModalOpen(false)}
            onSaveKeys={(next) => {
              setKeyVault(next);
              saveKeyVault(next);
              notify('Key Vault saved locally on this device');
            }}
            onClearKeys={() => {
              clearKeyVault();
              setKeyVault(loadKeyVault());
              notify('Local keys cleared');
            }}
          />
        )}
        {globalToast && <div className="toast-pill">{globalToast}</div>}
      </>
    );
  }

  return (
    <div className="app-shell">
      <TopBar
        title={screen === 'shelves' ? 'SANCHAYA' : screen === 'folder' ? activeFolderTag : 'Mandala & Manthan'}
        subtitle={
          screen === 'shelves'
            ? posture.postureLabel
            : screen === 'folder'
            ? `${folderItems.length} material${folderItems.length === 1 ? '' : 's'}`
            : 'Creation Studio'
        }
        showBack={screen !== 'shelves'}
        onBack={() => {
          setSearchOpen(false);
          setSearchQuery('');
          navigateTo('shelves');
        }}
        searchOpen={searchOpen}
        searchQuery={searchQuery}
        searchPlaceholder={
          screen === 'shelves'
            ? 'Search all materials (titles, types, text, tags)…'
            : screen === 'folder'
            ? `Search inside ${activeFolderTag}…`
            : 'Search Mandala nodes & Manthan cards…'
        }
        onToggleSearch={() => setSearchOpen((v) => !v)}
        onSearchChange={setSearchQuery}
        viewMode={screen === 'mandala' ? undefined : viewMode}
        onToggleViewMode={screen === 'mandala' ? undefined : () => setViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
        onOpenTags={screen === 'shelves' ? () => setTagDrawerOpen(true) : undefined}
        onCycleSort={
          screen === 'shelves'
            ? () => setSortMode((cur) => SORT_ORDER[(SORT_ORDER.indexOf(cur) + 1) % SORT_ORDER.length])
            : undefined
        }
        sortLabel={sortMode}
        onOpenExport={vault.items.length > 0 ? () => setExportInitialIds(folderItems.length > 0 && screen === 'folder' ? folderItems.map((i) => i.id) : vault.items.slice(0, 2).map((i) => i.id)) : undefined}
        onOpenImport={screen !== 'mandala' ? () => setImportOpen(true) : undefined}
        onOpenMandala={screen !== 'mandala' ? () => navigateTo('mandala') : undefined}
        hasOpenRouterKey={Boolean(keyVault.openRouterApiKey.trim())}
        onOpenKeyVault={() => setKeyVaultModalOpen(true)}
        provider={vault.vaultConfig.provider}
        onOpenVault={() => setVaultModalOpen(true)}
        syncing={syncing}
        onSyncNow={triggerSync}
      />

      {screen === 'shelves' && (
        <ShelvesScreen
          shelves={vault.shelves}
          activeShelfId={activeShelfId}
          onSelectShelf={setActiveShelfId}
          onAddShelf={(name) =>
            setVault((prev) => ({
              ...prev,
              shelves: [...prev.shelves, { id: `sh-${Date.now()}`, name }],
            }))
          }
          folders={vault.folders}
          items={vault.items}
          viewMode={viewMode}
          sortMode={sortMode}
          searchQuery={searchQuery}
          onOpenFolder={(tag) => {
            setSearchOpen(false);
            setSearchQuery('');
            navigateTo('folder', tag);
          }}
          onOpenItem={openItem}
          onTogglePinFolder={(tag) =>
            setVault((prev) => ({
              ...prev,
              folders: prev.folders.map((f) => (f.tag === tag ? { ...f, pinned: !f.pinned } : f)),
            }))
          }
          onOpenImport={() => setImportOpen(true)}
          tagDrawerOpen={tagDrawerOpen}
          onCloseTagDrawer={() => setTagDrawerOpen(false)}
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
          hasOpenRouterKey={Boolean(keyVault.openRouterApiKey.trim())}
          busyItemId={busyItemId}
          onOpenItem={openItem}
          onOpenImport={() => setImportOpen(true)}
          onExportItem={(id) => setExportInitialIds([id])}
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
              return {
                ...prev,
                items: remaining,
                folders: prev.folders.filter((f) => activeTags.has(f.tag)),
              };
            });
          }}
          onRegenerateCover={(id, useAI) => {
            const target = vault.items.find((i) => i.id === id);
            if (target) runCoverGeneration(target, useAI);
          }}
          onAutoTagItem={(id) => {
            const target = vault.items.find((i) => i.id === id);
            if (target) runAiAutoTagForItem(target);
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
                folders: hasTag
                  ? prev.folders
                  : [{ tag: creationTag, pinned: false, usageCount: 1, lastActiveAt: now }, ...prev.folders],
                items: [created, ...prev.items],
              };
            });
            setActiveFolderTag(creationTag);
            openItem(id);
          }}
        />
      )}

      {importOpen && (
        <ImportModal
          existingTags={vault.folders.map((f) => f.tag)}
          defaultTag={screen === 'folder' ? activeFolderTag : undefined}
          activeShelfId={activeShelfId}
          keyVault={keyVault}
          prefillShare={prefillShare}
          onClose={() => {
            setImportOpen(false);
            setPrefillShare(null);
          }}
          onImportedFiles={commitImportedItems}
        />
      )}

      {keyVaultModalOpen && (
        <KeyVaultModal
          keys={keyVault}
          onClose={() => setKeyVaultModalOpen(false)}
          onSaveKeys={(next) => {
            setKeyVault(next);
            saveKeyVault(next);
            notify('Key Vault saved locally on this device');
          }}
          onClearKeys={() => {
            clearKeyVault();
            setKeyVault(loadKeyVault());
            notify('Local keys cleared');
          }}
        />
      )}

      {exportInitialIds && (
        <ExportModal
          items={vault.items}
          initialSelectedIds={exportInitialIds}
          keyVault={keyVault}
          onClose={() => setExportInitialIds(null)}
        />
      )}

      {vaultModalOpen && (
        <VaultModal
          config={vault.vaultConfig}
          itemCount={vault.items.length}
          onClose={() => setVaultModalOpen(false)}
          onSaveVaultConfig={(provider: CloudProvider, customPath?: string) =>
            setVault((prev) => ({
              ...prev,
              vaultConfig: createRelocatedConfig(provider, customPath),
            }))
          }
        />
      )}

      {globalToast && <div className="toast-pill">{globalToast}</div>}
    </div>
  );
};
