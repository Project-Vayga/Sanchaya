import React, { useEffect, useMemo, useState } from 'react';
import type { FolderMeta, SanchayaItem, SortMode, TeamVaultConnection, ViewMode } from '../types/sanchaya';
import { SMART_SHELF_UNSORTED, SMART_SHELF_VIDEOS } from '../data/seedVault';
import {
  generateIndependentShelfCoverUri,
  resolveActiveCover,
} from '../lib/coverGenerator';
import { ShelfCoverModal } from './ShelfCoverModal';

interface ShelvesScreenProps {
  folders: FolderMeta[];
  items: SanchayaItem[];
  viewMode: ViewMode;
  sortMode: SortMode;
  searchQuery: string;
  koshUnlocked: boolean;
  unsplashKey?: string;
  busyItemId: string | null;
  busyShelfName: string | null;
  onCreateShelf: (name: string) => void;
  onRenameShelf: (oldName: string, newName: string) => void;
  onDeleteShelf: (name: string) => void;
  onSetShelfEmblem: (shelfName: string, emblemId: string) => void;
  onUploadShelfCover: (shelfName: string, dataUrl: string, source?: 'photo-search' | 'upload', credit?: { name?: string; url?: string }) => void;
  onResetShelfCover: (shelfName: string) => void;
  onOpenShelf: (shelfKey: string) => void;
  onOpenItem: (itemId: string) => void;
  onDownloadItem?: (itemId: string) => void;
  onEditItem: (itemId: string) => void;
  onOpenSummary: (itemId: string) => void;
  onExportItem: (itemId: string) => void;
  onShareItem?: (itemId: string) => void;
  onDeleteItem: (itemId: string) => void;
  onGenerateSvgCover: (itemId: string) => void;
  onRestoreOriginalCover: (itemId: string) => void;
  onTogglePinShelf: (tag: string) => void;
  onOpenImport: () => void;
  onOpenFeeds?: () => void;
  feedCount?: number;
  teamVaults?: TeamVaultConnection[];
  activeVaultFilter?: string;
  onSelectVaultFilter?: (vaultFilter: string) => void;
  onOpenKosh: () => void;
  tagDrawerOpen: boolean;
  onCloseTagDrawer: () => void;
  onMergeTags: (fromTag: string, toTag: string) => void;
}

interface ShelfCardModel {
  key: string;
  name: string;
  kind: 'custom' | 'smart-videos' | 'smart-unsorted';
  pinned: boolean;
  usageCount: number;
  lastActiveAt: string;
  emblemId?: string;
  customCoverDataUrl?: string;
  coverCreditName?: string;
  coverCreditUrl?: string;
  items: SanchayaItem[];
}

