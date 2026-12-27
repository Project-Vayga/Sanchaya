import React, { useEffect, useState } from 'react';
import { EMPTY_VAULT } from './data/seedVault';
import { deleteFileBlob, loadVault, saveFileBlob, saveVault } from './lib/storage';
import { useDevicePosture } from './lib/posture';
import { createRelocatedConfig } from './lib/vaultSync';
import type { ParsedImportResult } from './lib/importer';
import type {
  CloudProvider,
  GateStatus,
  HighlightColor,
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

type Screen = 'shelves' | 'folder' | 'reader' | 'mandala';
const SORT_ORDER: SortMode[] = ['recent', 'frequent', 'alpha', 'pinned'];

export const App: React.FC = () => {
  const [vault, setVault] = useState<VaultState>(EMPTY_VAULT);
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
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const posture = useDevicePosture();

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

  const openItem = (itemId: string) => {
    setActiveItemId(itemId);
    setVault((prev) => ({
      ...prev,
      items: prev.items.map((it) =>
        it.id === itemId ? { ...it, lastOpenedAt: new Date().toISOString() } : it
      ),
    }));
    setSearchOpen(false);
    setSearchQuery('');
    setScreen('reader');
  };

  const commitImportedItems = async (results: ParsedImportResult[]) => {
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
      const firstTag = results[0].item.tags[0];
      if (firstTag) setActiveFolderTag(firstTag);
      setActiveItemId(results[0].item.id);
      setScreen('reader');
    } else if (results.length > 1) {
      const firstTag = results[0].item.tags[0];
      if (firstTag) {
        setActiveFolderTag(firstTag);
        setScreen('folder');
      }
    }
  };

  const updateReaderPrefs = (patch: Partial<ReaderPrefs>) => {
    setVault((prev) => ({ ...prev, readerPrefs: { ...prev.readerPrefs, ...patch } }));
  };

  if (screen === 'reader' && activeItem) {
    return (
      <ReaderScreen
        item={activeItem}
        prefs={vault.readerPrefs}
        isWideSpread={posture.isWideSpread}
        onUpdatePrefs={updateReaderPrefs}
        onBack={() => setScreen(activeFolderTag ? 'folder' : 'shelves')}
        onToggleBookmark={() =>
          setVault((prev) => ({
            ...prev,
            items: prev.items.map((it) =>
              it.id === activeItem.id ? { ...it, bookmarked: !it.bookmarked } : it
            ),
          }))
        }
        onAddHighlight={(paragraphIndex: number, quote: string, color: HighlightColor, note?: string) =>
          setVault((prev) => ({
            ...prev,
            items: prev.items.map((it) =>
              it.id === activeItem.id
                ? {
                    ...it,
                    highlights: [
                      ...it.highlights,
                      { id: `hl-${Date.now()}`, paragraphIndex, quote, color, note, createdAt: new Date().toISOString() },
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
        onClearSketches={() =>
          setVault((prev) => ({
            ...prev,
            items: prev.items.map((it) => (it.id === activeItem.id ? { ...it, sketches: [] } : it)),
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
      />
    );
  }

  return (
    <div className="app-shell">
      <TopBar
        title={screen === 'shelves' ? 'SANCHAYA' : screen === 'folder' ? activeFolderTag : 'Mandala & Manthan'}
        subtitle={screen === 'shelves' ? posture.postureLabel : screen === 'folder' ? `${folderItems.length} items` : 'Creation Studio'}
        showBack={screen !== 'shelves'}
        onBack={() => {
          setSearchOpen(false);
          setSearchQuery('');
          setScreen('shelves');
        }}
        searchOpen={searchOpen}
        searchQuery={searchQuery}
        searchPlaceholder={
          screen === 'shelves'
            ? 'Search entire vault (folders, reads, notes)…'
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
        onOpenImport={screen !== 'mandala' ? () => setImportOpen(true) : undefined}
        onOpenMandala={screen !== 'mandala' ? () => setScreen('mandala') : undefined}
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
            setActiveFolderTag(tag);
            setSearchOpen(false);
            setSearchQuery('');
            setScreen('folder');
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
          onOpenItem={openItem}
          onOpenImport={() => setImportOpen(true)}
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
          onRegenerateCover={(id) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) =>
                it.id === id ? { ...it, coverDataUrl: undefined, coverSeed: it.coverSeed + 37 } : it
              ),
            }))
          }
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
            const created: SanchayaItem = {
              id,
              title,
              author: 'Sanchaya Manthan Creation',
              kind: 'creation',
              tags: [creationTag],
              shelfId: 'study',
              storage: 'local',
              sizeLabel: '0.2 MB',
              progress: 0,
              bookmarked: true,
              lastOpenedAt: now,
              language: 'en',
              coverSeed: Math.floor(Math.random() * 900) + 100,
              paragraphs: body.split(/\n+/).filter(Boolean),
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
          onClose={() => setImportOpen(false)}
          onImportedFiles={commitImportedItems}
          onImportedManual={({ title, kind, tags, body, videoUrl }) => {
            const id = `doc-${Date.now()}`;
            const now = new Date().toISOString();
            const newItem: SanchayaItem = {
              id,
              title,
              author: kind === 'video' ? 'Linked Video' : 'Sanchaya Note',
              kind,
              tags,
              shelfId: activeShelfId === 'all' ? 'study' : activeShelfId,
              storage: 'local',
              sizeLabel: '0.1 MB',
              progress: 0,
              bookmarked: false,
              lastOpenedAt: now,
              language: 'en',
              coverSeed: Math.floor(Math.random() * 900) + 100,
              videoUrl,
              paragraphs: body.split(/\n+/).filter(Boolean),
              highlights: [],
              sketches: [],
            };
            commitImportedItems([{ item: newItem }]);
          }}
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
    </div>
  );
};
