import React, { useEffect, useMemo, useState } from 'react';
import type { SanchayaItem, ViewMode } from '../types/sanchaya';
import { SMART_SHELF_UNSORTED, SMART_SHELF_VIDEOS } from '../data/seedVault';
import { resolveActiveCover } from '../lib/coverGenerator';

interface FolderScreenProps {
  shelfKey: string;
  shelfDisplayName: string;
  items: SanchayaItem[];
  viewMode: ViewMode;
  searchQuery: string;
  koshUnlocked: boolean;
  busyItemId: string | null;
  onOpenItem: (itemId: string) => void;
  onEditItem: (itemId: string) => void;
  onOpenSummary: (itemId: string) => void;
  onOpenImport: () => void;
  onExportItem: (itemId: string) => void;
  onShareItem?: (itemId: string) => void;
  onDownloadItem: (itemId: string) => void;
  onOffloadItem: (itemId: string) => void;
  onRemoveFromShelf: (itemId: string, shelfTag: string) => void;
  onDeleteItem: (itemId: string) => void;
  onGenerateSvgCover: (itemId: string) => void;
  onGenerateRasterCover: (itemId: string) => void;
  onRestoreOriginalCover: (itemId: string) => void;
  onAutoTagItem: (itemId: string) => void;
  onAutoOrganizeShelf: () => void;
}

