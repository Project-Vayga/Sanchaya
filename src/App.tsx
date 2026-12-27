import React, { useEffect, useState } from 'react';
import { SEED_VAULT } from './data/seedVault';
import { loadVault, saveVault } from './lib/storage';
import { useDevicePosture } from './lib/posture';
import { createRelocatedConfig } from './lib/vaultSync';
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

type Screen = 'shelves' | 'folder' | 'reader' | 'mandala';
const SORT_ORDER: SortMode[] = ['recent', 'frequent', 'alpha', 'pinned'];

export const App: React.FC = () => {
  const [vault, setVault] = useState<VaultState>(SEED_VAULT);
  const [hydrated, setHydrated] = useState(false);
  const [screen, setScreen] = useState<Screen>('shelves');
  const [activeShelfId, setActiveShelfId] = useState('all');
  const [activeFolderTag, setActiveFolderTag] = useState<string>('AI Models');
  const [activeItemId, setActiveItemId] = useState<string>('doc-ai-policy');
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

  const activeItem = vault.items.find((i) => i.id === activeItemId) || vault.items[0];
  const folderItems = vault.items.filter((i) => i.tags.includes(activeFolderTag));

  const triggerSync = () => {
    setSyncing(true);
    window.setTimeout(() => {
      setVault((prev) => ({
        ...prev,
        vaultConfig: { ...prev.vaultConfig, lastSyncedAt: new Date().toISOString() },
      }));
      setSyncing(false);
    }, 650);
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
        onBack={() => setScreen('folder')}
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
                x: 20 + ((prev.mandalaNodes.length * 17) % 55),
                y: 20 + ((prev.mandalaNodes.length * 19) % 55),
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
        onOpenImport={screen === 'shelves' ? () => setImportOpen(true) : undefined}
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
          importOpen={importOpen}
          onCloseImport={() => setImportOpen(false)}
          onImportItem={({ title, kind, tags, body }) => {
            const id = `doc-${Date.now()}`;
            const now = new Date().toISOString();
            const newItem: SanchayaItem = {
              id,
              title,
              author: 'Imported to Sanchaya Vault',
              kind,
              tags,
              shelfId: activeShelfId === 'all' ? 'study' : activeShelfId,
              storage: 'local',
              sizeLabel: '0.8 MB',
              progress: 0,
              bookmarked: false,
              lastOpenedAt: now,
              language: 'en',
              coverSeed: Math.floor(Math.random() * 900) + 100,
              paragraphs: body.split(/\n+/).filter(Boolean),
              highlights: [],
              sketches: [],
            };
            setVault((prev) => {
              const existingTags = new Set(prev.folders.map((f) => f.tag));
              const newFolders = tags
                .filter((t) => !existingTags.has(t))
                .map((tag) => ({ tag, pinned: false, usageCount: 1, lastActiveAt: now }));
              return {
                ...prev,
                folders: [...newFolders, ...prev.folders],
                items: [newItem, ...prev.items],
              };
            });
          }}
        />
      )}

      {screen === 'folder' && (
        <FolderScreen
          folderTag={activeFolderTag}
          items={folderItems}
          viewMode={viewMode}
          searchQuery={searchQuery}
          onOpenItem={openItem}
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
          onDeleteItem={(id) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.filter((it) => it.id !== id),
            }))
          }
          onRegenerateCover={(id) =>
            setVault((prev) => ({
              ...prev,
              items: prev.items.map((it) => (it.id === id ? { ...it, coverSeed: it.coverSeed + 37 } : it)),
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
            const created: SanchayaItem = {
              id,
              title,
              author: 'Sanchaya Manthan Creation',
              kind: 'creation',
              tags: ['AI Models'],
              shelfId: 'study',
              storage: 'local',
              sizeLabel: '0.3 MB',
              progress: 0,
              bookmarked: true,
              lastOpenedAt: now,
              language: 'en',
              coverSeed: Math.floor(Math.random() * 900) + 100,
              paragraphs: body.split(/\n+/).filter(Boolean),
              highlights: [],
              sketches: [],
            };
            setVault((prev) => ({ ...prev, items: [created, ...prev.items] }));
            openItem(id);
          }}
        />
      )}

      {vaultModalOpen && (
        <VaultModal
          config={vault.vaultConfig}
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
