import React, { useState } from 'react';
import type { ContentBlock, KoshCatalog, KoshPrefs, KoshRuntimeSession, SanchayaItem } from '../types/sanchaya';
import { koshCleanFormatBlocks } from '../lib/koshRouter';
import { cacheClippedImagesOffline, quickCleanBlocks, reclipArticleBlocks } from '../lib/importer';

interface FormatterModalProps {
  item: SanchayaItem;
  catalog: KoshCatalog;
  koshPrefs: KoshPrefs;
  koshSession: KoshRuntimeSession;
  onClose: () => void;
  onSaveEdits: (patch: { title: string; author: string; description: string; blocks: ContentBlock[] }) => void;
}

const BLOCK_TYPES: Array<{ key: ContentBlock['type']; label: string }> = [
  { key: 'h1', label: 'H1' },
  { key: 'h2', label: 'H2' },
  { key: 'h3', label: 'H3' },
  { key: 'p', label: 'P' },
  { key: 'blockquote', label: 'Quote' },
  { key: 'li', label: 'Bullet' },
];

export const FormatterModal: React.FC<FormatterModalProps> = ({
  item,
  catalog,
  koshPrefs,
  koshSession,
  onClose,
  onSaveEdits,
}) => {
  const [title, setTitle] = useState(item.title);
  const [author, setAuthor] = useState(item.author);
  const [description, setDescription] = useState(item.description);
  const [blocks, setBlocks] = useState<ContentBlock[]>(
    item.blocks && item.blocks.length > 0
      ? item.blocks.map((b) => ({ ...b }))
      : item.paragraphs.map((text) => ({ type: 'p', text }))
  );
  const [dirty, setDirty] = useState(false);
  const [formattedReady, setFormattedReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: 'info' | 'ok' | 'err'; text: string } | null>(null);

  const uncachedImgCount = blocks.filter((b) => b.type === 'img' && b.src && !b.cachedSrc && /^https?:\/\//i.test(b.src)).length;

  const commitSave = () => {
    onSaveEdits({
      title: title.trim() || item.title,
      author: author.trim() || item.author,
      description: description.trim() || item.description,
      blocks: blocks.filter((b) => b.type === 'img' || b.type === 'hr' || b.type === 'table' || (b.text && b.text.trim().length > 0)),
    });
    onClose();
  };

  const updateBlock = (idx: number, patch: Partial<ContentBlock>) => {
    setDirty(true);
    setBlocks((prev) => prev.map((b, i) => (i === idx ? { ...b, ...patch } : b)));
  };

  const deleteBlock = (idx: number) => {
    setDirty(true);
    setBlocks((prev) => prev.filter((_, i) => i !== idx));
  };

  const mergeWithPrev = (idx: number) => {
    if (idx <= 0) return;
    setDirty(true);
    setBlocks((prev) => {
      const target = prev[idx - 1];
      const cur = prev[idx];
      if (!target.text || !cur.text) return prev;
      const merged = { ...target, text: `${target.text} ${cur.text}` };
      return [...prev.slice(0, idx - 1), merged, ...prev.slice(idx + 1)];
    });
  };

  const handleReclipStructure = async () => {
    if (!item.sourceUrl) return;
    setBusy(true);
    setStatus({ kind: 'info', text: 'Re-fetching original source to restore headings, tables & diagrams…' });
    try {
      const res = await reclipArticleBlocks(item.sourceUrl, koshPrefs.jinaApiKey);
      setBlocks(res.blocks);
      if (res.description) setDescription(res.description);
      setDirty(true);
      setFormattedReady(true);
      setStatus({ kind: 'ok', text: 'Structure restored! Tap the green ✓ Save Format & Sync button above.' });
    } catch (err) {
      setStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Re-clip failed.' });
    }
    setBusy(false);
  };

  const handleCacheImages = async () => {
    setBusy(true);
    setStatus({ kind: 'info', text: 'Caching article diagrams for offline reading…' });
    try {
      const { blocks: nextBlocks, cachedCount } = await cacheClippedImagesOffline(blocks, 12);
      setBlocks(nextBlocks);
      if (cachedCount > 0) {
        setDirty(true);
        setStatus({ kind: 'ok', text: `Cached ${cachedCount} diagram(s) offline! Tap ✓ Save Format above.` });
      } else {
        setStatus({ kind: 'err', text: 'Remote host blocked browser CORS caching (images still work online, or cache 100% inside the Android APK).' });
      }
    } catch {
      setStatus({ kind: 'err', text: 'Could not cache remote images.' });
    }
    setBusy(false);
  };

  const handleQuickLocalFormat = () => {
    const cleaned = quickCleanBlocks(blocks, title);
    setBlocks(cleaned);
    setDirty(true);
    setFormattedReady(true);
    setStatus({ kind: 'ok', text: `Instant format applied (${cleaned.length} clean blocks, all diagrams & tables kept). Tap ✓ Save Format & Sync above.` });
  };

  const handleKoshCleanFormat = async () => {
    const activeBinding = koshPrefs.bindings.formatting;
    const routeLabel = activeBinding ? `${activeBinding.providerId} / ${activeBinding.modelId}` : 'Yantra Kosh';
    setBusy(true);
    setFormattedReady(false);
    setStatus({ kind: 'info', text: `Formatting via ${routeLabel} (keeping all diagrams & tables)…` });
    try {
      const res = await koshCleanFormatBlocks(title, blocks, catalog, koshPrefs, koshSession);
      setBlocks(res.blocks);
      if (res.description) setDescription(res.description);
      setDirty(true);
      setFormattedReady(true);
      setStatus({ kind: 'ok', text: `Formatting ready (${res.blocks.length} clean blocks)! Tap the green ✓ Save Format & Sync button above.` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kosh formatter failed.';
      setStatus({ kind: 'err', text: `Kosh format failed: ${msg}` });
    }
    setBusy(false);
  };

  return (
    <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal-sheet wide-sheet formatter-sheet" onClick={(e) => e.stopPropagation()}>
        {/* Sticky Top Header + Morphing Action Bar (Zero Scrolling Needed to Save!) */}
        <div className="formatter-sticky-head">
          <div className="modal-head" style={{ marginBottom: 8 }}>
            <h2>Sanchaya Formatter &amp; Editor</h2>
            <button className="icon-btn" onClick={onClose} disabled={busy}>✕</button>
          </div>

          <div className="formatter-top-actions">
            {koshSession.accessMode !== 'locked' && (
              formattedReady ? (
                <>
                  <button
                    type="button"
                    className="save-morph-btn"
                    onClick={commitSave}
                    disabled={busy}
                  >
                    ✓ Save Format &amp; Sync
                  </button>
                  <button
                    type="button"
                    className="pill"
                    onClick={handleKoshCleanFormat}
                    disabled={busy}
                    title="Re-run Kosh Clean Format"
                  >
                    ↻ Re-run Kosh
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="pill active"
                  onClick={handleKoshCleanFormat}
                  disabled={busy}
                >
                  {busy ? 'Formatting…' : '✦ Kosh Clean Format'}
                </button>
              )
            )}

            <button
              type="button"
              className="pill"
              onClick={handleQuickLocalFormat}
              disabled={busy}
              title="Instant offline clutter removal & heading/bullet formatting ($0)"
            >
              ✦ Quick Format ($0)
            </button>

            {item.sourceUrl && (
              <button type="button" className="pill" onClick={handleReclipStructure} disabled={busy}>
                ↻ Re-clip
              </button>
            )}

            {uncachedImgCount > 0 && (
              <button type="button" className="pill" onClick={handleCacheImages} disabled={busy}>
                ↓ Cache {uncachedImgCount} Img{uncachedImgCount === 1 ? '' : 's'}
              </button>
            )}

            <button
              type="button"
              className="pill"
              onClick={() => {
                setDirty(true);
                setBlocks((prev) => [...prev, { type: 'p', text: '' }]);
              }}
              disabled={busy}
            >
              + Para
            </button>

            {(!formattedReady || koshSession.accessMode === 'locked') && (
              <button
                type="button"
                className={dirty ? 'save-morph-btn' : 'pill'}
                onClick={commitSave}
                disabled={busy}
                style={{ marginLeft: 'auto' }}
              >
                {dirty ? '✓ Save Format' : 'Save'}
              </button>
            )}
          </div>

          {status && (
            <div className={`formatter-status-banner kind-${status.kind}`}>
              <span>{status.text}</span>
              {status.kind === 'err' && !busy && (
                <button type="button" className="pill" onClick={handleQuickLocalFormat} style={{ flexShrink: 0 }}>
                  Use ✦ Quick Format ($0)
                </button>
              )}
            </div>
          )}
        </div>

        <div className="form-stack" style={{ marginBottom: 14 }}>
          <div className="two-inputs">
            <label>
              <span>Material Title</span>
              <input value={title} onChange={(e) => { setDirty(true); setTitle(e.target.value); }} />
            </label>
            <label>
              <span>Author / Source</span>
              <input value={author} onChange={(e) => { setDirty(true); setAuthor(e.target.value); }} />
            </label>
          </div>
          <label>
            <span>Cover Blurb (1-line shelf summary)</span>
            <input value={description} onChange={(e) => { setDirty(true); setDescription(e.target.value); }} maxLength={150} />
          </label>
        </div>

        <div className="section-kicker" style={{ marginBottom: 8 }}>CONTENT BLOCKS ({blocks.length})</div>

        <div className="formatter-list">
          {blocks.map((blk, idx) => (
            <div key={idx} className="formatter-block">
              {blk.type === 'img' ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="row-meta">
                    🖼 Diagram ({blk.caption || blk.alt || 'image'}){blk.cachedSrc ? ' · ✓ Offline Cached' : ' · Remote URL'}
                  </span>
                  <button type="button" className="text-btn" onClick={() => deleteBlock(idx)}>Delete</button>
                </div>
              ) : blk.type === 'table' ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="row-meta">▤ Table ({blk.headers?.length || 0} cols × {blk.rows?.length || 0} rows)</span>
                  <button type="button" className="text-btn" onClick={() => deleteBlock(idx)}>Delete</button>
                </div>
              ) : blk.type === 'hr' ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="row-meta">─── Section Divider ───</span>
                  <button type="button" className="text-btn" onClick={() => deleteBlock(idx)}>Delete</button>
                </div>
              ) : (
                <>
                  <div className="formatter-block-bar">
                    <div style={{ display: 'flex', gap: 4 }}>
                      {BLOCK_TYPES.map((bt) => (
                        <button
                          key={bt.key}
                          type="button"
                          className={`mini-type-btn ${blk.type === bt.key ? 'active' : ''}`}
                          onClick={() => updateBlock(idx, { type: bt.key })}
                        >
                          {bt.label}
                        </button>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {idx > 0 && <button type="button" className="text-btn" onClick={() => mergeWithPrev(idx)}>⤴ Merge</button>}
                      <button type="button" className="text-btn" onClick={() => deleteBlock(idx)}>✕</button>
                    </div>
                  </div>
                  <textarea
                    rows={Math.min(5, Math.max(2, Math.ceil((blk.text || '').length / 78)))}
                    value={blk.text || ''}
                    onChange={(e) => updateBlock(idx, { text: e.target.value })}
                  />
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
