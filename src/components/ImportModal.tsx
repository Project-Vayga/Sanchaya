import React, { useEffect, useRef, useState } from 'react';
import type { KeyVaultConfig, SanchayaItem } from '../types/sanchaya';
import {
  clipWebOrYouTubeUrl,
  importLocalFile,
  markdownToBlocks,
  type ParsedImportResult,
} from '../lib/importer';

interface ImportModalProps {
  existingTags: string[];
  defaultTag?: string;
  activeShelfId: string;
  keyVault: KeyVaultConfig;
  prefillShare?: { url?: string; title?: string; text?: string } | null;
  onClose: () => void;
  onImportedFiles: (results: ParsedImportResult[], runAutoTag: boolean) => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  existingTags,
  defaultTag,
  activeShelfId,
  keyVault,
  prefillShare,
  onClose,
  onImportedFiles,
}) => {
  const [mode, setMode] = useState<'file' | 'url' | 'manual'>(prefillShare?.url ? 'url' : prefillShare?.text ? 'manual' : 'file');
  const [tagInput, setTagInput] = useState(defaultTag || existingTags[0] || '');
  const [useAiTags, setUseAiTags] = useState(Boolean(keyVault.openRouterApiKey && keyVault.autoTagOnImport));
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [urlInput, setUrlInput] = useState(prefillShare?.url || '');
  const [manualTitle, setManualTitle] = useState(prefillShare?.title || '');
  const [manualBody, setManualBody] = useState(prefillShare?.text || '');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (prefillShare?.url) {
      setMode('url');
      setUrlInput(prefillShare.url);
    } else if (prefillShare?.text) {
      setMode('manual');
      setManualTitle(prefillShare.title || 'Shared Note');
      setManualBody(prefillShare.text);
    }
  }, [prefillShare]);

  const parseTagList = () =>
    tagInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

  const processFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setBusy(true);
    setStatusMsg(`Importing ${files.length} material${files.length === 1 ? '' : 's'}…`);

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
      onImportedFiles(results, useAiTags && tags.length === 0);
      if (errors.length === 0) {
        onClose();
        return;
      }
    }
    if (errors.length > 0) {
      setStatusMsg(`Could not import: ${errors.join('; ')}`);
    }
  };

  const handleClipUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setBusy(true);
    setStatusMsg('Clipping ad-free content…');
    try {
      const tags = parseTagList();
      const parsed = await clipWebOrYouTubeUrl(urlInput.trim(), {
        tags: tags.length > 0 ? tags : ['Web Clips'],
        shelfId: activeShelfId,
        jinaApiKey: keyVault.jinaApiKey,
      });
      setBusy(false);
      onImportedFiles([parsed], useAiTags && tags.length === 0);
      onClose();
    } catch (err) {
      setBusy(false);
      setStatusMsg(err instanceof Error ? err.message : 'Unable to clip URL.');
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim()) return;
    const tags = parseTagList();
    const { blocks, leadImage } = markdownToBlocks(manualBody.trim() || 'Saved into Sanchaya.');
    const now = new Date().toISOString();
    const item: SanchayaItem = {
      id: `mat-${Date.now()}`,
      title: manualTitle.trim(),
      author: 'Pasted Note / Clip',
      kind: 'document',
      materialType: 'MD',
      tags: tags.length > 0 ? tags : ['Reading Room'],
      shelfId: activeShelfId === 'all' ? 'study' : activeShelfId,
      storage: 'local',
      sizeLabel: '0.1 MB',
      progress: 0,
      lastPage: 1,
      bookmarked: false,
      lastOpenedAt: now,
      language: 'en',
      coverSeed: Math.floor(Math.random() * 900) + 100,
      coverDataUrl: leadImage,
      coverSource: leadImage ? 'native' : 'procedural',
      paragraphs: blocks.filter((b) => b.text).map((b) => b.text!),
      blocks,
      highlights: [],
      sketches: [],
    };
    onImportedFiles([{ item }], useAiTags && tags.length === 0);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Add Material to Sanchaya</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy}>✕</button>
        </div>

        <div className="shelf-pills" style={{ paddingBottom: 10 }}>
          <button className={`pill ${mode === 'file' ? 'active' : ''}`} onClick={() => setMode('file')}>
            📁 Local Drive
          </button>
          <button className={`pill ${mode === 'url' ? 'active' : ''}`} onClick={() => setMode('url')}>
            🌐 Web / YouTube URL
          </button>
          <button className={`pill ${mode === 'manual' ? 'active' : ''}`} onClick={() => setMode('manual')}>
            ✎ Paste Text
          </button>
        </div>

        <label className="form-stack" style={{ marginBottom: 10 }}>
          <span>Category Folder Tag(s) {keyVault.openRouterApiKey ? '(leave blank for AI auto-tag)' : ''}</span>
          <input
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            placeholder={keyVault.openRouterApiKey ? 'Auto-tag via OpenRouter or type tags…' : 'e.g., AI Models, Research'}
            disabled={busy}
          />
        </label>

        {existingTags.length > 0 && (
          <div className="tag-cloud" style={{ marginTop: 0, marginBottom: 10 }}>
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

        {keyVault.openRouterApiKey && (
          <label className="checkbox-row" style={{ marginBottom: 12 }}>
            <input type="checkbox" checked={useAiTags} onChange={(e) => setUseAiTags(e.target.checked)} />
            <span>✦ Auto-tag with OpenRouter when tag box is empty</span>
          </label>
        )}

        {mode === 'file' && (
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
                {busy ? statusMsg || 'Importing…' : 'Choose Materials from Device / Drive'}
              </div>
              <div className="dropzone-sub">
                PDF (original fidelity), EPUB, DOCX, MD, HTML, MP4 videos, Images &amp; .ZIP packages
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
          </div>
        )}

        {mode === 'url' && (
          <form onSubmit={handleClipUrl} className="form-stack">
            <label>
              <span>Web Article or YouTube URL</span>
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://... or https://youtu.be/..."
                required
                disabled={busy}
              />
            </label>
            <p className="modal-desc" style={{ margin: 0 }}>
              Web articles are stripped of ads and navigation into clean Sanchaya reading format automatically. YouTube links save as video materials with thumbnail &amp; offline study notes.
            </p>
            <button type="submit" className="primary-btn" disabled={busy}>
              {busy ? statusMsg || 'Clipping…' : 'Clip & Save Material'}
            </button>
          </form>
        )}

        {mode === 'manual' && (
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
              <span>Text / Markdown Content</span>
              <textarea
                rows={6}
                value={manualBody}
                onChange={(e) => setManualBody(e.target.value)}
                placeholder="Paste clean text or Markdown…"
              />
            </label>
            <button type="submit" className="primary-btn">Save Material</button>
          </form>
        )}

        {statusMsg && !busy && (
          <p className="modal-desc" style={{ color: '#b91c1c', marginTop: 10 }}>{statusMsg}</p>
        )}
      </div>
    </div>
  );
};
