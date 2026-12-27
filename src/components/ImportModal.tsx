import React, { useRef, useState } from 'react';
import type { SanchayaItem } from '../types/sanchaya';
import { importLocalFile, type ParsedImportResult } from '../lib/importer';

interface ImportModalProps {
  existingTags: string[];
  defaultTag?: string;
  activeShelfId: string;
  onClose: () => void;
  onImportedFiles: (results: ParsedImportResult[]) => void;
  onImportedManual: (payload: {
    title: string;
    kind: SanchayaItem['kind'];
    tags: string[];
    body: string;
    videoUrl?: string;
  }) => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  existingTags,
  defaultTag,
  activeShelfId,
  onClose,
  onImportedFiles,
  onImportedManual,
}) => {
  const [mode, setMode] = useState<'file' | 'manual'>('file');
  const [tagInput, setTagInput] = useState(defaultTag || existingTags[0] || 'Reading Room');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [manualTitle, setManualTitle] = useState('');
  const [manualKind, setManualKind] = useState<SanchayaItem['kind']>('document');
  const [manualVideoUrl, setManualVideoUrl] = useState('');
  const [manualBody, setManualBody] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const parseTagList = () =>
    tagInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

  const processFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setBusy(true);
    setStatusMsg(`Importing ${files.length} file${files.length === 1 ? '' : 's'}…`);

    const results: ParsedImportResult[] = [];
    const errors: string[] = [];
    const tags = parseTagList();

    for (const file of files) {
      try {
        setStatusMsg(`Reading ${file.name}…`);
        const parsed = await importLocalFile(file, {
          tags: tags.length > 0 ? tags : ['Reading Room'],
          shelfId: activeShelfId,
        });
        results.push(parsed);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to read file';
        errors.push(`${file.name}: ${msg}`);
      }
    }

    setBusy(false);

    if (results.length > 0) {
      onImportedFiles(results);
      if (errors.length === 0) {
        onClose();
        return;
      }
    }

    if (errors.length > 0) {
      setStatusMsg(`Could not import: ${errors.join('; ')}`);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim()) return;
    const tags = parseTagList();
    onImportedManual({
      title: manualTitle.trim(),
      kind: manualKind,
      tags: tags.length > 0 ? tags : ['Reading Room'],
      body: manualBody.trim() || 'Saved into your local Sanchaya vault.',
      videoUrl: manualKind === 'video' ? manualVideoUrl.trim() || undefined : undefined,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Import to Sanchaya</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy}>✕</button>
        </div>

        <div className="shelf-pills" style={{ paddingBottom: 10 }}>
          <button className={`pill ${mode === 'file' ? 'active' : ''}`} onClick={() => setMode('file')}>
            📁 From Local Drive
          </button>
          <button className={`pill ${mode === 'manual' ? 'active' : ''}`} onClick={() => setMode('manual')}>
            ✎ Paste Text / Video Link
          </button>
        </div>

        <label className="form-stack" style={{ marginBottom: 12 }}>
          <span>Category Folder Tag(s) — comma-separated</span>
          <input
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            placeholder="e.g., AI Models, Research"
            disabled={busy}
          />
        </label>

        {existingTags.length > 0 && (
          <div className="tag-cloud" style={{ marginTop: 0, marginBottom: 12 }}>
            {existingTags.map((t) => (
              <button
                key={t}
                type="button"
                className="pill"
                onClick={() => {
                  const list = parseTagList();
                  if (!list.includes(t)) setTagInput([...list, t].join(', '));
                }}
              >
                + {t}
              </button>
            ))}
          </div>
        )}

        {mode === 'file' ? (
          <div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.epub,.docx,.txt,.md,.markdown,.html,.htm,.zip,.mp4,.webm,.mov,.png,.jpg,.jpeg,.webp"
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files) processFiles(e.target.files);
                e.target.value = '';
              }}
            />

            <div
              className={`dropzone ${dragOver ? 'drag-over' : ''}`}
              onClick={() => { if (!busy) fileInputRef.current?.click(); }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (!busy && e.dataTransfer.files) processFiles(e.dataTransfer.files);
              }}
              role="button"
              tabIndex={0}
            >
              <div className="dropzone-icon">↑</div>
              <div className="dropzone-title">
                {busy ? statusMsg || 'Importing…' : 'Choose Files from Device / Drive'}
              </div>
              <div className="dropzone-sub">
                Supports PDF, EPUB, DOCX, TXT, Markdown, HTML, MP4 videos, Images &amp; .ZIP packages
              </div>
              {!busy && (
                <button
                  type="button"
                  className="primary-btn"
                  style={{ marginTop: 12 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    fileInputRef.current?.click();
                  }}
                >
                  Browse Local Files
                </button>
              )}
            </div>

            {statusMsg && !busy && <p className="modal-desc" style={{ color: '#b91c1c' }}>{statusMsg}</p>}
          </div>
        ) : (
          <form onSubmit={handleManualSubmit} className="form-stack">
            <label>
              <span>Title</span>
              <input
                value={manualTitle}
                onChange={(e) => setManualTitle(e.target.value)}
                placeholder="Article or Note Title"
                required
              />
            </label>
            <label>
              <span>Media Type</span>
              <select value={manualKind} onChange={(e) => setManualKind(e.target.value as SanchayaItem['kind'])}>
                <option value="document">Document / Article / Note</option>
                <option value="video">Linked Video (YouTube URL)</option>
              </select>
            </label>
            {manualKind === 'video' && (
              <label>
                <span>YouTube URL</span>
                <input
                  value={manualVideoUrl}
                  onChange={(e) => setManualVideoUrl(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                />
              </label>
            )}
            <label>
              <span>Text / Transcript / Notes</span>
              <textarea
                rows={5}
                value={manualBody}
                onChange={(e) => setManualBody(e.target.value)}
                placeholder="Paste article text or study notes…"
              />
            </label>
            <button type="submit" className="primary-btn">Save to Local Vault</button>
          </form>
        )}
      </div>
    </div>
  );
};
