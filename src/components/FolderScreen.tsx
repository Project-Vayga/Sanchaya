import React, { useMemo, useState } from 'react';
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
  onDownloadItem: (itemId: string) => void;
  onOffloadItem: (itemId: string) => void;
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
  onDownloadItem,
  onOffloadItem,
  onDeleteItem,
  onGenerateSvgCover,
  onGenerateRasterCover,
  onRestoreOriginalCover,
  onAutoTagItem,
  onAutoOrganizeShelf,
}) => {
  const [activeSubTag, setActiveSubTag] = useState<string>('all');
  const [menuItemId, setMenuItemId] = useState<string | null>(null);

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

  const handleOpenOrFetch = (it: SanchayaItem) => {
    if (it.storage === 'cloud-only') onDownloadItem(it.id);
    onOpenItem(it.id);
  };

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
            ✦ Auto-Tag Shelf via Kosh
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <section className="empty-vault-card">
          <div className="section-kicker">{shelfDisplayName.toUpperCase()}</div>
          <h2 className="empty-vault-title">No materials on this shelf yet</h2>
          <button className="primary-btn" onClick={onOpenImport}>+ Add Material</button>
        </section>
      ) : (
        <>
          <div className="section-head">
            <span className="section-kicker">{filtered.length} MATERIAL{filtered.length === 1 ? '' : 'S'}</span>
            <span className="section-kicker">
              {shelfKey === SMART_SHELF_VIDEOS ? 'SMART VIDEOS SHELF' : 'TAP ⋯ TO EDIT TAGS & COVER'}
            </span>
          </div>

          {viewMode === 'grid' ? (
            <div className="cover-grid">
              {filtered.map((it) => {
                const cov = resolveActiveCover(it, shelfDisplayName);
                const isBusy = busyItemId === it.id;
                const canRestoreOrig =
                  Boolean(it.nativeCoverDataUrl) ||
                  (it.materialType === 'PDF' && Boolean(it.hasLocalBlob)) ||
                  it.materialType === 'YT';

                return (
                  <article key={it.id} className="item-cover-card editorial-card" onClick={() => handleOpenOrFetch(it)}>
                    <div className={cov.isNativeBook ? 'cover-art-box' : 'editorial-art-box'}>
                      <img src={cov.src} alt={it.title} className="cover-art-img" onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = "0"; }} />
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
                          onClick={(e) => {
                            e.stopPropagation();
                            setMenuItemId(menuItemId === it.id ? null : it.id);
                          }}
                          >
                            ⋯
                          </button>
                        </div>
                      </div>
                    </div>

                    {menuItemId === it.id && (
                      <div className="context-menu" onClick={(e) => e.stopPropagation()}>
                        <button onClick={() => { onOpenSummary(it.id); setMenuItemId(null); }}>📋 Summary &amp; Brief</button>
                        <button onClick={() => { onEditItem(it.id); setMenuItemId(null); }}>✎ Edit Material, Tags &amp; Cover</button>
                        <button onClick={() => { onAutoTagItem(it.id); setMenuItemId(null); }}>✦ Kosh Auto-Tag &amp; Summary</button>
                        <button onClick={() => { onGenerateSvgCover(it.id); setMenuItemId(null); }}>✦ Free AI SVG Cover ($0)</button>
                        <button onClick={() => { onGenerateRasterCover(it.id); setMenuItemId(null); }}>🖼 AI Raster Cover (Paid)</button>
                        {canRestoreOrig && (
                          <button onClick={() => { onRestoreOriginalCover(it.id); setMenuItemId(null); }}>↺ Restore Original Cover</button>
                        )}
                        <button onClick={() => { onExportItem(it.id); setMenuItemId(null); }}>↗ Export / Combine</button>
                        {it.storage === 'cloud-only' ? (
                          <button onClick={() => { onDownloadItem(it.id); setMenuItemId(null); }}>↓ Download to Device</button>
                        ) : (
                          <button onClick={() => { onOffloadItem(it.id); setMenuItemId(null); }}>☁ Remove from Device</button>
                        )}
                        <button className="danger" onClick={() => { onDeleteItem(it.id); setMenuItemId(null); }}>✕ Delete Material</button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="list-stack">
              {filtered.map((it) => (
                <div key={it.id} className="list-row" onClick={() => handleOpenOrFetch(it)}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row-title">
                      <span className="type-pill">{it.materialType}</span> {it.bookmarked ? '🔖 ' : ''}{it.title}
                    </div>
                    <div className="card-desc-text" style={{ marginTop: 3 }}>{it.description}</div>
                    <div className="row-meta">{it.author} · {it.tags.join(' · ')} · {it.sizeLabel} · {it.progress}%</div>
                  </div>
                  <div className="row-right" style={{ display: 'flex', gap: 8 }}>
                    <button className="text-btn" onClick={(e) => { e.stopPropagation(); onEditItem(it.id); }}>Edit</button>
                    <button className="text-btn" onClick={(e) => { e.stopPropagation(); onExportItem(it.id); }}>Export</button>
                    <button className="text-btn" onClick={(e) => { e.stopPropagation(); onDeleteItem(it.id); }}>Delete</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </main>
  );
};
