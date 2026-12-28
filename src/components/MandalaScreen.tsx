import React, { useState } from 'react';
import type { GateStatus, MandalaNode, ManthanCard, SanchayaItem } from '../types/sanchaya';

interface MandalaScreenProps {
  nodes: MandalaNode[];
  cards: ManthanCard[];
  items: SanchayaItem[];
  koshUnlocked: boolean;
  searchQuery: string;
  onUpdateCardStatus: (id: string, status: GateStatus) => void;
  onGenerateManthanCards: (sourceItems: SanchayaItem[]) => Promise<void>;
  onOpenKosh: () => void;
  onOpenSourceItem: (itemId: string) => void;
  onPublishCreation: (title: string, body: string) => void;
}

export const MandalaScreen: React.FC<MandalaScreenProps> = ({
  nodes,
  cards,
  items,
  koshUnlocked,
  searchQuery,
  onUpdateCardStatus,
  onGenerateManthanCards,
  onOpenKosh,
  onOpenSourceItem,
  onPublishCreation,
}) => {
  const [tab, setTab] = useState<'mandala' | 'manthan' | 'create'>('manthan');
  const [draftTitle, setDraftTitle] = useState('New Manthan Creation');
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>(() => {
    const linked = Array.from(new Set(nodes.map((n) => n.sourceItemId).filter((x): x is string => Boolean(x))));
    return linked.length > 0 ? linked : items.slice(0, 3).map((i) => i.id);
  });
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const q = searchQuery.trim().toLowerCase();
  const visibleNodes = q ? nodes.filter((n) => n.label.toLowerCase().includes(q)) : nodes;
  const visibleCards = q
    ? cards.filter((c) => c.title.toLowerCase().includes(q) || c.summary.toLowerCase().includes(q))
    : cards;
  const acceptedCards = cards.filter((c) => c.status === 'accepted');

  const handleRunSynthesis = async () => {
    if (!koshUnlocked) {
      onOpenKosh();
      return;
    }
    const chosen = items.filter((i) => selectedItemIds.includes(i.id));
    setBusy(true);
    setStatus('Synthesizing cross-material Manthan cards via Yantra Kosh…');
    try {
      await onGenerateManthanCards(chosen.length > 0 ? chosen : items.slice(0, 5));
      setStatus('Fresh Manthan insight cards generated. Review with Accept / Hold / Reject.');
      setTab('manthan');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Manthan synthesis failed.');
    }
    setBusy(false);
  };

  return (
    <main className="screen-content">
      <div className="shelf-pills">
        <button className={`pill ${tab === 'manthan' ? 'active' : ''}`} onClick={() => setTab('manthan')}>
          ✦ Manthan Cards ({cards.length})
        </button>
        <button className={`pill ${tab === 'mandala' ? 'active' : ''}`} onClick={() => setTab('mandala')}>
          ◎ Mandala Map ({nodes.length})
        </button>
        <button className={`pill ${tab === 'create' ? 'active' : ''}`} onClick={() => setTab('create')}>
          📄 Creation Toolset
        </button>
      </div>

      {tab === 'manthan' && (
        <div className="form-stack">
          <div className="kosh-box form-stack">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="section-kicker">LIVE MANTHAN AI SYNTHESIS ({selectedItemIds.length} SOURCE{selectedItemIds.length === 1 ? '' : 'S'})</span>
              <button type="button" className="primary-btn" onClick={handleRunSynthesis} disabled={busy}>
                {busy ? 'Synthesizing…' : koshUnlocked ? '✦ Synthesize Insights (Kosh)' : '🔑 Unlock Kosh to Synthesize'}
              </button>
            </div>
            {items.length > 0 && (
              <div className="tag-cloud" style={{ margin: '2px 0 0' }}>
                {items.slice(0, 12).map((it) => {
                  const on = selectedItemIds.includes(it.id);
                  return (
                    <button
                      key={it.id}
                      type="button"
                      className={`pill ${on ? 'active' : ''}`}
                      onClick={() =>
                        setSelectedItemIds((prev) =>
                          prev.includes(it.id) ? prev.filter((x) => x !== it.id) : [...prev, it.id]
                        )
                      }
                    >
                      {on ? '✓ ' : '+ '}{it.title.slice(0, 28)}{it.title.length > 28 ? '…' : ''}
                    </button>
                  );
                })}
              </div>
            )}
            {status && <p className="modal-desc" style={{ margin: 0 }}>{status}</p>}
          </div>

          {visibleCards.length === 0 ? (
            <div className="empty-vault-card">
              <div className="section-kicker">MANTHAN SYNTHESIS</div>
              <h2 className="empty-vault-title">Select source materials above and tap Synthesize Insights</h2>
              <p className="modal-desc">
                Yantra Kosh connects your highlights, typed notes, Shruti spoken reflections, and summaries into Accept / Hold / Reject synthesis cards.
              </p>
            </div>
          ) : (
            <div className="list-stack">
              {visibleCards.map((c) => (
                <article key={c.id} className={`manthan-card status-${c.status}`}>
                  <div className="row-meta">{c.sourceTags.join(' · ')} · {c.status.toUpperCase()}</div>
                  <h3 className="row-title">{c.title}</h3>
                  <p className="modal-desc">{c.summary}</p>
                  <div className="gate-row">
                    <button className={`pill ${c.status === 'accepted' ? 'active' : ''}`} onClick={() => onUpdateCardStatus(c.id, 'accepted')}>✓ Accept</button>
                    <button className={`pill ${c.status === 'held' ? 'active' : ''}`} onClick={() => onUpdateCardStatus(c.id, 'held')}>Hold</button>
                    <button className={`pill ${c.status === 'rejected' ? 'active' : ''}`} onClick={() => onUpdateCardStatus(c.id, 'rejected')}>Reject</button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'mandala' && (
        visibleNodes.length === 0 ? (
          <div className="empty-vault-card">
            <div className="section-kicker">MANDALA SPATIAL CANVAS</div>
            <h2 className="empty-vault-title">No materials loaded into Mandala yet</h2>
            <p className="modal-desc">Use <strong>↗ Export → ◎ Mandala → Open Mandala Canvas</strong> to load selected materials and highlights here.</p>
          </div>
        ) : (
          <div className="mandala-board">
            <svg className="mandala-lines" viewBox="0 0 100 100" preserveAspectRatio="none">
              {visibleNodes.length > 1 &&
                visibleNodes.slice(1).map((n) => (
                  <line key={n.id} x1={visibleNodes[0].x + 12} y1={visibleNodes[0].y + 8} x2={n.x + 12} y2={n.y + 8} stroke="#D89B32" strokeOpacity="0.55" strokeWidth="0.4" />
                ))}
            </svg>
            {visibleNodes.map((n) => (
              <div key={n.id} className={`mandala-node kind-${n.kind}`} style={{ left: `${n.x}%`, top: `${n.y}%` }}>
                <span>{n.label}</span>
                {n.sourceItemId && <button className="mini-link" onClick={() => onOpenSourceItem(n.sourceItemId!)}>↗</button>}
              </div>
            ))}
          </div>
        )
      )}

      {tab === 'create' && (
        <div className="manthan-card">
          <div className="section-kicker">PUBLISH ACCEPTED INSIGHTS AS A NEW CREATION</div>
          <label className="form-stack">
            <span>New Creation Title</span>
            <input value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)} />
          </label>
          <p className="modal-desc">Includes {acceptedCards.length} accepted Manthan card(s) and {nodes.length} Mandala node(s).</p>
          <button
            className="primary-btn"
            onClick={() => {
              const parts: string[] = [];
              acceptedCards.forEach((c) => parts.push(`## ${c.title}\n\n${c.summary}`));
              nodes.forEach((n) => parts.push(`• ${n.label}`));
              onPublishCreation(draftTitle.trim() || 'New Sanchaya Creation', parts.join('\n\n') || 'Synthesized inside Sanchaya.');
            }}
          >
            ✦ Save New Creation to Library
          </button>
        </div>
      )}
    </main>
  );
};
