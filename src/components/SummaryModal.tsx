import React, { useState } from 'react';
import type { MaterialSummary, SanchayaItem } from '../types/sanchaya';

interface SummaryModalProps {
  item: SanchayaItem;
  koshUnlocked: boolean;
  onClose: () => void;
  onGenerateSummary: () => Promise<void>;
  onSaveSummary: (blurb: string, summary: MaterialSummary) => void;
  onOpenKosh: () => void;
}

export const SummaryModal: React.FC<SummaryModalProps> = ({
  item,
  koshUnlocked,
  onClose,
  onGenerateSummary,
  onSaveSummary,
  onOpenKosh,
}) => {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [blurbDraft, setBlurbDraft] = useState(item.description);
  const [overviewDraft, setOverviewDraft] = useState(item.summary?.overview || '');
  const [takeawaysDraft, setTakeawaysDraft] = useState((item.summary?.takeaways || []).join('\n'));
  const [error, setError] = useState<string | null>(null);

  const handleGenerate = async () => {
    if (!koshUnlocked) {
      onOpenKosh();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onGenerateSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Summary generation failed.');
    }
    setBusy(false);
  };

  const enterEdit = () => {
    setBlurbDraft(item.description);
    setOverviewDraft(item.summary?.overview || item.description);
    setTakeawaysDraft((item.summary?.takeaways || []).join('\n'));
    setEditing(true);
  };

  const handleSaveEdit = () => {
    const cleanTakeaways = takeawaysDraft
      .split('\n')
      .map((l) => l.replace(/^[•\-*]\s*/, '').trim())
      .filter(Boolean);
    onSaveSummary(blurbDraft.trim() || item.description, {
      overview: overviewDraft.trim() || item.description,
      takeaways: cleanTakeaways,
      generatedAt: new Date().toISOString(),
      sourceNote: item.summary?.sourceNote,
    });
    setEditing(false);
  };

  return (
    <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ minWidth: 0 }}>
            <h2>Material Summary &amp; Blurb</h2>
            <div className="row-meta">
              <span className="type-pill">{item.materialType}</span> {item.title}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={busy}>✕</button>
        </div>

        {!editing ? (
          <div className="form-stack">
            <div className="kosh-box">
              <div className="section-kicker">COVER BLURB (1-LINE SHELF DESCRIPTION)</div>
              <p className="summary-blurb-line">{item.description}</p>
            </div>

            {item.summary ? (
              <div className="kosh-box form-stack">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="section-kicker">READING BRIEF</span>
                  <span className="row-meta">Saved offline</span>
                </div>
                <p className="summary-overview-text">{item.summary.overview}</p>
                {item.summary.takeaways.length > 0 && (
                  <ul className="summary-takeaways-list">
                    {item.summary.takeaways.map((tk, idx) => (
                      <li key={idx}>{tk}</li>
                    ))}
                  </ul>
                )}
                {item.summary.sourceNote && (
                  <div className="row-meta" style={{ fontStyle: 'italic' }}>{item.summary.sourceNote}</div>
                )}
              </div>
            ) : (
              <div className="kosh-box" style={{ textAlign: 'center', padding: '20px 16px' }}>
                <div className="section-kicker">NO READING BRIEF YET</div>
                <p className="modal-desc" style={{ margin: '8px 0 14px' }}>
                  Generate a concise 2–3 sentence overview and key takeaways via Yantra Kosh (saved permanently offline in your vault), or write your own brief manually.
                </p>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="primary-btn" onClick={handleGenerate} disabled={busy}>
                    {busy ? 'Generating Brief…' : koshUnlocked ? '✦ Generate Summary via Kosh' : '🔑 Unlock Kosh to Summarize'}
                  </button>
                  <button type="button" className="pill" onClick={enterEdit} disabled={busy}>
                    ✎ Write Manually
                  </button>
                </div>
              </div>
            )}

            {error && <p className="modal-desc" style={{ color: '#b91c1c', margin: 0 }}>✕ {error}</p>}

            {item.summary && (
              <div className="modal-foot">
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="pill" onClick={handleGenerate} disabled={busy}>
                    {busy ? 'Refreshing…' : '↻ Regenerate via Kosh'}
                  </button>
                  <button type="button" className="pill" onClick={enterEdit} disabled={busy}>
                    ✎ Edit Brief
                  </button>
                </div>
                <button type="button" className="primary-btn" onClick={onClose}>Done</button>
              </div>
            )}
          </div>
        ) : (
          <div className="form-stack">
            <label>
              <span>1-Line Cover Blurb</span>
              <input value={blurbDraft} onChange={(e) => setBlurbDraft(e.target.value)} maxLength={150} />
            </label>
            <label>
              <span>Short Overview (2–3 sentences)</span>
              <textarea rows={3} value={overviewDraft} onChange={(e) => setOverviewDraft(e.target.value)} />
            </label>
            <label>
              <span>Key Takeaways (one bullet per line)</span>
              <textarea rows={5} value={takeawaysDraft} onChange={(e) => setTakeawaysDraft(e.target.value)} placeholder="Takeaway 1&#10;Takeaway 2&#10;Takeaway 3" />
            </label>
            <div className="modal-foot">
              <button type="button" className="pill" onClick={() => setEditing(false)}>Cancel</button>
              <button type="button" className="primary-btn" onClick={handleSaveEdit}>Save Summary</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
