import React, { useMemo, useState } from 'react';
import type { HighlightColor, HighlightItem, SanchayaItem } from '../types/sanchaya';

interface HighlightsModalProps {
  item: SanchayaItem;
  onClose: () => void;
  onJumpToHighlight: (h: HighlightItem) => void;
  onUpdateHighlight: (
    highlightId: string,
    patch: { color?: HighlightColor; note?: string }
  ) => void;
  onDeleteHighlight: (highlightId: string) => void;
  onSavePlainNote: (title: string, body: string) => void;
}

const COLOR_FILTERS: Array<{ key: 'all' | HighlightColor; label: string; dot?: string }> = [
  { key: 'all', label: 'All' },
  { key: 'amber', label: 'Amber', dot: '#E8B84B' },
  { key: 'sage', label: 'Sage', dot: '#7DA070' },
  { key: 'indigo', label: 'Indigo', dot: '#637EB8' },
  { key: 'terracotta', label: 'Terracotta', dot: '#D8522B' },
];

export const HighlightsModal: React.FC<HighlightsModalProps> = ({
  item,
  onClose,
  onJumpToHighlight,
  onUpdateHighlight,
  onDeleteHighlight,
  onSavePlainNote,
}) => {
  const [colorFilter, setColorFilter] = useState<'all' | HighlightColor>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>(() => item.highlights.map((h) => h.id));
  const [noteTitle, setNoteTitle] = useState('Highlights Note');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const orderedHighlights = useMemo(() => {
    const list = [...item.highlights].sort((a, b) => {
      const pDiff = (a.pageNumber || 0) - (b.pageNumber || 0);
      if (pDiff !== 0) return pDiff;
      const idxDiff = (a.paragraphIndex || 0) - (b.paragraphIndex || 0);
      if (idxDiff !== 0) return idxDiff;
      return a.createdAt.localeCompare(b.createdAt);
    });
    if (colorFilter === 'all') return list;
    return list.filter((h) => h.color === colorFilter);
  }, [item.highlights, colorFilter]);

  const activeSet = useMemo(() => {
    const existing = new Set(item.highlights.map((h) => h.id));
    return new Set(selectedIds.filter((id) => existing.has(id)));
  }, [selectedIds, item.highlights]);

  const selectedHighlights = useMemo(
    () => orderedHighlights.filter((h) => activeSet.has(h.id)),
    [orderedHighlights, activeSet]
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const buildPlainNoteText = (): string => {
    const lines: string[] = [];
    for (const h of selectedHighlights) {
      lines.push(h.quote.trim());
      if (h.note && h.note.trim()) {
        lines.push(`Note: ${h.note.trim()}`);
      }
      lines.push('');
    }
    return lines.join('\n').trim();
  };

  const handleSaveAsNewNote = () => {
    if (selectedHighlights.length === 0) return;
    const body = buildPlainNoteText();
    const cleanTitle = noteTitle.trim() || 'Highlights Note';
    onSavePlainNote(cleanTitle, body);
    setStatusMsg(`Saved "${cleanTitle}" (${selectedHighlights.length} highlight${selectedHighlights.length === 1 ? '' : 's'}) to your library.`);
  };

  const handleCopyAll = async () => {
    if (selectedHighlights.length === 0) return;
    const body = buildPlainNoteText();
    try {
      await navigator.clipboard?.writeText(body);
      setStatusMsg(`Copied ${selectedHighlights.length} highlight${selectedHighlights.length === 1 ? '' : 's'} to clipboard.`);
    } catch {
      setStatusMsg('Could not access clipboard.');
    }
  };

  const handleDownloadTxt = () => {
    if (selectedHighlights.length === 0) return;
    const cleanTitle = noteTitle.trim() || 'Highlights Note';
    const body = `${cleanTitle}\n${'='.repeat(Math.min(48, cleanTitle.length))}\n\n${buildPlainNoteText()}\n`;
    const slug =
      cleanTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48) || 'highlights-note';
    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1200);
    setStatusMsg(`Downloaded ${slug}.txt`);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet wide-sheet highlights-review-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Highlights ({item.highlights.length})</h2>
            <div className="row-meta">{item.title}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
        </div>

        {item.highlights.length === 0 ? (
          <div className="kosh-box" style={{ textAlign: 'center', padding: 24 }}>
            <p className="modal-desc" style={{ margin: 0 }}>
              No highlights saved in this material yet. Select any passage while reading and tap <strong>🖍 Highlight</strong>.
            </p>
          </div>
        ) : (
          <>
            <div className="hl-review-toolbar">
              <div className="pill-row">
                {COLOR_FILTERS.map((cf) => (
                  <button
                    key={cf.key}
                    type="button"
                    className={`pill ${colorFilter === cf.key ? 'active' : ''}`}
                    onClick={() => setColorFilter(cf.key)}
                  >
                    {cf.dot && <span className="mini-hl-dot" style={{ background: cf.dot, marginRight: 5 }} />}
                    {cf.label}
                  </button>
                ))}
              </div>
              <div className="hl-select-actions">
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => setSelectedIds(orderedHighlights.map((h) => h.id))}
                >
                  Select All
                </button>
                <button type="button" className="text-btn" onClick={() => setSelectedIds([])}>
                  Clear
                </button>
              </div>
            </div>

            <div className="hl-review-list">
              {orderedHighlights.map((h, idx) => {
                const checked = activeSet.has(h.id);
                return (
                  <article key={h.id} className={`hl-review-card hl-border-${h.color}`}>
                    <div className="hl-review-card-head">
                      <label className="hl-check-label">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelect(h.id)}
                        />
                        <span className={`mini-hl-dot dot-${h.color}`} />
                        <span className="mono-chip">
                          #{idx + 1}{h.pageNumber ? ` · Page ${h.pageNumber}` : ''}
                        </span>
                      </label>
                      <div className="hl-card-btns">
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => {
                            onJumpToHighlight(h);
                            onClose();
                          }}
                        >
                          Jump ↗
                        </button>
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => {
                            const next = window.prompt('Edit margin note:', h.note || '');
                            if (next !== null) {
                              onUpdateHighlight(h.id, { note: next.trim() || undefined });
                            }
                          }}
                        >
                          {h.note ? 'Edit Note' : '+ Note'}
                        </button>
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => {
                            navigator.clipboard?.writeText(h.quote).then(
                              () => setStatusMsg('Copied highlight.'),
                              () => setStatusMsg('Clipboard blocked.')
                            );
                          }}
                        >
                          Copy
                        </button>
                        <button
                          type="button"
                          className="text-btn"
                          style={{ color: '#c53030' }}
                          onClick={() => onDeleteHighlight(h.id)}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    <p className="hl-review-quote">{h.quote}</p>
                    {h.note && <div className="hl-review-note">🗒 {h.note}</div>}
                  </article>
                );
              })}
            </div>

            <div className="kosh-box form-stack" style={{ marginTop: 12 }}>
              <div className="section-kicker">
                PULL SELECTED HIGHLIGHTS INTO A PLAIN NOTE ({selectedHighlights.length} SELECTED)
              </div>
              <label>
                <span>Note Title (editable)</span>
                <input
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="Highlights Note"
                />
              </label>
              <div className="inline-wrap">
                <button
                  type="button"
                  className="primary-btn"
                  disabled={selectedHighlights.length === 0}
                  onClick={handleSaveAsNewNote}
                >
                  + Save as Plain Note
                </button>
                <button
                  type="button"
                  className="pill"
                  disabled={selectedHighlights.length === 0}
                  onClick={handleCopyAll}
                >
                  📋 Copy All
                </button>
                <button
                  type="button"
                  className="pill"
                  disabled={selectedHighlights.length === 0}
                  onClick={handleDownloadTxt}
                >
                  ↓ Download .txt
                </button>
              </div>
            </div>
          </>
        )}

        {statusMsg && (
          <div className="formatter-status-banner kind-ok" style={{ marginTop: 10 }}>
            <span>✓ {statusMsg}</span>
          </div>
        )}

        <div className="modal-foot">
          <span className="row-meta">
            Reviewing {orderedHighlights.length} of {item.highlights.length} highlight{item.highlights.length === 1 ? '' : 's'}
          </span>
          <button type="button" className="pill" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};
