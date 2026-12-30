import React, { useEffect, useRef, useState } from 'react';
import type { ContentBlock, FormatPreset, KoshCatalog, KoshPrefs, KoshRuntimeSession, SanchayaItem } from '../types/sanchaya';
import { derivePresetFromBlocks, resolveFormatPresets } from '../lib/formatPresets';
import { koshCleanFormatBlocks } from '../lib/koshRouter';
import { cacheClippedImagesOffline, quickCleanBlocks, reclipArticleBlocks } from '../lib/importer';

interface FormatterModalProps {
  item: SanchayaItem;
  catalog: KoshCatalog;
  koshPrefs: KoshPrefs;
  koshSession: KoshRuntimeSession;
  formatPresets?: FormatPreset[];
  activePresetId?: string;
  onSelectPreset?: (presetId: string) => void;
  onSaveCustomPreset?: (preset: FormatPreset) => void;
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
  formatPresets,
  activePresetId,
  onSelectPreset,
  onSaveCustomPreset,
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
  const [preFormatSnapshot, setPreFormatSnapshot] = useState<ContentBlock[] | null>(null);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const cancelActiveRun = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setBusy(false);
    setStatus({ kind: 'info', text: 'Stopped formatting. You can try ✦ Quick Format ($0) or pick another model.' });
  };

  const handleCloseSafe = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    onClose();
  };
  const [status, setStatus] = useState<{ kind: 'info' | 'ok' | 'err'; text: string } | null>(null);
  const allPresets = resolveFormatPresets(formatPresets);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(activePresetId || allPresets[0]?.id || 'editorial-essay');
  const [savingPresetMode, setSavingPresetMode] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const activePreset = allPresets.find((p) => p.id === selectedPresetId) || allPresets[0];

  const uncachedImgCount = blocks.filter((b) => b.type === 'img' && b.src && !b.cachedSrc && /^https?:\/\//i.test(b.src)).length;

  const commitSave = () => {
    onSaveEdits({
      title: title.trim() || item.title,
      author: author.trim() || item.author,
      description: description.trim() || item.description,
      blocks: blocks.filter((b) => b.type === 'img' || b.type === 'hr' || b.type === 'table' || b.type === 'code' || b.type === 'video' || (b.text && b.text.trim().length > 0)),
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
    if (!preFormatSnapshot) setPreFormatSnapshot(blocks.map((b) => ({ ...b })));
    const cleaned = quickCleanBlocks(blocks, title, activePreset);
    setBlocks(cleaned);
    setDirty(true);
    setFormattedReady(true);
    setStatus({ kind: 'ok', text: `Applied "${activePreset.name}" (${cleaned.length} clean blocks; code, diagrams & videos shielded). Tap ✓ Save Format & Sync above.` });
  };

  const handleKoshCleanFormat = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const activeBinding = koshPrefs.bindings.formatting;
    const routeLabel = activeBinding ? `${activeBinding.providerId} / ${activeBinding.modelId}` : 'AI';
    setBusy(true);
    setFormattedReady(false);
    setStatus({ kind: 'info', text: `Formatting with "${activePreset.name}" via ${routeLabel}…` });
    try {
      const res = await koshCleanFormatBlocks(title, blocks, catalog, koshPrefs, koshSession, activePreset, {
        signal: controller.signal,
        onProgress: (msg) => {
          if (!controller.signal.aborted) {
            setStatus({ kind: 'info', text: `${msg} (preset: ${activePreset.name})` });
          }
        },
      });
      if (controller.signal.aborted) return;
      if (!preFormatSnapshot) setPreFormatSnapshot(blocks.map((b) => ({ ...b })));
      setBlocks(res.blocks);
      if (res.description) setDescription(res.description);
      setDirty(true);
      setFormattedReady(true);
      setStatus({ kind: 'ok', text: `Formatting ready (${res.blocks.length} clean blocks)! Tap the green ✓ Save Format & Sync button above.` });
    } catch (err) {
      if (controller.signal.aborted) {
        setStatus({ kind: 'info', text: 'Formatting stopped. You can run ✦ Quick Format ($0) or close.' });
      } else {
        const msg = err instanceof Error ? err.message : 'AI formatter failed.';
        setStatus({ kind: 'err', text: `AI format failed: ${msg}` });
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={handleCloseSafe}>
      <div className="modal-sheet wide-sheet formatter-sheet" onClick={(e) => e.stopPropagation()}>
        {/* Sticky Top Header + Morphing Action Bar (Zero Scrolling Needed to Save!) */}
        <div className="formatter-sticky-head">
          <div className="modal-head" style={{ marginBottom: 8 }}>
            <h2>Sanchaya Formatter &amp; Editor</h2>
            <button className="icon-btn" onClick={handleCloseSafe} title="Stop & Close">✕</button>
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
                    title="Re-run AI Format"
                  >
                    ↻ Re-run AI
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="pill active"
                  onClick={handleKoshCleanFormat}
                  disabled={busy}
                >
                  {busy ? 'Formatting…' : '✦ AI Format'}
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

            {preFormatSnapshot && (
              <button
                type="button"
                className="pill"
                disabled={busy}
                onClick={() => {
                  setBlocks(preFormatSnapshot.map((b) => ({ ...b })));
                  setPreFormatSnapshot(null);
                  setFormattedReady(false);
                  setStatus({ kind: 'info', text: 'Restored pre-format copy.' });
                }}
                title="Undo formatting and restore pre-format text"
              >
                ↺ Undo Format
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

          {/* Standardised Format Preset Strip */}
          <div className="preset-bar">
            <span className="preset-label">FORMAT PRESET:</span>
            <div className="preset-chips">
              {allPresets.map((pr) => (
                <button
                  key={pr.id}
                  type="button"
                  className={`preset-chip ${selectedPresetId === pr.id ? 'active' : ''}`}
                  title={pr.description}
                  disabled={busy}
                  onClick={() => {
                    setSelectedPresetId(pr.id);
                    onSelectPreset?.(pr.id);
                  }}
                >
                  {pr.name}
                </button>
              ))}
              {!savingPresetMode ? (
                <button
                  type="button"
                  className="preset-chip add-preset"
                  disabled={busy}
                  onClick={() => setSavingPresetMode(true)}
                  title="Capture this article's structure as a reusable preset for future articles"
                >
                  + Save as Preset
                </button>
              ) : (
                <span className="preset-save-inline">
                  <input
                    value={newPresetName}
                    onChange={(e) => setNewPresetName(e.target.value)}
                    placeholder="Preset name…"
                    className="preset-name-input"
                    autoFocus
                  />
                  <button
                    type="button"
                    className="preset-chip active"
                    onClick={() => {
                      const created = derivePresetFromBlocks(newPresetName || `${title.slice(0, 18)} Style`, blocks);
                      onSaveCustomPreset?.(created);
                      setSelectedPresetId(created.id);
                      setNewPresetName('');
                      setSavingPresetMode(false);
                      setStatus({ kind: 'ok', text: `Saved reusable format preset "${created.name}" & synced to Google Drive.` });
                    }}
                  >
                    Save
                  </button>
                  <button type="button" className="text-btn" onClick={() => setSavingPresetMode(false)}>✕</button>
                </span>
              )}
            </div>
          </div>

          {status && (
            <div className={`formatter-status-banner kind-${status.kind}`}>
              <span>{status.text}</span>
              {busy && (
                <button type="button" className="stale-sync-btn" onClick={cancelActiveRun} style={{ flexShrink: 0 }}>
                  ✕ Stop
                </button>
              )}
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
              ) : blk.type === 'code' ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span className="row-meta">
                    {'</>'} Code Block ({blk.language || 'verbatim'} · {(blk.text || '').split('\n').length} lines) · <strong>Protected from AI reformatting</strong>
                  </span>
                  <button type="button" className="text-btn" onClick={() => deleteBlock(idx)}>Delete</button>
                </div>
              ) : blk.type === 'video' ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span className="row-meta">
                    ▶ Embedded Video ({blk.caption || 'Video'}){blk.offlineBlobKey ? ' · ✓ Saved Offline' : ' · Stream on tap'}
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
