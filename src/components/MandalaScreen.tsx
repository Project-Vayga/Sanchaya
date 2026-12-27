import React, { useState } from 'react';
import type { GateStatus, MandalaNode, ManthanCard } from '../types/sanchaya';

interface MandalaScreenProps {
  nodes: MandalaNode[];
  cards: ManthanCard[];
  searchQuery: string;
  onUpdateCardStatus: (id: string, status: GateStatus) => void;
  onOpenSourceItem: (itemId: string) => void;
  onPublishCreation: (title: string, body: string) => void;
}

export const MandalaScreen: React.FC<MandalaScreenProps> = ({
  nodes,
  cards,
  searchQuery,
  onUpdateCardStatus,
  onOpenSourceItem,
  onPublishCreation,
}) => {
  const [tab, setTab] = useState<'mandala' | 'manthan' | 'create'>('mandala');
  const [draftTitle, setDraftTitle] = useState('New Manthan Creation');

  const q = searchQuery.trim().toLowerCase();
  const visibleNodes = q ? nodes.filter((n) => n.label.toLowerCase().includes(q)) : nodes;
  const visibleCards = q
    ? cards.filter((c) => c.title.toLowerCase().includes(q) || c.summary.toLowerCase().includes(q))
    : cards;

  const acceptedCards = cards.filter((c) => c.status === 'accepted');

  return (
    <main className="screen-content">
      <div className="shelf-pills">
        <button className={`pill ${tab === 'mandala' ? 'active' : ''}`} onClick={() => setTab('mandala')}>
          ◎ Mandala Map ({nodes.length})
        </button>
        <button className={`pill ${tab === 'manthan' ? 'active' : ''}`} onClick={() => setTab('manthan')}>
          ✦ Manthan Cards ({cards.length})
        </button>
        <button className={`pill ${tab === 'create' ? 'active' : ''}`} onClick={() => setTab('create')}>
          📄 Creation Toolset
        </button>
      </div>

      {tab === 'mandala' && (
        visibleNodes.length === 0 ? (
          <div className="empty-vault-card">
            <div className="section-kicker">MANDALA SPATIAL CANVAS</div>
            <h2 className="empty-vault-title">No grafted insights yet</h2>
            <p className="modal-desc">
              Select any passage while reading in Sanchaya and tap <strong>✦ Graft</strong> to place it onto your Mandala map.
            </p>
          </div>
        ) : (
          <div className="mandala-board">
            <svg className="mandala-lines" viewBox="0 0 100 100" preserveAspectRatio="none">
              {visibleNodes.length > 1 &&
                visibleNodes.slice(1).map((n) => (
                  <line
                    key={n.id}
                    x1={visibleNodes[0].x + 12}
                    y1={visibleNodes[0].y + 8}
                    x2={n.x + 12}
                    y2={n.y + 8}
                    stroke="#D89B32"
                    strokeOpacity="0.55"
                    strokeWidth="0.4"
                  />
                ))}
            </svg>
            {visibleNodes.map((n) => (
              <div key={n.id} className={`mandala-node kind-${n.kind}`} style={{ left: `${n.x}%`, top: `${n.y}%` }}>
                <span>{n.label}</span>
                {n.sourceItemId && (
                  <button className="mini-link" onClick={() => onOpenSourceItem(n.sourceItemId!)}>
                    ↗
                  </button>
                )}
              </div>
            ))}
          </div>
        )
      )}

      {tab === 'manthan' && (
        visibleCards.length === 0 ? (
          <div className="empty-vault-card">
            <div className="section-kicker">MANTHAN SYNTHESIS</div>
            <h2 className="empty-vault-title">No synthesis cards yet</h2>
            <p className="modal-desc">
              As you highlight and graft notes from your imported materials, staged Accept / Hold / Reject synthesis cards will appear here.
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
                  <button className="pill active" onClick={() => onUpdateCardStatus(c.id, 'accepted')}>Accept</button>
                  <button className="pill" onClick={() => onUpdateCardStatus(c.id, 'held')}>Hold</button>
                  <button className="pill" onClick={() => onUpdateCardStatus(c.id, 'rejected')}>Reject</button>
                </div>
              </article>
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
          <p className="modal-desc">
            Includes {acceptedCards.length} accepted Manthan card(s) and {nodes.length} Mandala node(s). Saving places the new Creation directly onto your Sanchaya shelf.
          </p>
          <button
            className="primary-btn"
            onClick={() => {
              const parts: string[] = [];
              acceptedCards.forEach((c) => parts.push(`${c.title}: ${c.summary}`));
              nodes.forEach((n) => parts.push(`• ${n.label}`));
              const body = parts.join('\n\n') || 'Synthesized inside Sanchaya Creation Studio.';
              onPublishCreation(draftTitle.trim() || 'New Sanchaya Creation', body);
            }}
          >
            ✦ Save New Creation to Shelf
          </button>
        </div>
      )}
    </main>
  );
};
