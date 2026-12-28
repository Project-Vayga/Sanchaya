import React, { useMemo, useState } from 'react';
import type { BookmarkItem, ViewMode } from '../types/sanchaya';
import { generateEditorialArtDataUri } from '../lib/coverGenerator';

interface BookmarksScreenProps {
  bookmarks: BookmarkItem[];
  viewMode: ViewMode;
  searchQuery: string;
  downloadingId: string | null;
  onDownloadToReadingRoom: (bookmark: BookmarkItem) => Promise<void>;
  onDeleteBookmark: (id: string) => void;
  onOpenAddBookmark: () => void;
}

export const BookmarksScreen: React.FC<BookmarksScreenProps> = ({
  bookmarks,
  viewMode,
  searchQuery,
  downloadingId,
  onDownloadToReadingRoom,
  onDeleteBookmark,
  onOpenAddBookmark,
}) => {
  const [activeTag, setActiveTag] = useState<string>('all');

  const allTags = useMemo(() => {
    const set = new Set<string>();
    bookmarks.forEach((b) => b.tags.forEach((t) => set.add(t)));
    return Array.from(set).sort();
  }, [bookmarks]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return bookmarks.filter((b) => {
      if (activeTag !== 'all' && !b.tags.includes(activeTag)) return false;
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.description.toLowerCase().includes(q) ||
        b.url.toLowerCase().includes(q) ||
        b.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [bookmarks, activeTag, searchQuery]);

  return (
    <main className="screen-content">
      {allTags.length > 0 && (
        <div className="shelf-pills">
          <button className={`pill ${activeTag === 'all' ? 'active' : ''}`} onClick={() => setActiveTag('all')}>
            All Bookmarks ({bookmarks.length})
          </button>
          {allTags.map((t) => (
            <button key={t} className={`pill ${activeTag === t ? 'active' : ''}`} onClick={() => setActiveTag(t)}>
              {t}
            </button>
          ))}
        </div>
      )}

      {filtered.length === 0 ? (
        <section className="empty-vault-card">
          <div className="section-kicker">BOOKMARKS LIBRARY · REFERENCE QUEUE</div>
          <h2 className="empty-vault-title">Save links here without cluttering your Reading Room</h2>
          <p className="modal-desc" style={{ maxWidth: 480, margin: '8px auto 18px' }}>
            Keep web articles, X posts, and YouTube links lightweight until you are ready to read them. Tap <strong>↓</strong> on any bookmark to clip it offline and move it straight into your Reading Room.
          </p>
          <button className="primary-btn" onClick={onOpenAddBookmark}>+ Save Bookmark Link</button>
        </section>
      ) : (
        <>
          <div className="section-head">
            <span className="section-kicker">{filtered.length} BOOKMARKED LINK{filtered.length === 1 ? '' : 'S'}</span>
            <span className="section-kicker">↓ DOWNLOADS &amp; MOVES TO READING ROOM</span>
          </div>

          {viewMode === 'grid' ? (
            <div className="cover-grid">
              {filtered.map((bm) => {
                const cover = bm.coverDataUrl || generateEditorialArtDataUri(bm.coverSeed, bm.materialType, bm.tags[0] || 'Link');
                const busy = downloadingId === bm.id;
                return (
                  <article key={bm.id} className="item-cover-card editorial-card">
                    <div
                      className="editorial-art-box"
                      onClick={() => window.open(bm.url, '_blank', 'noopener,noreferrer')}
                      title="Open live link"
                    >
                      <img src={cover} alt={bm.title} className="cover-art-img" />
                      <span className="card-type-badge">{bm.materialType}</span>
                      <button
                        type="button"
                        className="bm-download-fab"
                        disabled={busy}
                        title="Download & move to Reading Room"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDownloadToReadingRoom(bm);
                        }}
                      >
                        {busy ? '…' : '↓'}
                      </button>
                      {busy && <div className="busy-overlay">Clipping…</div>}
                    </div>
                    <div className="item-card-foot">
                      <div className="item-card-title">{bm.title}</div>
                      <div className="card-desc-text">{bm.description}</div>
                      <div className="item-card-meta">
                        <span>{bm.sourceLabel}</span>
                        <button type="button" className="text-btn" onClick={() => onDeleteBookmark(bm.id)}>Remove</button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="list-stack">
              {filtered.map((bm) => {
                const busy = downloadingId === bm.id;
                return (
                  <div key={bm.id} className="list-row">
                    <div style={{ flex: 1, minWidth: 0 }} onClick={() => window.open(bm.url, '_blank', 'noopener,noreferrer')}>
                      <div className="row-title"><span className="type-pill">{bm.materialType}</span> {bm.title}</div>
                      <div className="card-desc-text" style={{ marginTop: 3 }}>{bm.description}</div>
                      <div className="row-meta">{bm.sourceLabel} · {bm.tags.join(' · ')}</div>
                    </div>
                    <div className="row-right" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <button type="button" className="pill active" disabled={busy} onClick={() => onDownloadToReadingRoom(bm)}>
                        {busy ? 'Clipping…' : '↓ Read Offline'}
                      </button>
                      <button type="button" className="text-btn" onClick={() => onDeleteBookmark(bm.id)}>✕</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </main>
  );
};