export const FolderScreen: React.FC<FolderScreenProps> = ({
  shelfKey,
  shelfDisplayName,
  items,
  viewMode,
  searchQuery,
  koshUnlocked,
  busyItemId,
  onOpenItem,
  onEditItem,
  onOpenSummary,
  onOpenImport,
  onExportItem,
  onShareItem,
  onDownloadItem,
  onOffloadItem,
  onRemoveFromShelf,
  onDeleteItem,
  onGenerateSvgCover,
  onGenerateRasterCover,
  onRestoreOriginalCover,
  onAutoTagItem,
  onAutoOrganizeShelf,
}) => {
  const [activeSubTag, setActiveSubTag] = useState<string>('all');
  const [menuItemId, setMenuItemId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SanchayaItem | null>(null);

  const isCustomShelf = shelfKey !== SMART_SHELF_VIDEOS && shelfKey !== SMART_SHELF_UNSORTED;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuItemId(null);
        setDeleteTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const subTags = useMemo(() => {
    const set = new Set<string>();
    items.forEach((it) => it.tags.forEach((t) => { if (t !== shelfKey) set.add(t); }));
    return Array.from(set).sort();
  }, [items, shelfKey]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((it) => {
      if (activeSubTag !== 'all' && !it.tags.includes(activeSubTag)) return false;
      if (!q) return true;
      return (
        it.title.toLowerCase().includes(q) ||
        it.description.toLowerCase().includes(q) ||
        it.materialType.toLowerCase().includes(q) ||
        it.author.toLowerCase().includes(q) ||
        it.paragraphs.some((p) => p.toLowerCase().includes(q))
      );
    });
  }, [items, activeSubTag, searchQuery]);

  const activeMenuItem = useMemo(
    () => (menuItemId ? items.find((i) => i.id === menuItemId) || null : null),
    [menuItemId, items]
  );

  const requestDelete = (it: SanchayaItem) => {
    setMenuItemId(null);
    setDeleteTarget(it);
  };

  const deleteOtherShelves = deleteTarget
    ? deleteTarget.tags.filter((t) => t !== shelfKey)
    : [];

  return (
    <main className="screen-content">
      <div className="shelf-pills">
        {subTags.length > 0 && (
          <>
            <button className={`pill ${activeSubTag === 'all' ? 'active' : ''}`} onClick={() => setActiveSubTag('all')}>
              All in {shelfDisplayName}
            </button>
            {subTags.map((st) => (
              <button key={st} className={`pill ${activeSubTag === st ? 'active' : ''}`} onClick={() => setActiveSubTag(st)}>
                {st}
              </button>
            ))}
          </>
        )}
        {(shelfKey === SMART_SHELF_UNSORTED || items.length > 0) && (
          <button className="pill dashed" onClick={onAutoOrganizeShelf}>
            ✦ AI Auto-Tag Shelf
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <section className="empty-vault-card">
          <div className="section-kicker">{shelfDisplayName.toUpperCase()}</div>
          <h2 className="empty-vault-title">No materials on this Shelf yet</h2>
          <p className="modal-desc" style={{ maxWidth: 440, margin: '8px auto 16px' }}>
            Import a PDF, EPUB, X post, Web article, or video directly into “{shelfDisplayName}”.
          </p>
          <button className="primary-btn" onClick={onOpenImport}>+ Add to {shelfDisplayName}</button>
        </section>
      ) : (
        <>
          <div className="section-head">
            <span className="section-kicker">
              {shelfDisplayName.toUpperCase()} · {filtered.length} MATERIAL{filtered.length === 1 ? '' : 'S'}
            </span>
            <span className="section-kicker">TAP ⋯ FOR TAGS, COVER &amp; SUMMARY</span>
          </div>

          {viewMode === 'grid' ? (
            <div className="cover-grid">
              {filtered.map((it) => {
                const cov = resolveActiveCover(it, shelfDisplayName);
                const isBusy = busyItemId === it.id;

                return (
                  <article key={it.id} className="item-cover-card editorial-card" onClick={() => onOpenItem(it.id)}>
                    <div className={cov.isNativeBook ? 'cover-art-box' : 'editorial-art-box'}>
                      <img src={cov.src} alt={it.title} className="cover-art-img" onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0'; }} />
                      <span className="card-type-badge">{it.materialType}</span>
                      {it.storage === 'cloud-only' && (
                        <button
                          className="cloud-dotted-badge"
                          title="In Cloud — tap to download"
                          onClick={(e) => { e.stopPropagation(); onDownloadItem(it.id); }}
                        >
                          ☁ Sync
                        </button>
                      )}
                      {isBusy && <div className="busy-overlay">Working…</div>}
                      {cov.effectiveMode === 'procedural' && !isBusy && (
                        <button
                          className="regen-btn"
                          title={koshUnlocked ? 'Generate $0 AI SVG Cover' : 'Edit Cover'}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (koshUnlocked) onGenerateSvgCover(it.id);
                            else onEditItem(it.id);
                          }}
                        >
                          ✦
                        </button>
                      )}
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
                              setMenuItemId(it.id);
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
              {filtered.map((it) => (
                <div key={it.id} className="list-row" onClick={() => onOpenItem(it.id)}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row-title">
                      <span className="type-pill">{it.materialType}</span> {it.bookmarked ? '🔖 ' : ''}{it.title}
                    </div>
                    <div className="card-desc-text" style={{ marginTop: 3 }}>{it.description}</div>
                    <div className="row-meta">{it.tags.join(' · ')} · {it.sizeLabel} · {it.progress}%</div>
                  </div>
                  <div className="row-right" style={{ display: 'flex', gap: 8 }}>
                    {onShareItem && <button className="text-btn" onClick={(e) => { e.stopPropagation(); onShareItem(it.id); }}>Share</button>}
                    <button className="text-btn" onClick={(e) => { e.stopPropagation(); onOpenSummary(it.id); }}>Summary</button>
                    <button className="text-btn" onClick={(e) => { e.stopPropagation(); onEditItem(it.id); }}>Edit</button>
                    <button className="text-btn" onClick={(e) => { e.stopPropagation(); requestDelete(it); }}>Delete</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {activeMenuItem && (
        <div className="action-sheet-backdrop" onClick={() => setMenuItemId(null)}>
          <div className="action-sheet-card" onClick={(e) => e.stopPropagation()}>
            <div className="action-sheet-head">
              <div style={{ minWidth: 0 }}>
                <div className="action-sheet-title">{activeMenuItem.title}</div>
                <div className="row-meta">
                  {activeMenuItem.materialType} · {activeMenuItem.tags.length > 0 ? activeMenuItem.tags.join(' · ') : shelfDisplayName}
                </div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setMenuItemId(null)} aria-label="Close menu">✕</button>
            </div>
            <div className="action-sheet-list">
              <button type="button" onClick={() => { onOpenSummary(activeMenuItem.id); setMenuItemId(null); }}>📋 Summary &amp; Brief</button>
              <button type="button" onClick={() => { onEditItem(activeMenuItem.id); setMenuItemId(null); }}>✎ Edit Material, Tags &amp; Cover</button>
              <button type="button" onClick={() => { onAutoTagItem(activeMenuItem.id); setMenuItemId(null); }}>✦ AI Auto-Tag &amp; Summary</button>
              <button type="button" onClick={() => { onGenerateSvgCover(activeMenuItem.id); setMenuItemId(null); }}>✦ Free AI SVG Cover ($0)</button>
              <button type="button" onClick={() => { onGenerateRasterCover(activeMenuItem.id); setMenuItemId(null); }}>🖼 AI Raster Cover (Paid)</button>
              {(Boolean(activeMenuItem.nativeCoverDataUrl) ||
                (activeMenuItem.materialType === 'PDF' && Boolean(activeMenuItem.hasLocalBlob)) ||
                activeMenuItem.materialType === 'YT') && (
                <button type="button" onClick={() => { onRestoreOriginalCover(activeMenuItem.id); setMenuItemId(null); }}>↺ Restore Original Cover</button>
              )}
              {onShareItem && <button type="button" onClick={() => { onShareItem(activeMenuItem.id); setMenuItemId(null); }}>↗ Share Material…</button>}
              <button type="button" onClick={() => { onExportItem(activeMenuItem.id); setMenuItemId(null); }}>📦 Export / Combine</button>
              {activeMenuItem.storage === 'cloud-only' ? (
                <button type="button" onClick={() => { onDownloadItem(activeMenuItem.id); setMenuItemId(null); }}>↓ Download to Device</button>
              ) : (
                <button type="button" onClick={() => { onOffloadItem(activeMenuItem.id); setMenuItemId(null); }}>☁ Remove Local Copy Only</button>
              )}
              <button type="button" className="danger" onClick={() => requestDelete(activeMenuItem)}>
                {isCustomShelf && activeMenuItem.tags.length > 1
                  ? `✕ Remove from "${shelfDisplayName}" / Delete…`
                  : '✕ Delete Material…'}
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
                <div className="action-sheet-title">
                  {isCustomShelf && deleteOtherShelves.length > 0
                    ? `Remove from "${shelfDisplayName}"?`
                    : 'Delete Material Permanently?'}
                </div>
                <div className="row-meta">{deleteTarget.title}</div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setDeleteTarget(null)}>✕</button>
            </div>

            {isCustomShelf && deleteOtherShelves.length > 0 ? (
              <div className="form-stack" style={{ padding: '12px 14px 14px' }}>
                <p className="modal-desc" style={{ margin: 0 }}>
                  This material also belongs to <strong>{deleteOtherShelves.join(', ')}</strong>. Choose whether to remove it only from <strong>{shelfDisplayName}</strong>, or delete it permanently from all shelves and Google Drive.
                </p>
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => {
                    onRemoveFromShelf(deleteTarget.id, shelfKey);
                    setDeleteTarget(null);
                  }}
                >
                  Remove from “{shelfDisplayName}” Only (Keep in {deleteOtherShelves.length} other{deleteOtherShelves.length === 1 ? ' shelf' : ' shelves'})
                </button>
                <button
                  type="button"
                  className="danger-outline-btn"
                  onClick={() => {
                    onDeleteItem(deleteTarget.id);
                    setDeleteTarget(null);
                  }}
                >
                  ✕ Delete Permanently from ALL Shelves &amp; Drive
                </button>
                <button type="button" className="pill" onClick={() => setDeleteTarget(null)}>Cancel</button>
              </div>
            ) : (
              <div className="form-stack" style={{ padding: '12px 14px 14px' }}>
                <p className="modal-desc" style={{ margin: 0 }}>
                  This will remove “{deleteTarget.title}” from your library and Google Drive sync.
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
            )}
          </div>
        </div>
      )}
    </main>
  );
};
