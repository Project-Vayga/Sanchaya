import React, { useMemo, useState } from 'react';
import type { FolderMeta, SanchayaItem, Shelf, SortMode, ViewMode } from '../types/sanchaya';
import { generateFolderArtDataUri } from '../lib/coverGenerator';

interface ShelvesScreenProps {
  shelves: Shelf[];
  activeShelfId: string;
  onSelectShelf: (id: string) => void;
  onAddShelf: (name: string) => void;
  folders: FolderMeta[];
  items: SanchayaItem[];
  viewMode: ViewMode;
  sortMode: SortMode;
  searchQuery: string;
  onOpenFolder: (tag: string) => void;
  onOpenItem: (itemId: string) => void;
  onTogglePinFolder: (tag: string) => void;
  onOpenImport: () => void;
  tagDrawerOpen: boolean;
  onCloseTagDrawer: () => void;
  onMergeTags: (fromTag: string, toTag: string) => void;
}

export const ShelvesScreen: React.FC<ShelvesScreenProps> = ({
  shelves,
  activeShelfId,
  onSelectShelf,
  onAddShelf,
  folders,
  items,
  viewMode,
  sortMode,
  searchQuery,
  onOpenFolder,
  onOpenItem,
  onTogglePinFolder,
  onOpenImport,
  tagDrawerOpen,
  onCloseTagDrawer,
  onMergeTags,
}) => {
  const [mergeSource, setMergeSource] = useState('');
  const [mergeTarget, setMergeTarget] = useState('');

  const visibleFolders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = folders
      .map((f) => {
        const taggedItems = items.filter(
          (it) =>
            it.tags.includes(f.tag) &&
            (activeShelfId === 'all' || it.shelfId === activeShelfId)
        );
        const lastItem = [...taggedItems].sort((a, b) =>
          b.lastOpenedAt.localeCompare(a.lastOpenedAt)
        )[0];
        return { folder: f, count: taggedItems.length, lastItem };
      })
      .filter((entry) => {
        if (entry.count === 0 && activeShelfId !== 'all') return false;
        if (!q) return true;
        return (
          entry.folder.tag.toLowerCase().includes(q) ||
          (entry.lastItem && entry.lastItem.title.toLowerCase().includes(q))
        );
      });

    list.sort((a, b) => {
      if (sortMode === 'pinned') {
        if (a.folder.pinned !== b.folder.pinned) return a.folder.pinned ? -1 : 1;
        return b.folder.lastActiveAt.localeCompare(a.folder.lastActiveAt);
      }
      if (sortMode === 'alpha') return a.folder.tag.localeCompare(b.folder.tag);
      if (sortMode === 'frequent') return b.folder.usageCount - a.folder.usageCount;
      return b.folder.lastActiveAt.localeCompare(a.folder.lastActiveAt);
    });
    return list;
  }, [folders, items, activeShelfId, sortMode, searchQuery]);

  const matchingItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return items.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        it.materialType.toLowerCase().includes(q) ||
        it.tags.some((t) => t.toLowerCase().includes(q)) ||
        it.paragraphs.some((p) => p.toLowerCase().includes(q))
    );
  }, [items, searchQuery]);

  return (
    <main className="screen-content">
      <div className="shelf-pills">
        {shelves.map((s) => (
          <button
            key={s.id}
            className={`pill ${activeShelfId === s.id ? 'active' : ''}`}
            onClick={() => onSelectShelf(s.id)}
          >
            {s.name}
          </button>
        ))}
        <button
          className="pill dashed"
          onClick={() => {
            const name = window.prompt('New shelf name (e.g., Weekend Books):');
            if (name && name.trim()) onAddShelf(name.trim());
          }}
        >
          + Shelf
        </button>
      </div>

      {matchingItems.length > 0 && (
        <section className="search-hits">
          <div className="section-kicker">MATCHING MATERIALS ({matchingItems.length})</div>
          <div className="list-stack">
            {matchingItems.map((it) => (
              <button key={it.id} className="list-row" onClick={() => onOpenItem(it.id)}>
                <div>
                  <div className="row-title">
                    <span className="type-pill">{it.materialType}</span> {it.title}
                  </div>
                  <div className="row-meta">{it.tags.join(' · ')} · {it.progress}%</div>
                </div>
                <span className="row-arrow">→</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {items.length === 0 ? (
        <section className="empty-vault-card">
          <div className="section-kicker">YOUR SANCHAYA VAULT IS CLEAN</div>
          <h2 className="empty-vault-title">Add your first Material — PDF, EPUB, Web Article, Video, or ZIP</h2>
          <p className="modal-desc" style={{ maxWidth: 500, margin: '8px auto 18px' }}>
            Import files directly from local drive or clip any web article or YouTube link ad-free. PDFs preserve original visual pages with duplex book spreads, and every text material shares unified Aa controls.
          </p>
          <button className="primary-btn" onClick={onOpenImport}>
            + Add Material
          </button>
        </section>
      ) : (
        <>
          <div className="section-head">
            <span className="section-kicker">CATEGORIES · SORT: {sortMode.toUpperCase()}</span>
            <span className="section-kicker">{visibleFolders.length} FOLDERS</span>
          </div>

          {viewMode === 'grid' ? (
            <div className="folder-grid">
              {visibleFolders.map(({ folder, count, lastItem }) => {
                const coverUri =
                  lastItem?.coverDataUrl ||
                  generateFolderArtDataUri(
                    lastItem ? lastItem.coverSeed : folder.tag.length * 17,
                    folder.tag
                  );
                return (
                  <article key={folder.tag} className="folder-card" onClick={() => onOpenFolder(folder.tag)}>
                    <div className="folder-cover-wrap">
                      <img src={coverUri} alt={folder.tag} className="folder-cover-img" />
                      {lastItem && <span className="card-type-badge">{lastItem.materialType}</span>}
                      <button
                        className={`pin-badge ${folder.pinned ? 'pinned' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onTogglePinFolder(folder.tag);
                        }}
                        title="Pin folder"
                      >
                        {folder.pinned ? '★' : '☆'}
                      </button>
                    </div>
                    <div className="folder-card-body">
                      <div className="folder-card-title">{folder.tag}</div>
                      <div className="folder-card-sub">
                        {lastItem ? `Resume: ${lastItem.title}` : 'Empty category'}
                      </div>
                      <div className="folder-card-meta">
                        <span>{count} {count === 1 ? 'material' : 'materials'}</span>
                        {lastItem && (
                          <button
                            className="mini-link"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenItem(lastItem.id);
                            }}
                          >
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
              {visibleFolders.map(({ folder, count, lastItem }) => (
                <div key={folder.tag} className="list-row" onClick={() => onOpenFolder(folder.tag)}>
                  <div>
                    <div className="row-title">
                      {folder.pinned ? '★ ' : ''}
                      {folder.tag}
                    </div>
                    <div className="row-meta">
                      {count} materials {lastItem ? `· Last [${lastItem.materialType}]: ${lastItem.title}` : ''}
                    </div>
                  </div>
                  <span className="row-arrow">→</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {tagDrawerOpen && (
        <div className="modal-backdrop" onClick={onCloseTagDrawer}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Tag Cloud &amp; Reorganize</h2>
              <button className="icon-btn" onClick={onCloseTagDrawer}>✕</button>
            </div>
            <p className="modal-desc">
              One material can belong to multiple category folders without duplicating storage. Merge overlapping tags below.
            </p>
            {folders.length === 0 ? (
              <p className="modal-desc">Import a material to create your first category tags.</p>
            ) : (
              <>
                <div className="tag-cloud">
                  {folders.map((f) => (
                    <button key={f.tag} className="pill" onClick={() => { onCloseTagDrawer(); onOpenFolder(f.tag); }}>
                      {f.tag} ({items.filter((i) => i.tags.includes(f.tag)).length})
                    </button>
                  ))}
                </div>
                <div className="merge-box">
                  <div className="section-kicker">MERGE DUPLICATE TAGS</div>
                  <div className="merge-row">
                    <select value={mergeSource} onChange={(e) => setMergeSource(e.target.value)}>
                      <option value="">From tag…</option>
                      {folders.map((f) => <option key={f.tag} value={f.tag}>{f.tag}</option>)}
                    </select>
                    <span>→</span>
                    <select value={mergeTarget} onChange={(e) => setMergeTarget(e.target.value)}>
                      <option value="">Into tag…</option>
                      {folders.map((f) => <option key={f.tag} value={f.tag}>{f.tag}</option>)}
                    </select>
                  </div>
                  <button
                    className="primary-btn"
                    disabled={!mergeSource || !mergeTarget || mergeSource === mergeTarget}
                    onClick={() => {
                      onMergeTags(mergeSource, mergeTarget);
                      setMergeSource('');
                      setMergeTarget('');
                    }}
                  >
                    Merge Tags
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
