import React, { useMemo, useState } from 'react';
import type { SanchayaItem, ViewMode } from '../types/sanchaya';
import { generateProceduralCoverDataUri } from '../lib/coverGenerator';

interface FolderScreenProps {
  folderTag: string;
  items: SanchayaItem[];
  viewMode: ViewMode;
  searchQuery: string;
  hasOpenRouterKey: boolean;
  busyItemId: string | null;
  onOpenItem: (itemId: string) => void;
  onOpenImport: () => void;
  onExportItem: (itemId: string) => void;
  onDownloadItem: (itemId: string) => void;
  onOffloadItem: (itemId: string) => void;
  onDeleteItem: (itemId: string) => void;
  onRegenerateCover: (itemId: string, useAI: boolean) => void;
  onAutoTagItem: (itemId: string) => void;
}

export const FolderScreen: React.FC<FolderScreenProps> = ({
  folderTag,
  items,
  viewMode,
  searchQuery,
  hasOpenRouterKey,
  busyItemId,
  onOpenItem,
  onOpenImport,
  onExportItem,
  onDownloadItem,
  onOffloadItem,
  onDeleteItem,
  onRegenerateCover,
  onAutoTagItem,
}) => {
  const [activeSubTag, setActiveSubTag] = useState<string>('all');
  const [menuItemId, setMenuItemId] = useState<string | null>(null);

  const subTags = useMemo(() => {
    const set = new Set<string>();
    items.forEach((it) => it.tags.forEach((t) => { if (t !== folderTag) set.add(t); }));
    return Array.from(set);
  }, [items, folderTag]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((it) => {
      if (activeSubTag !== 'all' && !it.tags.includes(activeSubTag)) return false;
      if (!q) return true;
      return (
        it.title.toLowerCase().includes(q) ||
        it.materialType.toLowerCase().includes(q) ||
        it.author.toLowerCase().includes(q) ||
        it.paragraphs.some((p) => p.toLowerCase().includes(q))
      );
    });
  }, [items, activeSubTag, searchQuery]);

  const handleOpenOrFetch = (it: SanchayaItem) => {
    if (it.storage === 'cloud-only') {
      onDownloadItem(it.id);
    }
    onOpenItem(it.id);
  };

  return (
    <main className="screen-content">
      {subTags.length > 0 && (
        <div className="shelf-pills">
          <button
            className={`pill ${activeSubTag === 'all' ? 'active' : ''}`}
            onClick={() => setActiveSubTag('all')}
          >
            All in {folderTag}
          </button>
          {subTags.map((st) => (
            <button
              key={st}
              className={`pill ${activeSubTag === st ? 'active' : ''}`}
              onClick={() => setActiveSubTag(st)}
            >
              {st}
            </button>
          ))}
        </div>
      )}

      {filtered.length === 0 ? (
        <section className="empty-vault-card">
          <div className="section-kicker">{folderTag.toUpperCase()}</div>
          <h2 className="empty-vault-title">No materials in this folder yet</h2>
          <button className="primary-btn" onClick={onOpenImport}>
            + Add Material to {folderTag}
          </button>
        </section>
      ) : (
        <>
          <div className="section-head">
            <span className="section-kicker">{filtered.length} MATERIALS</span>
            <span className="section-kicker">DOTTED CLOUD = IN CLOUD ONLY</span>
          </div>

          {viewMode === 'grid' ? (
            <div className="cover-grid">
              {filtered.map((it) => {
                const cover =
                  it.coverDataUrl ||
                  generateProceduralCoverDataUri(it.title, it.coverSeed, it.tags[0] || folderTag);
                const isBusy = busyItemId === it.id;
                return (
                  <article key={it.id} className="item-cover-card" onClick={() => handleOpenOrFetch(it)}>
                    <div className="cover-art-box">
                      <img src={cover} alt={it.title} className="cover-art-img" />
                      <span className="card-type-badge">{it.materialType}</span>
                      {it.storage === 'cloud-only' && (
                        <button
                          className="cloud-dotted-badge"
                          title="In Cloud — tap to bring onto device"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDownloadItem(it.id);
                          }}
                        >
                          ☁ Sync
                        </button>
                      )}
                      {isBusy && <div className="busy-overlay">Working…</div>}
                      {!it.coverDataUrl && !isBusy && (
                        <button
                          className="regen-btn"
                          title={hasOpenRouterKey ? 'Generate AI Cover via OpenRouter' : 'Regenerate Sutra Cover'}
                          onClick={(e) => {
                            e.stopPropagation();
                            onRegenerateCover(it.id, hasOpenRouterKey);
                          }}
                        >
                          {hasOpenRouterKey ? '✦' : '↻'}
                        </button>
                      )}
                    </div>

                    <div className="item-card-foot">
                      <div className="item-card-title">{it.title}</div>
                      <div className="item-card-meta">
                        <span>{it.sizeLabel} · {it.progress}%</span>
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

                    {menuItemId === it.id && (
                      <div className="context-menu" onClick={(e) => e.stopPropagation()}>
                        <button onClick={() => { onExportItem(it.id); setMenuItemId(null); }}>
                          ↗ Export / Combine
                        </button>
                        {hasOpenRouterKey && (
                          <button onClick={() => { onAutoTagItem(it.id); setMenuItemId(null); }}>
                            ✦ AI Auto-Tag
                          </button>
                        )}
                        <button onClick={() => { onRegenerateCover(it.id, hasOpenRouterKey); setMenuItemId(null); }}>
                          {hasOpenRouterKey ? '✦ Generate AI Cover' : '↻ Regenerate Cover'}
                        </button>
                        {it.storage === 'cloud-only' ? (
                          <button onClick={() => { onDownloadItem(it.id); setMenuItemId(null); }}>
                            ↓ Download to Device
                          </button>
                        ) : (
                          <button onClick={() => { onOffloadItem(it.id); setMenuItemId(null); }}>
                            ☁ Remove from Device (Keep Cloud)
                          </button>
                        )}
                        <button className="danger" onClick={() => { onDeleteItem(it.id); setMenuItemId(null); }}>
                          ✕ Delete from Cloud &amp; Device
                        </button>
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
                  <div>
                    <div className="row-title">
                      <span className="type-pill">{it.materialType}</span>{' '}
                      {it.bookmarked ? '🔖 ' : ''}
                      {it.title}
                    </div>
                    <div className="row-meta">
                      {it.author} · {it.sizeLabel} · {it.progress}%
                    </div>
                  </div>
                  <div className="row-right">
                    {it.storage === 'cloud-only' ? (
                      <button
                        className="cloud-dotted-pill"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDownloadItem(it.id);
                        }}
                      >
                        ☁ In Cloud
                      </button>
                    ) : (
                      <button
                        className="mini-link"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOffloadItem(it.id);
                        }}
                      >
                        Offload
                      </button>
                    )}
                    <button
                      className="text-btn"
                      style={{ marginLeft: 10 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onExportItem(it.id);
                      }}
                    >
                      Export
                    </button>
                    <button
                      className="text-btn"
                      style={{ marginLeft: 8 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteItem(it.id);
                      }}
                    >
                      Delete
                    </button>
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