export const ShelvesScreen: React.FC<ShelvesScreenProps> = ({
  folders,
  items,
  viewMode,
  sortMode,
  searchQuery,
  koshUnlocked,
  unsplashKey,
  busyItemId,
  busyShelfName,
  onCreateShelf,
  onRenameShelf,
  onDeleteShelf,
  onSetShelfEmblem,
  onUploadShelfCover,
  onResetShelfCover,
  onOpenShelf,
  onOpenItem,
  onDownloadItem,
  onEditItem,
  onOpenSummary,
  onExportItem,
  onShareItem,
  onDeleteItem,
  onGenerateSvgCover,
  onRestoreOriginalCover,
  onTogglePinShelf,
  onOpenImport,
  onOpenFeeds,
  feedCount = 0,
  teamVaults = [],
  activeVaultFilter = 'all',
  onSelectVaultFilter,
  onOpenKosh,
  tagDrawerOpen,
  onCloseTagDrawer,
  onMergeTags,
}) => {
  const [libraryTab, setLibraryTab] = useState<'shelves' | 'all'>('shelves');
  const [shelfMenuKey, setShelfMenuKey] = useState<string | null>(null);
  const [itemMenuId, setItemMenuId] = useState<string | null>(null);
  const [coverStudioShelf, setCoverStudioShelf] = useState<ShelfCardModel | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SanchayaItem | null>(null);
  const [mergeSource, setMergeSource] = useState('');
  const [mergeTarget, setMergeTarget] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShelfMenuKey(null);
        setItemMenuId(null);
        setDeleteTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const videoItems = useMemo(() => items.filter((it) => it.kind === 'video'), [items]);
  const unsortedItems = useMemo(() => items.filter((it) => it.tags.length === 0 && it.kind !== 'video'), [items]);

  const visibleShelves = useMemo<ShelfCardModel[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    const list: ShelfCardModel[] = [];

    if (videoItems.length > 0) {
      const sortedVids = [...videoItems].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
      if (!q || 'videos'.includes(q) || sortedVids.some((v) => v.title.toLowerCase().includes(q))) {
        list.push({
          key: SMART_SHELF_VIDEOS,
          name: 'Videos',
          kind: 'smart-videos',
          pinned: true,
          usageCount: 999,
          lastActiveAt: sortedVids[0]?.lastOpenedAt || '',
          items: sortedVids,
        });
      }
    }

    if (unsortedItems.length > 0) {
      const sortedUn = [...unsortedItems].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
      if (!q || 'unsorted'.includes(q) || sortedUn.some((u) => u.title.toLowerCase().includes(q))) {
        list.push({
          key: SMART_SHELF_UNSORTED,
          name: 'Unsorted',
          kind: 'smart-unsorted',
          pinned: true,
          usageCount: 998,
          lastActiveAt: sortedUn[0]?.lastOpenedAt || '',
          items: sortedUn,
        });
      }
    }

    const customList: ShelfCardModel[] = folders
      .map((f) => {
        const tagged = items
          .filter((it) => it.tags.includes(f.tag))
          .sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
        return {
          key: f.tag,
          name: f.tag,
          kind: 'custom' as const,
          pinned: f.pinned,
          usageCount: f.usageCount,
          lastActiveAt: tagged[0]?.lastOpenedAt || f.lastActiveAt,
          emblemId: f.emblemId,
          customCoverDataUrl: f.customCoverDataUrl,
          coverCreditName: f.coverCreditName,
          coverCreditUrl: f.coverCreditUrl,
          items: tagged,
        };
      })
      .filter((s) => {
        if (!q) return true;
        return s.name.toLowerCase().includes(q) || s.items.some((i) => i.title.toLowerCase().includes(q));
      });

    customList.sort((a, b) => {
      if (sortMode === 'pinned') {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.lastActiveAt.localeCompare(a.lastActiveAt);
      }
      if (sortMode === 'alpha') return a.name.localeCompare(b.name);
      if (sortMode === 'frequent') return b.usageCount - a.usageCount;
      return b.lastActiveAt.localeCompare(a.lastActiveAt);
    });

    return [...list, ...customList];
  }, [folders, items, videoItems, unsortedItems, sortMode, searchQuery]);

  const filteredAllItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? items.filter(
          (it) =>
            it.title.toLowerCase().includes(q) ||
            it.description.toLowerCase().includes(q) ||
            it.materialType.toLowerCase().includes(q) ||
            it.tags.some((t) => t.toLowerCase().includes(q)) ||
            it.paragraphs.some((p) => p.toLowerCase().includes(q))
        )
      : items;
    return [...list].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
  }, [items, searchQuery]);

  const activeMenuShelf = useMemo(
    () => (shelfMenuKey ? visibleShelves.find((s) => s.key === shelfMenuKey && s.kind === 'custom') || null : null),
    [shelfMenuKey, visibleShelves]
  );

  const activeMenuItem = useMemo(
    () => (itemMenuId ? items.find((i) => i.id === itemMenuId) || null : null),
    [itemMenuId, items]
  );

  const promptCreateShelf = () => {
    const name = window.prompt('Create new Shelf (e.g., AI Strategy, Weekend Books):');
    if (name && name.trim()) onCreateShelf(name.trim());
  };

  return (
    <main className="screen-content">
      {teamVaults.length > 0 && onSelectVaultFilter && (
        <div className="shelf-pills vault-switcher-pills" style={{ paddingBottom: 4 }}>
          <button type="button" className={`pill ${activeVaultFilter === 'all' ? 'active' : ''}`} onClick={() => onSelectVaultFilter('all')}>
            All Vaults
          </button>
          <button type="button" className={`pill ${activeVaultFilter === 'personal' ? 'active' : ''}`} onClick={() => onSelectVaultFilter('personal')}>
            🔒 Personal
          </button>
          {teamVaults.map((tv) => (
            <button key={tv.id} type="button" className={`pill ${activeVaultFilter === tv.id ? 'active' : ''}`} onClick={() => onSelectVaultFilter(tv.id)}>
              👥 {tv.name}
            </button>
          ))}
        </div>
      )}
      <div className="shelf-pills library-nav-pills">
        <button className={`pill ${libraryTab === 'shelves' ? 'active' : ''}`} onClick={() => setLibraryTab('shelves')}>
          Shelves ({visibleShelves.length})
        </button>
        <button className={`pill ${libraryTab === 'all' ? 'active' : ''}`} onClick={() => setLibraryTab('all')}>
          All Materials ({items.length})
        </button>
        <button className="pill dashed" onClick={promptCreateShelf}>
          + New Shelf
        </button>
        {onOpenFeeds && (
          <button className="pill" onClick={onOpenFeeds} title="Follow Substacks & Blogs for automatic article pulling">
            📡 Blogs{feedCount > 0 ? ` (${feedCount})` : ''}
          </button>
        )}
      </div>

      {searchQuery.trim() && libraryTab === 'shelves' && filteredAllItems.length > 0 && (
        <section className="search-hits">
          <div className="section-kicker">MATCHING MATERIALS ({filteredAllItems.length})</div>
          <div className="list-stack">
            {filteredAllItems.map((it) => (
              <button key={it.id} className="list-row" onClick={() => onOpenItem(it.id)}>
                <div>
                  <div className="row-title"><span className="type-pill">{it.materialType}</span> {it.title}</div>
                  <div className="card-desc-text">{it.description}</div>
                  <div className="row-meta">{it.tags.length > 0 ? it.tags.join(' · ') : it.kind === 'video' ? 'Videos' : 'Unsorted'} · {it.progress}%</div>
                </div>
                <span className="row-arrow">→</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {items.length === 0 && folders.length === 0 ? (
        <section className="empty-vault-card">
          <div className="section-kicker">YOUR SANCHAYA LIBRARY IS CLEAN</div>
          <h2 className="empty-vault-title">Add your first Material — PDF, EPUB, X Post, Web Article, or Video</h2>
          <p className="modal-desc" style={{ maxWidth: 500, margin: '8px auto 18px' }}>
            Organize Materials across unlimited topic Shelves (one Material can live on multiple Shelves with zero duplicate storage). Keep tentative links in 🔖 Bookmarks until you are ready to download them.
          </p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button className="primary-btn" onClick={onOpenImport}>+ Add Material</button>
            <button className="pill" onClick={promptCreateShelf}>+ Create Shelf</button>
          </div>
        </section>
      ) : libraryTab === 'shelves' ? (
        <>
          <div className="section-head">
            <span className="section-kicker">LIBRARY SHELVES · SORT: {sortMode.toUpperCase()}</span>
            <span className="section-kicker">{visibleShelves.length} SHELVES</span>
          </div>

          {viewMode === 'grid' ? (
            <div className="folder-grid">
              {visibleShelves.map((shelf) => {
                const latest = shelf.items[0];
                const shelfCoverSrc =
                  shelf.customCoverDataUrl ||
                  generateIndependentShelfCoverUri(shelf.name, shelf.kind, shelf.emblemId);
                const isBusyShelf = busyShelfName === shelf.name;
                const kickerLabel =
                  shelf.kind === 'smart-videos'
                    ? 'SMART SHELF · VIDEOS'
                    : shelf.kind === 'smart-unsorted'
                    ? 'INBOX SHELF · NEEDS TAGS'
                    : 'SHELF';

                return (
                  <article key={shelf.key} className="shelf-container-card" onClick={() => onOpenShelf(shelf.key)}>
                    <div className="shelf-tab-lip">
                      <span>{kickerLabel}</span>
                      <span>{shelf.items.length}</span>
                    </div>

                    <div className="shelf-preview-stage">
                      <img src={shelfCoverSrc} alt={shelf.name} className="folder-cover-img" />
                      {shelf.customCoverDataUrl && shelf.coverCreditName && (
                        <div className="unsplash-credit-pill" onClick={(e) => e.stopPropagation()}>
                          <a href={shelf.coverCreditUrl || 'https://unsplash.com/?utm_source=sanchaya&utm_medium=referral'} target="_blank" rel="noreferrer">
                            {shelf.coverCreditName}
                          </a>
                          <span> / </span>
                          <a href="https://unsplash.com/?utm_source=sanchaya&utm_medium=referral" target="_blank" rel="noreferrer">
                            Unsplash
                          </a>
                        </div>
                      )}
                      {isBusyShelf && <div className="busy-overlay">Updating…</div>}
                      {shelf.kind === 'custom' && (
                        <button
                          className={`pin-badge ${shelf.pinned ? 'pinned' : ''}`}
                          onClick={(e) => { e.stopPropagation(); onTogglePinShelf(shelf.key); }}
                          title="Pin Shelf"
                        >
                          {shelf.pinned ? '★' : '☆'}
                        </button>
                      )}
                    </div>

                    <div className="folder-card-body">
                      <div className="shelf-title-row">
                        <div className="folder-card-title">{shelf.name}</div>
                        {shelf.kind === 'custom' && (
                          <button
                            className="dots-btn"
                            title="Shelf options"
                            onClick={(e) => {
                              e.stopPropagation();
                              setShelfMenuKey(shelf.key);
                            }}
                          >
                            ⋯
                          </button>
                        )}
                      </div>
                      <div className="shelf-latest-line">
                        {latest ? `Latest: ${latest.title}` : 'Empty shelf — add or tag materials here'}
                      </div>
                      <div className="folder-card-meta">
                        <span>{shelf.items.length} {shelf.items.length === 1 ? 'material' : 'materials'}</span>
                        {latest && (
                          <button className="mini-link" onClick={(e) => { e.stopPropagation(); onOpenItem(latest.id); }}>
                            Resume ↗
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="list-stack">
              {visibleShelves.map((shelf) => (
                <div key={shelf.key} className="list-row" onClick={() => onOpenShelf(shelf.key)}>
                  <div>
                    <div className="row-title">
                      <span className="type-pill">{shelf.kind === 'smart-videos' ? 'VIDEOS' : shelf.kind === 'smart-unsorted' ? 'INBOX' : 'SHELF'}</span>{' '}
                      {shelf.pinned && shelf.kind === 'custom' ? '★ ' : ''}
                      {shelf.name}
                    </div>
                    <div className="row-meta">
                      {shelf.items.length} materials {shelf.items[0] ? `· Latest: ${shelf.items[0].title}` : ''}
                    </div>
                  </div>
                  <span className="row-arrow">→</span>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="section-head">
            <span className="section-kicker">ALL LIBRARY MATERIALS ({filteredAllItems.length})</span>
            <span className="section-kicker">TAP ⋯ TO EDIT TAGS &amp; COVER</span>
          </div>

          {viewMode === 'grid' ? (
            <div className="cover-grid">
              {filteredAllItems.map((it) => {
                const cov = resolveActiveCover(it);
                const isBusy = busyItemId === it.id;
                return (
                  <article key={it.id} className="item-cover-card editorial-card" onClick={() => onOpenItem(it.id)}>
                    <div className={cov.isNativeBook ? 'cover-art-box' : 'editorial-art-box'}>
                      <img src={cov.src} alt={it.title} className="cover-art-img" onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0'; }} />
                      <span className="card-type-badge">{it.materialType}</span>
                      {it.storage === 'cloud-only' && (
                        <button
                          className="cloud-dotted-badge"
                          title="In Google Drive — tap to download offline"
                          onClick={(e) => { e.stopPropagation(); onDownloadItem?.(it.id); }}
                        >
                          ☁ Sync
                        </button>
                      )}
                      {isBusy && <div className="busy-overlay">Working…</div>}
                    </div>
                    <div className="item-card-foot">
                      <div className="item-card-title">{it.title}</div>
                      <div className="card-desc-text">{it.description}</div>
                      {it.tags.length > 0 && (
                        <div className="card-tag-strip">
                          {it.tags.slice(0, 2).map((t) => <span key={t} className="card-mini-tag">{t}</span>)}
                          {it.tags.length > 2 && <span className="card-mini-tag">+{it.tags.length - 2}</span>}
                        </div>
                      )}
                      <div className="item-card-meta">
                        <span>{it.sizeLabel} · {it.progress}%</span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          {it.summary && (
                            <button
                              className="mini-summary-btn"
                              title="View Saved Summary"
                              onClick={(e) => { e.stopPropagation(); onOpenSummary(it.id); }}
                            >
                              📋
                            </button>
                          )}
                          <button
                            className="dots-btn"
                            title="Material options"
                            onClick={(e) => {
                              e.stopPropagation();
                              setItemMenuId(it.id);
                            }}
                          >
                            ⋯
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="list-stack">
              {filteredAllItems.map((it) => (
                <div key={it.id} className="list-row" onClick={() => onOpenItem(it.id)}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row-title"><span className="type-pill">{it.materialType}</span> {it.title}</div>
                    <div className="card-desc-text" style={{ marginTop: 3 }}>{it.description}</div>
                    <div className="row-meta">{it.tags.length > 0 ? it.tags.join(' · ') : it.kind === 'video' ? 'Videos' : 'Unsorted'} · {it.sizeLabel} · {it.progress}%</div>
                  </div>
                  <div className="row-right" style={{ display: 'flex', gap: 8 }}>
                    {onShareItem && <button className="text-btn" onClick={(e) => { e.stopPropagation(); onShareItem(it.id); }}>Share</button>}
                    <button className="text-btn" onClick={(e) => { e.stopPropagation(); onEditItem(it.id); }}>Edit</button>
                    <button className="text-btn" onClick={(e) => { e.stopPropagation(); setDeleteTarget(it); }}>Delete</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {activeMenuShelf && (
        <div className="action-sheet-backdrop" onClick={() => setShelfMenuKey(null)}>
          <div className="action-sheet-card" onClick={(e) => e.stopPropagation()}>
            <div className="action-sheet-head">
              <div style={{ minWidth: 0 }}>
                <div className="action-sheet-title">{activeMenuShelf.name}</div>
                <div className="row-meta">
                  {activeMenuShelf.items.length} {activeMenuShelf.items.length === 1 ? 'material' : 'materials'}
                </div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setShelfMenuKey(null)} aria-label="Close shelf menu">✕</button>
            </div>
            <div className="action-sheet-list">
              <button
                type="button"
                onClick={() => {
                  setCoverStudioShelf(activeMenuShelf);
                  setShelfMenuKey(null);
                }}
              >
                🎨 Shelf Cover · Photo Search &amp; Emblems
              </button>
              <button
                type="button"
                onClick={() => {
                  const renamed = window.prompt(`Rename Shelf "${activeMenuShelf.name}" to:`, activeMenuShelf.name);
                  if (renamed && renamed.trim() && renamed.trim() !== activeMenuShelf.name) {
                    onRenameShelf(activeMenuShelf.name, renamed.trim());
                  }
                  setShelfMenuKey(null);
                }}
              >
                ✎ Rename Shelf
              </button>
              <button
                type="button"
                onClick={() => {
                  onTogglePinShelf(activeMenuShelf.key);
                  setShelfMenuKey(null);
                }}
              >
                {activeMenuShelf.pinned ? '☆ Unpin Shelf' : '★ Pin Shelf to Top'}
              </button>
              {(activeMenuShelf.customCoverDataUrl || activeMenuShelf.emblemId) && (
                <button
                  type="button"
                  onClick={() => {
                    onResetShelfCover(activeMenuShelf.name);
                    setShelfMenuKey(null);
                  }}
                >
                  ↺ Reset to Auto Subject Emblem
                </button>
              )}
              <button
                type="button"
                className="danger"
                onClick={() => {
                  if (window.confirm(`Remove Shelf "${activeMenuShelf.name}"? (Materials inside will NOT be deleted.)`)) {
                    onDeleteShelf(activeMenuShelf.name);
                  }
                  setShelfMenuKey(null);
                }}
              >
                ✕ Delete Shelf
              </button>
            </div>
          </div>
        </div>
      )}

      {activeMenuItem && (
        <div className="action-sheet-backdrop" onClick={() => setItemMenuId(null)}>
          <div className="action-sheet-card" onClick={(e) => e.stopPropagation()}>
            <div className="action-sheet-head">
              <div style={{ minWidth: 0 }}>
                <div className="action-sheet-title">{activeMenuItem.title}</div>
                <div className="row-meta">
                  {activeMenuItem.materialType} · {activeMenuItem.tags.length > 0 ? activeMenuItem.tags.join(' · ') : 'Unsorted'}
                </div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setItemMenuId(null)} aria-label="Close material menu">✕</button>
            </div>
            <div className="action-sheet-list">
              <button type="button" onClick={() => { onOpenSummary(activeMenuItem.id); setItemMenuId(null); }}>📋 Summary &amp; Brief</button>
              <button type="button" onClick={() => { onEditItem(activeMenuItem.id); setItemMenuId(null); }}>✎ Edit Material, Tags &amp; Cover</button>
              <button type="button" onClick={() => { onGenerateSvgCover(activeMenuItem.id); setItemMenuId(null); }}>
                {koshUnlocked ? '✦ Free AI SVG Cover' : '🔑 Unlock AI Keys for AI SVG Cover'}
              </button>
              {(activeMenuItem.nativeCoverDataUrl || activeMenuItem.materialType === 'PDF' || activeMenuItem.materialType === 'YT') && (
                <button type="button" onClick={() => { onRestoreOriginalCover(activeMenuItem.id); setItemMenuId(null); }}>↺ Restore Original Cover</button>
              )}
              {onShareItem && <button type="button" onClick={() => { onShareItem(activeMenuItem.id); setItemMenuId(null); }}>↗ Share Material…</button>}
              <button type="button" onClick={() => { onExportItem(activeMenuItem.id); setItemMenuId(null); }}>📦 Export / Mandala</button>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setDeleteTarget(activeMenuItem);
                  setItemMenuId(null);
                }}
              >
                ✕ Delete Material…
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="action-sheet-backdrop" onClick={() => setDeleteTarget(null)}>
          <div className="action-sheet-card delete-choice-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="action-sheet-head">
              <div style={{ minWidth: 0 }}>
                <div className="action-sheet-title">Delete Material Permanently?</div>
                <div className="row-meta">{deleteTarget.title}</div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setDeleteTarget(null)}>✕</button>
            </div>
            <div className="form-stack" style={{ padding: '12px 14px 14px' }}>
              <p className="modal-desc" style={{ margin: 0 }}>
                {deleteTarget.tags.length > 0
                  ? `This material is filed under: ${deleteTarget.tags.join(', ')}. Deleting here removes it permanently from ALL shelves and Google Drive.`
                  : 'This permanently deletes the material from Sanchaya and Google Drive.'}
              </p>
              <div className="inline-wrap" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="pill" onClick={() => setDeleteTarget(null)}>Cancel</button>
                <button
                  type="button"
                  className="danger-outline-btn"
                  onClick={() => {
                    onDeleteItem(deleteTarget.id);
                    setDeleteTarget(null);
                  }}
                >
                  ✕ Delete Permanently
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {coverStudioShelf && (
        <ShelfCoverModal
          shelfName={coverStudioShelf.name}
          currentEmblemId={coverStudioShelf.emblemId}
          hasCustomPhoto={Boolean(coverStudioShelf.customCoverDataUrl)}
          unsplashKey={unsplashKey}
          onOpenKosh={onOpenKosh}
          onClose={() => setCoverStudioShelf(null)}
          onSelectEmblem={(emblemId) => onSetShelfEmblem(coverStudioShelf.name, emblemId)}
          onSelectPhotoDataUrl={(dataUrl, source, credit) => onUploadShelfCover(coverStudioShelf.name, dataUrl, source, credit)}
          onResetToAutoEmblem={() => onResetShelfCover(coverStudioShelf.name)}
        />
      )}

      {tagDrawerOpen && (
        <div className="modal-backdrop" onClick={onCloseTagDrawer}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Manage Shelves &amp; Tags</h2>
              <button className="icon-btn" onClick={onCloseTagDrawer}>✕</button>
            </div>
            <p className="modal-desc">
              Every Shelf is a tag. One material can appear on multiple Shelves with zero duplicate storage. Create, rename, or merge Shelves below.
            </p>
            <div style={{ marginBottom: 12 }}>
              <button className="pill active" onClick={promptCreateShelf}>+ Create New Shelf</button>
            </div>
            {folders.length === 0 ? (
              <p className="modal-desc">No custom Shelves yet.</p>
            ) : (
              <>
                <div className="tag-cloud">
                  {folders.map((f) => (
                    <button key={f.tag} className="pill" onClick={() => { onCloseTagDrawer(); onOpenShelf(f.tag); }}>
                      {f.tag} ({items.filter((i) => i.tags.includes(f.tag)).length})
                    </button>
                  ))}
                </div>
                <div className="merge-box">
                  <div className="section-kicker">MERGE DUPLICATE SHELVES</div>
                  <div className="merge-row">
                    <select value={mergeSource} onChange={(e) => setMergeSource(e.target.value)}>
                      <option value="">From Shelf…</option>
                      {folders.map((f) => <option key={f.tag} value={f.tag}>{f.tag}</option>)}
                    </select>
                    <span>→</span>
                    <select value={mergeTarget} onChange={(e) => setMergeTarget(e.target.value)}>
                      <option value="">Into Shelf…</option>
                      {folders.map((f) => <option key={f.tag} value={f.tag}>{f.tag}</option>)}
                    </select>
                  </div>
                  <button
                    className="primary-btn"
                    disabled={!mergeSource || !mergeTarget || mergeSource === mergeTarget}
                    onClick={() => { onMergeTags(mergeSource, mergeTarget); setMergeSource(''); setMergeTarget(''); }}
                  >
                    Merge Shelves
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </main>
  );
};
