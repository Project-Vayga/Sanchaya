import React, { useMemo, useState } from 'react';
import type { FolderMeta, SanchayaItem, Shelf, SortMode, ViewMode } from '../types/sanchaya';
import { generateProceduralCoverDataUri } from '../lib/coverGenerator';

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
  tagDrawerOpen: boolean;
  onCloseTagDrawer: () => void;
  onMergeTags: (fromTag: string, toTag: string) => void;
  importOpen: boolean;
  onCloseImport: () => void;
  onImportItem: (payload: { title: string; kind: SanchayaItem['kind']; tags: string[]; body: string }) => void;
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
  tagDrawerOpen,
  onCloseTagDrawer,
  onMergeTags,
  importOpen,
  onCloseImport,
  onImportItem,
}) => {
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState<SanchayaItem['kind']>('document');
  const [newTag, setNewTag] = useState(folders[0]?.tag || 'AI Models');
  const [newBody, setNewBody] = useState('');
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
        if (!q) return activeShelfId === 'all' || entry.count > 0;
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
        it.tags.some((t) => t.toLowerCase().includes(q)) ||
        it.paragraphs.some((p) => p.toLowerCase().includes(q))
    );
  }, [items, searchQuery]);

  const handleImportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    onImportItem({
      title: newTitle.trim(),
      kind: newKind,
      tags: [newTag.trim() || 'AI Models'],
      body:
        newBody.trim() ||
        'Imported cleanly into Sanchaya. All formats—web essays, PDFs, EPUBs, and notes—normalize into the same distraction-free reading and synthesis canvas.',
    });
    setNewTitle('');
    setNewBody('');
    onCloseImport();
  };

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
          <div className="section-kicker">MATCHING VAULT ITEMS ({matchingItems.length})</div>
          <div className="list-stack">
            {matchingItems.map((it) => (
              <button key={it.id} className="list-row" onClick={() => onOpenItem(it.id)}>
                <div>
                  <div className="row-title">{it.title}</div>
                  <div className="row-meta">{it.tags.join(' · ')} · {it.progress}%</div>
                </div>
                <span className="row-arrow">→</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="section-head">
        <span className="section-kicker">CATEGORIES · SORT: {sortMode.toUpperCase()}</span>
        <span className="section-kicker">{visibleFolders.length} FOLDERS</span>
      </div>

      {viewMode === 'grid' ? (
        <div className="folder-grid">
          {visibleFolders.map(({ folder, count, lastItem }) => {
            const coverUri = generateProceduralCoverDataUri(
              lastItem ? lastItem.title : folder.tag,
              lastItem ? lastItem.coverSeed : folder.tag.length * 17,
              folder.tag
            );
            return (
              <article key={folder.tag} className="folder-card" onClick={() => onOpenFolder(folder.tag)}>
                <div className="folder-cover-wrap">
                  <img src={coverUri} alt={folder.tag} className="folder-cover-img" />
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
                    <span>{count} {count === 1 ? 'item' : 'items'}</span>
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
                  {count} items {lastItem ? `· Last: ${lastItem.title}` : ''}
                </div>
              </div>
              <span className="row-arrow">→</span>
            </div>
          ))}
        </div>
      )}

      {tagDrawerOpen && (
        <div className="modal-backdrop" onClick={onCloseTagDrawer}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Tag Cloud &amp; Reorganize</h2>
              <button className="icon-btn" onClick={onCloseTagDrawer}>✕</button>
            </div>
            <p className="modal-desc">
              One item can belong to multiple category folders without duplicating storage. Merge overlapping tags below.
            </p>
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
          </div>
        </div>
      )}

      {importOpen && (
        <div className="modal-backdrop" onClick={onCloseImport}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Import to Sanchaya Vault</h2>
              <button className="icon-btn" onClick={onCloseImport}>✕</button>
            </div>
            <p className="modal-desc">
              Articles, PDFs, EPUBs, videos, and .ZIP packages normalize into one unified reading &amp; study experience.
            </p>
            <form onSubmit={handleImportSubmit} className="form-stack">
              <label>
                <span>Title or Source URL</span>
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g., Sovereign AI Grid Report.pdf"
                  required
                />
              </label>
              <label>
                <span>Media Kind</span>
                <select value={newKind} onChange={(e) => setNewKind(e.target.value as SanchayaItem['kind'])}>
                  <option value="document">Document (Web / PDF / EPUB)</option>
                  <option value="video">Video (YouTube / Local MP4)</option>
                  <option value="package">Phase 3 .ZIP Review Package</option>
                </select>
              </label>
              <label>
                <span>Primary Category Tag</span>
                <input
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  placeholder="AI Models"
                />
              </label>
              <label>
                <span>Content / Notes Excerpt</span>
                <textarea
                  rows={4}
                  value={newBody}
                  onChange={(e) => setNewBody(e.target.value)}
                  placeholder="Paste text or leave blank for starter preview…"
                />
              </label>
              <button type="submit" className="primary-btn">Save Locally &amp; Generate Cover</button>
            </form>
          </div>
        </div>
      )}
    </main>
  );
};
