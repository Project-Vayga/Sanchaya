import React, { useEffect, useRef, useState } from 'react';
import type { KoshCatalog, KoshPrefs, KoshRuntimeSession, SanchayaItem } from '../types/sanchaya';
import {
  compileMaterialsArtifact,
  type CompiledExportArtifact,
  type ExportFormat,
} from '../lib/exporter';
import { compressImageDataUrl } from '../lib/coverGenerator';
import { koshGenerateRasterCoverArt } from '../lib/koshRouter';
import {
  downloadBlobFile,
  isIosOrIpadOs,
  isNativeAndroid,
  shareFileOutward,
} from '../lib/nativeBridge';

interface ExportModalProps {
  items: SanchayaItem[];
  initialSelectedIds?: string[];
  catalog: KoshCatalog;
  koshPrefs: KoshPrefs;
  koshSession: KoshRuntimeSession;
  onClose: () => void;
  onSendToBuiltInMandala: (selectedItems: SanchayaItem[]) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  items,
  initialSelectedIds,
  catalog,
  koshPrefs,
  koshSession,
  onClose,
  onSendToBuiltInMandala,
}) => {
  const [selectedIds, setSelectedIds] = useState<string[]>(
    initialSelectedIds && initialSelectedIds.length > 0 ? initialSelectedIds : items.slice(0, 1).map((i) => i.id)
  );
  const [coverTitle, setCoverTitle] = useState(
    items.find((i) => i.id === initialSelectedIds?.[0])?.title || 'Sanchaya Study Compendium'
  );
  const [coverSubtitle, setCoverSubtitle] = useState('Curated Research & Marginalia');
  const [coverAuthor, setCoverAuthor] = useState('');
  const [coverDate, setCoverDate] = useState(
    new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
  );
  const [coverImage, setCoverImage] = useState<string | undefined>(
    items.find((i) => i.id === initialSelectedIds?.[0])?.coverDataUrl
  );
  const [includeHighlights, setIncludeHighlights] = useState(true);
  const [includeSummaries, setIncludeSummaries] = useState(true);
  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [busy, setBusy] = useState(false);
  const [readyArtifact, setReadyArtifact] = useState<CompiledExportArtifact | null>(null);
  const [status, setStatus] = useState<{ kind: 'info' | 'ok' | 'err'; text: string } | null>(null);

  const coverFileRef = useRef<HTMLInputElement | null>(null);

  // Invalidate any previously compiled file if export options change
  useEffect(() => {
    setReadyArtifact(null);
  }, [
    selectedIds,
    format,
    coverTitle,
    coverSubtitle,
    coverAuthor,
    coverDate,
    coverImage,
    includeHighlights,
    includeSummaries,
  ]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const moveSelected = (idx: number, dir: -1 | 1) => {
    setSelectedIds((prev) => {
      const next = [...prev];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const orderedItems = selectedIds
    .map((id) => items.find((i) => i.id === id))
    .filter((x): x is SanchayaItem => Boolean(x));

  const handleUploadCover = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      setCoverImage(await compressImageDataUrl(String(reader.result || ''), 640));
    };
    reader.readAsDataURL(file);
  };

  const handleGenerateCover = async () => {
    setBusy(true);
    setStatus({ kind: 'info', text: 'Generating custom AI cover…' });
    try {
      const img = await koshGenerateRasterCoverArt(coverTitle, coverSubtitle, 'Compendium', catalog, koshPrefs, koshSession);
      setCoverImage(img);
      setStatus({ kind: 'ok', text: 'Custom AI cover ready.' });
    } catch (err) {
      setStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Cover generation failed.' });
    }
    setBusy(false);
  };

  const handleExport = async () => {
    if (orderedItems.length === 0) return;
    setBusy(true);
    setReadyArtifact(null);
    setStatus({
      kind: 'info',
      text:
        format === 'mandala'
          ? `Packaging ${orderedItems.length} material(s) + highlights, notes & sketches for Mandala…`
          : `Compiling ${orderedItems.length} material(s) to .${format.toUpperCase()}…`,
    });
    try {
      const artifact = await compileMaterialsArtifact({
        format,
        coverTitle: coverTitle.trim() || 'Sanchaya Compendium',
        coverSubtitle,
        coverAuthor,
        coverDate,
        coverImageDataUrl: coverImage,
        includeHighlights,
        includeSummaries,
        items: orderedItems,
      });
      setReadyArtifact(artifact);

      if (isNativeAndroid()) {
        // Android WebView ignores <a download> on blob: URLs — hand off straight to native Save/Share sheet!
        await shareFileOutward(
          artifact.blob,
          artifact.fileName,
          artifact.mimeType,
          coverTitle.trim() || 'Sanchaya Export'
        );
        setStatus({
          kind: 'ok',
          text: `Opened Android Save / Share sheet for ${artifact.fileName}.`,
        });
      } else if (isIosOrIpadOs()) {
        // iOS/iPadOS requires navigator.share() inside a fresh tap gesture (after async build finishes)
        setStatus({
          kind: 'ok',
          text: `${artifact.fileName} is ready — tap "↗ Save / Share File" below to save to Files or share.`,
        });
      } else {
        downloadBlobFile(artifact.blob, artifact.fileName);
        setStatus({
          kind: 'ok',
          text: `Downloaded ${artifact.fileName}.`,
        });
      }
    } catch (err) {
      setStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Export failed.' });
    }
    setBusy(false);
  };

  const handleShareReadyArtifact = async () => {
    if (!readyArtifact) return;
    try {
      const mode = await shareFileOutward(
        readyArtifact.blob,
        readyArtifact.fileName,
        readyArtifact.mimeType,
        coverTitle.trim() || 'Sanchaya Export'
      );
      setStatus({
        kind: 'ok',
        text:
          mode === 'download'
            ? `Downloaded ${readyArtifact.fileName}.`
            : `Opened OS Save / Share sheet for ${readyArtifact.fileName}.`,
      });
    } catch (err) {
      setStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Could not open share sheet.' });
    }
  };

  const handleDirectDownloadReady = () => {
    if (!readyArtifact) return;
    downloadBlobFile(readyArtifact.blob, readyArtifact.fileName);
    setStatus({ kind: 'ok', text: `Triggered download for ${readyArtifact.fileName}.` });
  };

  const readySizeLabel = readyArtifact
    ? readyArtifact.blob.size >= 1024 * 1024
      ? `${(readyArtifact.blob.size / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(readyArtifact.blob.size / 1024))} KB`
    : '';

  return (
    <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Combine &amp; Export Studio</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy}>✕</button>
        </div>
        <p className="modal-desc">
          Combine Materials into a custom-covered <strong>.PDF</strong>, <strong>.EPUB</strong>, or <strong>.DOCX</strong>, or send selected Materials, highlights, notes &amp; sketches to <strong>Mandala</strong>.
        </p>

        <div className="export-grid">
          <div className="export-col">
            <div className="section-kicker" style={{ marginBottom: 8 }}>1. SELECT &amp; ORDER MATERIALS ({orderedItems.length})</div>
            <div className="export-item-list">
              {items.map((it) => {
                const selIdx = selectedIds.indexOf(it.id);
                const checked = selIdx !== -1;
                return (
                  <div key={it.id} className={`export-row ${checked ? 'checked' : ''}`}>
                    <label className="checkbox-row" style={{ flex: 1 }}>
                      <input type="checkbox" checked={checked} onChange={() => toggleSelect(it.id)} />
                      <span className="type-pill">{it.materialType}</span>
                      <span className="export-row-title">{it.title}</span>
                    </label>
                    {checked && (
                      <div className="order-btns">
                        <button type="button" onClick={() => moveSelected(selIdx, -1)} disabled={selIdx === 0}>↑</button>
                        <button type="button" onClick={() => moveSelected(selIdx, 1)} disabled={selIdx === selectedIds.length - 1}>↓</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="export-col">
            <div className="section-kicker" style={{ marginBottom: 8 }}>
              {format === 'mandala' ? '2. MANDALA HANDOFF DETAILS' : '2. CUSTOM COVER PAGE'}
            </div>
            <div className="form-stack">
              <label>
                <span>{format === 'mandala' ? 'Mandala Map Title' : 'Cover Title'}</span>
                <input value={coverTitle} onChange={(e) => setCoverTitle(e.target.value)} />
              </label>
              <label>
                <span>Subtitle</span>
                <input value={coverSubtitle} onChange={(e) => setCoverSubtitle(e.target.value)} />
              </label>
              {format !== 'mandala' && (
                <>
                  <div className="two-inputs">
                    <label>
                      <span>Author</span>
                      <input value={coverAuthor} onChange={(e) => setCoverAuthor(e.target.value)} placeholder="Your Name" />
                    </label>
                    <label>
                      <span>Date</span>
                      <input value={coverDate} onChange={(e) => setCoverDate(e.target.value)} />
                    </label>
                  </div>
                  <div className="cover-preview-bar">
                    {coverImage ? (
                      <img src={coverImage} alt="Custom cover" className="cover-mini-thumb" />
                    ) : (
                      <div className="cover-mini-placeholder">No Art</div>
                    )}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <input ref={coverFileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleUploadCover} />
                      <button type="button" className="pill" onClick={() => coverFileRef.current?.click()}>Upload Image</button>
                      {koshSession.accessMode !== 'locked' && (
                        <button type="button" className="pill" onClick={handleGenerateCover} disabled={busy}>✦ AI Cover</button>
                      )}
                      {coverImage && <button type="button" className="text-btn" onClick={() => setCoverImage(undefined)}>Clear</button>}
                    </div>
                  </div>
                </>
              )}
              <label className="checkbox-row">
                <input type="checkbox" checked={includeHighlights} onChange={(e) => setIncludeHighlights(e.target.checked)} />
                <span>Include Highlights, Typed Notes &amp; Handwritten Sketches</span>
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={includeSummaries} onChange={(e) => setIncludeSummaries(e.target.checked)} />
                <span>Include Material Summaries (when saved)</span>
              </label>
            </div>
          </div>
        </div>

        {/* Ready Banner & Status positioned ABOVE footer so it is always visible on mobile/iPad */}
        {readyArtifact && (
          <div className="kosh-box export-ready-banner" style={{ marginTop: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="section-kicker" style={{ marginBottom: 2 }}>✓ EXPORT READY</div>
                <div className="row-meta" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  <strong>{readyArtifact.fileName}</strong> · {readySizeLabel}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" className="primary-btn" onClick={handleShareReadyArtifact}>
                  ↗ Save / Share File
                </button>
                {!isNativeAndroid() && (
                  <button type="button" className="pill" onClick={handleDirectDownloadReady}>
                    ↓ Download
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {status && (
          <div
            className={`formatter-status-banner ${status.kind === 'ok' ? 'kind-ok' : status.kind === 'err' ? 'kind-err' : 'kind-info'}`}
            style={{ marginTop: 8 }}
          >
            <span>{status.kind === 'ok' ? '✓ ' : status.kind === 'err' ? '✕ ' : ''}{status.text}</span>
          </div>
        )}

        <div className="modal-foot" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div className="shelf-pills" style={{ paddingBottom: 0 }}>
            {(['pdf', 'epub', 'docx', 'mandala'] as ExportFormat[]).map((fmt) => (
              <button key={fmt} type="button" className={`pill ${format === fmt ? 'active' : ''}`} onClick={() => setFormat(fmt)}>
                {fmt === 'mandala' ? '◎ Mandala' : `.${fmt.toUpperCase()}`}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {format === 'mandala' && (
              <button
                type="button"
                className="pill active"
                disabled={busy || orderedItems.length === 0}
                onClick={() => onSendToBuiltInMandala(orderedItems)}
              >
                Open Mandala Canvas ↗
              </button>
            )}
            <button type="button" className="primary-btn" disabled={busy || orderedItems.length === 0} onClick={handleExport}>
              {busy
                ? 'Packaging…'
                : readyArtifact
                ? `Re-Generate .${format === 'mandala' ? 'JSON' : format.toUpperCase()}`
                : format === 'mandala'
                ? 'Generate .mandala.json'
                : `Generate .${format.toUpperCase()}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
