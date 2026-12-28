import React, { useState } from 'react';
import type { ContentBlock, KoshCatalog, KoshPrefs, KoshRuntimeSession, SanchayaItem } from '../types/sanchaya';
import { koshCleanFormatBlocks } from '../lib/koshRouter';
import { reclipArticleBlocks } from '../lib/importer';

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
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const updateBlock = (idx: number, patch: Partial<ContentBlock>) => {
    setBlocks((prev) => prev.map((b, i) => (i === idx ? { ...b, ...patch } : b)));
  };

  const deleteBlock = (idx: number) => {
    setBlocks((prev) => prev.filter((_, i) => i !== idx));
  };

  const mergeWithPrev = (idx: number) => {
    if (idx <= 0) return;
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
    setStatus('Re-fetching original source to restore headings, quotes & lists…');
    try {
      const res = await reclipArticleBlocks(item.sourceUrl, koshPrefs.jinaApiKey);
      setBlocks(res.blocks);
      if (res.description) setDescription(res.description);
      setStatus('Restored structured headings & paragraphs cleanly. Tap Save Formatted Material.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Re-clip failed.');
    }
    setBusy(false);
  };

  const handleKoshCleanFormat = async () => {
    setBusy(true);
    setStatus('Formatting via Yantra Kosh (stripping web clutter & repairing structure)…');
    try {
      const res = await koshCleanFormatBlocks(title, blocks, catalog, koshPrefs, koshSession);
      setBlocks(res.blocks);
      if (res.description) setDescription(res.description);
      setStatus('Clean editorial formatting applied. Review and tap Save Formatted Material.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Kosh formatter failed.');
    }
    setBusy(false);
  };

  return (
    <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Sanchaya Formatter &amp; Editor</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy}>✕</button>
        </div>

        <div className="form-stack" style={{ marginBottom: 14 }}>
          <div className="two-inputs">
            <label>
              <span>Material Title</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              <span>Author / Source</span>
              <input value={author} onChange={(e) => setAuthor(e.target.value)} />
            </label>
          </div>
          <label>
            <span>Cover Blurb (What this material is — shown on Editorial Cover)</span>
            <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={150} />
          </label>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
          <span className="section-kicker">CONTENT BLOCKS ({blocks.length})</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="pill" onClick={() => setBlocks((prev) => [...prev, { type: 'p', text: '' }])}>+ Add Paragraph</button>
            {item.sourceUrl && (
              <button type="button" className="pill" onClick={handleReclipStructure} disabled={busy}>
                ↻ Re-clip Structure
              </button>
            )}
            {koshSession.accessMode !== 'locked' && (
              <button type="button" className="pill active" onClick={handleKoshCleanFormat} disabled={busy}>
                {busy ? 'Formatting…' : '✦ Kosh Clean Format'}
              </button>
            )}
          </div>
        </div>

        <div className="formatter-list">
          {blocks.map((blk, idx) => (
            <div key={idx} className="formatter-block">
              {blk.type === 'img' ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="row-meta">🖼 Embedded Diagram / Image ({blk.caption || blk.alt || 'illustration'})</span>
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

        {status && <p className="modal-desc" style={{ marginTop: 10 }}>{status}</p>}

        <div className="modal-foot">
          <button type="button" className="pill" onClick={onClose} disabled={busy}>Cancel</button>
          <button
            type="button"
            className="primary-btn"
            disabled={busy}
            onClick={() => {
              onSaveEdits({
                title: title.trim() || item.title,
                author: author.trim() || item.author,
                description: description.trim() || item.description,
                blocks: blocks.filter((b) => b.type === 'img' || b.type === 'hr' || b.type === 'table' || (b.text && b.text.trim().length > 0)),
              });
              onClose();
            }}
          >
            Save Formatted Material
          </button>
        </div>
      </div>
    </div>
  );
};
