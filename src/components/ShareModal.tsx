import React, { useEffect, useState } from 'react';
import type { SanchayaItem } from '../types/sanchaya';
import { buildMaterialSharePdf } from '../lib/exporter';
import { shareFileOutward, shareTextOutward } from '../lib/nativeBridge';

interface ShareModalProps {
  item: SanchayaItem;
  onClose: () => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({ item, onClose }) => {
  const annotationCount =
    item.highlights.length +
    (item.notes?.length || 0) +
    (item.sketchNotes?.length || 0) +
    (item.shrutiNotes?.length || 0) +
    item.sketches.length;

  const [includeAnnotations, setIncludeAnnotations] = useState(annotationCount > 0);
  const [prepared, setPrepared] = useState<{ blob: Blob; fileName: string; mimeType: string } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    setPreparing(true);
    setPrepared(null);
    setStatus(null);
    buildMaterialSharePdf(item, includeAnnotations)
      .then((res) => {
        if (!active) return;
        setPrepared(res);
      })
      .catch((err) => {
        if (!active) return;
        setStatus({ ok: false, text: err instanceof Error ? err.message : 'Could not prepare file for sharing.' });
      })
      .finally(() => {
        if (active) setPreparing(false);
      });
    return () => {
      active = false;
    };
  }, [item, includeAnnotations]);

  const handleShareFile = async () => {
    setSharing(true);
    setStatus(null);
    try {
      const pkg = prepared || (await buildMaterialSharePdf(item, includeAnnotations));
      const mode = await shareFileOutward(pkg.blob, pkg.fileName, pkg.mimeType, item.title);
      if (mode === 'download') {
        setStatus({ ok: true, text: `Saved ${pkg.fileName} (OS file share sheet unavailable in this browser).` });
      } else {
        setStatus({ ok: true, text: 'Opened OS share sheet.' });
      }
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : 'Share failed.' });
    }
    setSharing(false);
  };

  const handleShareLink = async () => {
    if (!item.sourceUrl) return;
    setSharing(true);
    try {
      const mode = await shareTextOutward(item.title, item.description || item.title, item.sourceUrl);
      setStatus({
        ok: true,
        text: mode === 'clipboard' ? 'Copied link to clipboard.' : 'Opened OS share sheet for link.',
      });
    } catch {
      setStatus({ ok: false, text: 'Could not share link.' });
    }
    setSharing(false);
  };

  const sizeKb = prepared ? Math.max(1, Math.round(prepared.blob.size / 1024)) : 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Share Material</h2>
            <div className="row-meta">{item.title}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className="kosh-box form-stack">
          <div className="section-kicker">ANNOTATIONS</div>
          <div className="stepper-row dark-on-light">
            <button
              type="button"
              className={!includeAnnotations ? 'active' : ''}
              onClick={() => setIncludeAnnotations(false)}
            >
              Without Annotations
            </button>
            <button
              type="button"
              className={includeAnnotations ? 'active' : ''}
              onClick={() => setIncludeAnnotations(true)}
            >
              With Annotations{annotationCount > 0 ? ` (${annotationCount})` : ''}
            </button>
          </div>
          <p className="row-meta" style={{ margin: 0 }}>
            {includeAnnotations
              ? 'Includes your highlights, margin notes, sketches, summaries, and voice transcripts.'
              : item.materialType === 'PDF'
              ? 'Shares the clean original PDF without any of your highlights or notes.'
              : 'Shares a clean PDF copy of the article without your highlights or notes.'}
          </p>
        </div>

        <div className="kosh-box" style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div>
              <div className="section-kicker" style={{ marginBottom: 2 }}>READY TO SHARE</div>
              <div className="row-meta">
                {preparing
                  ? 'Preparing PDF…'
                  : prepared
                  ? `${prepared.fileName} · ${sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${sizeKb} KB`}`
                  : 'Waiting…'}
              </div>
            </div>
            <div className="inline-wrap">
              <button
                type="button"
                className="primary-btn"
                disabled={preparing || sharing || !prepared}
                onClick={handleShareFile}
              >
                {sharing ? 'Opening…' : '↗ Share via OS'}
              </button>
              {item.sourceUrl && !includeAnnotations && (
                <button
                  type="button"
                  className="pill"
                  disabled={sharing}
                  onClick={handleShareLink}
                >
                  🔗 Share Link
                </button>
              )}
            </div>
          </div>
        </div>

        {status && (
          <div className={`formatter-status-banner ${status.ok ? 'kind-ok' : 'kind-err'}`} style={{ marginTop: 10 }}>
            <span>{status.ok ? '✓ ' : '✕ '}{status.text}</span>
          </div>
        )}

        <div className="modal-foot">
          <span className="row-meta">Uses native iOS / iPadOS / Android share sheet</span>
          <button type="button" className="pill" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};
