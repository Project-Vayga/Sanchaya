import React, { useEffect, useRef, useState } from 'react';
import type { BookmarkItem, KoshAccessMode, KoshPrefs, SanchayaItem } from '../types/sanchaya';
import {
  createBookmarkFromUrl,
  importLocalFile,
  markdownToBlocks,
  parseCapturedHtmlToImportResult,
  previewUrlForReaderMode,
  type ParsedImportResult,
  type ReaderPreviewResult,
} from '../lib/importer';
import { capturePageInAndroidWebView, supportsNativeCaptureBrowser } from '../lib/nativeBridge';

interface ImportModalProps {
  existingShelves: string[];
  defaultTag?: string;
  defaultMode?: 'file' | 'url' | 'manual';
  koshAccessMode: KoshAccessMode;
  koshPrefs: KoshPrefs;
  prefillShare?: { url?: string; title?: string; text?: string } | null;
  onClose: () => void;
  onImportedFiles: (results: ParsedImportResult[], autoEnrichTags: boolean) => void;
  onSavedBookmark: (bookmark: BookmarkItem) => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  existingShelves,
  defaultTag,
  defaultMode,
  koshAccessMode,
  koshPrefs,
  prefillShare,
  onClose,
  onImportedFiles,
  onSavedBookmark,
}) => {
  const [mode, setMode] = useState<'file' | 'url' | 'manual'>(
    prefillShare?.url ? 'url' : prefillShare?.text ? 'manual' : defaultMode || 'file'
  );
  const [tagInput, setTagInput] = useState(defaultTag || '');
  const [tagFilter, setTagFilter] = useState('');
  const [useAiTags, setUseAiTags] = useState(koshAccessMode !== 'locked' && koshPrefs.autoTagOnImport);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [urlInput, setUrlInput] = useState(prefillShare?.url || '');
  const [bmNote, setBmNote] = useState('');
  const [manualTitle, setManualTitle] = useState(prefillShare?.title || '');
  const [manualBody, setManualBody] = useState(prefillShare?.text || '');
  const [readerPreview, setReaderPreview] = useState<ReaderPreviewResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canNativeCapture = supportsNativeCaptureBrowser();

  useEffect(() => {
    if (prefillShare?.url) {
      setMode('url');
      setUrlInput(prefillShare.url);
      setReaderPreview(null);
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
        const parsed = await importLocalFile(file, { tags, shelfId: 'all' });
        results.push(parsed);
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : 'Unable to read file'}`);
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
    if (errors.length > 0) setStatusMsg(`Could not import: ${errors.join('; ')}`);
  };

  const commitPreviewToLibrary = (preview: ReaderPreviewResult) => {
    const tags = parseTagList();
    const itemWithTags: SanchayaItem = {
      ...preview.parsed.item,
      tags,
    };
    onImportedFiles([{ ...preview.parsed, item: itemWithTags }], useAiTags && tags.length === 0);
    onClose();
  };

  const handleClipOrPreview = async (forcePreview: boolean) => {
    if (!urlInput.trim()) return;
    setBusy(true);
    setStatusMsg(forcePreview ? 'Building Reader Mode preview (rescuing images, videos & code)…' : 'Clipping material (X / Web / YouTube)…');
    try {
      const tags = parseTagList();
      const preview = await previewUrlForReaderMode(urlInput.trim(), {
        tags,
        shelfId: 'all',
        jinaApiKey: koshPrefs.jinaApiKey,
      });
      setBusy(false);
      if (forcePreview || preview.paywallSuspected) {
        setReaderPreview(preview);
        setStatusMsg(null);
        return;
      }
      commitPreviewToLibrary(preview);
    } catch (err) {
      setBusy(false);
      setStatusMsg(
        err instanceof Error
          ? err.message
          : 'Unable to clip URL. Try "Open & Capture Page" if this site has a paywall.'
      );
    }
  };

  const handleNativeWebViewCapture = async () => {
    const target = urlInput.trim();
    if (!target) return;
    const cleanUrl = /^https?:\/\//i.test(target) ? target : `https://${target}`;
    setBusy(true);
    setStatusMsg('Opening in-app capture browser… Sign in if needed, then tap ✓ Capture Page.');
    try {
      const captured = await capturePageInAndroidWebView(cleanUrl);
      setStatusMsg('Extracting clean Reader Mode view with images, videos & code…');
      const preview = await parseCapturedHtmlToImportResult(captured, {
        tags: parseTagList(),
        shelfId: 'all',
      });
      setReaderPreview(preview);
      setStatusMsg(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Capture cancelled.';
      if (msg !== 'Capture cancelled.') setStatusMsg(msg);
      else setStatusMsg(null);
    }
    setBusy(false);
  };

  const handleSaveBookmark = async () => {
    if (!urlInput.trim()) return;
    setBusy(true);
    setStatusMsg('Saving lightweight bookmark (0 AI calls)…');
    try {
      const bm = await createBookmarkFromUrl(urlInput.trim(), {
        tags: parseTagList(),
        note: bmNote,
        jinaApiKey: koshPrefs.jinaApiKey,
      });
      setBusy(false);
      onSavedBookmark(bm);
      onClose();
    } catch (err) {
      setBusy(false);
      setStatusMsg(err instanceof Error ? err.message : 'Unable to save bookmark.');
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim()) return;
    const { blocks } = markdownToBlocks(manualBody.trim());
    const safeBlocks = blocks.length > 0 ? blocks : [{ type: 'p' as const, text: manualTitle.trim() }];
    const paragraphs = safeBlocks
      .filter((b) => b.type !== 'img' && b.type !== 'hr' && b.type !== 'table' && b.type !== 'video' && b.text)
      .map((b) => b.text!);
    const tags = parseTagList();
    const firstPara = paragraphs[0] || manualTitle.trim();
    const desc = firstPara.length > 110 ? `${firstPara.slice(0, 107).trim()}…` : firstPara;

    const item: SanchayaItem = {
      id: `mat-${Date.now()}`,
      title: manualTitle.trim(),
      description: desc,
      author: 'Personal Note',
      kind: 'document',
      materialType: 'TXT',
      tags,
      shelfId: 'all',
      storage: 'local',
      sizeLabel: `${Math.max(1, Math.round(manualBody.length / 1024))} KB`,
      progress: 0,
      lastPage: 1,
      bookmarked: false,
      lastOpenedAt: new Date().toISOString(),
      contentUpdatedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      language: 'en',
      coverSeed: Math.floor(Math.random() * 900) + 100,
      activeCoverMode: 'procedural',
      coverSource: 'procedural',
      notes: [],
      paragraphs,
      blocks: safeBlocks,
      highlights: [],
      sketches: [],
    };
    onImportedFiles([{ item }], useAiTags && tags.length === 0);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{readerPreview ? 'Reader Mode Preview' : 'Add to Sanchaya'}</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy}>✕</button>
        </div>

        {!readerPreview && (
          <div className="shelf-pills" style={{ paddingBottom: 10 }}>
            <button className={`pill ${mode === 'file' ? 'active' : ''}`} onClick={() => setMode('file')}>📁 Local Files</button>
            <button className={`pill ${mode === 'url' ? 'active' : ''}`} onClick={() => setMode('url')}>🌐 X / Web / YouTube</button>
            <button className={`pill ${mode === 'manual' ? 'active' : ''}`} onClick={() => setMode('manual')}>✎ Paste Text</button>
          </div>
        )}

        <div className="form-stack" style={{ marginBottom: 12 }}>
          <label>
            <span>Assign to Topic Shelf / Tags (leave blank for Kosh Auto-Tag)</span>
            <input
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              placeholder="e.g. AI Strategy, Semiconductors, Healthcare"
              disabled={busy}
            />
          </label>
          {existingShelves.length > 0 && (
            <div className="import-tags-panel">
              {existingShelves.length > 12 && (
                <input
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  placeholder={`Filter all ${existingShelves.length} saved tags/shelves…`}
                  className="tag-filter-input"
                  disabled={busy}
                />
              )}
              <div className="tag-cloud import-tag-cloud">
                {existingShelves
                  .filter((t) => !tagFilter.trim() || t.toLowerCase().includes(tagFilter.trim().toLowerCase()))
                  .map((t) => {
                    const selectedList = parseTagList();
                    const isPicked = selectedList.some((x) => x.toLowerCase() === t.toLowerCase());
                    return (
                      <button
                        key={t}
                        type="button"
                        className={`pill ${isPicked ? 'active' : ''}`}
                        style={{ fontSize: 11, padding: '3px 9px' }}
                        onClick={() => {
                          if (isPicked) {
                            setTagInput(selectedList.filter((x) => x.toLowerCase() !== t.toLowerCase()).join(', '));
                          } else {
                            setTagInput([...selectedList, t].join(', '));
                          }
                        }}
                      >
                        {isPicked ? '✓ ' : '+ '}{t}
                      </button>
                    );
                  })}
              </div>
            </div>
          )}

          {koshAccessMode !== 'locked' && (
            <label className="check-row">
              <input type="checkbox" checked={useAiTags} onChange={(e) => setUseAiTags(e.target.checked)} />
              <span>Auto-assign topic Shelves &amp; 1-line summary via Yantra Kosh (when tags left blank)</span>
            </label>
          )}
        </div>

        {readerPreview ? (
          <div className="form-stack">
            <div className="reader-preview-meta">
              <span className="mono-chip">
                {readerPreview.sourceEngine === 'captured-webview'
                  ? '✓ CAPTURED DOM'
                  : readerPreview.sourceEngine === 'direct-readability'
                  ? 'READER MODE'
                  : readerPreview.sourceEngine === 'x-thread'
                  ? 'X THREAD'
                  : 'WEB CLIP'}
              </span>
              <span className="row-meta">
                {readerPreview.wordCount} words · {readerPreview.imageCount} img · {readerPreview.videoCount} video · {readerPreview.codeCount} code
              </span>
            </div>

            {readerPreview.warning && (
              <div className="formatter-status-banner kind-info" style={{ marginTop: 0 }}>
                <span>⚠ {readerPreview.warning}</span>
              </div>
            )}

            <div className="reader-preview-box">
              <h3 className="reader-preview-title">{readerPreview.parsed.item.title}</h3>
              <div className="row-meta" style={{ marginBottom: 10 }}>{readerPreview.parsed.item.author}</div>
              {(readerPreview.parsed.item.blocks || []).slice(0, 18).map((b, i) => {
                if (b.type === 'img' && (b.cachedSrc || b.src)) {
                  return <img key={i} src={b.cachedSrc || b.src} alt={b.alt || 'Image'} className="reader-preview-img" />;
                }
                if (b.type === 'video') {
                  return (
                    <div key={i} className="reader-preview-media-pill">
                      ▶ Video rescued: {b.caption || b.videoUrl || b.embedUrl}
                    </div>
                  );
                }
                if (b.type === 'code') {
                  return (
                    <pre key={i} className="reader-preview-code">
                      <code>{(b.text || '').slice(0, 260)}{(b.text || '').length > 260 ? '…' : ''}</code>
                    </pre>
                  );
                }
                if (b.type === 'h1' || b.type === 'h2' || b.type === 'h3') {
                  return <div key={i} className="reader-preview-h">{b.text}</div>;
                }
                if (b.type === 'hr') return <hr key={i} className="doc-hr" />;
                if (b.text) return <p key={i} className="reader-preview-p">{b.text}</p>;
                return null;
              })}
              {(readerPreview.parsed.item.blocks || []).length > 18 && (
                <p className="row-meta" style={{ textAlign: 'center' }}>
                  + {(readerPreview.parsed.item.blocks || []).length - 18} more blocks ready to import
                </p>
              )}
            </div>

            <div className="inline-wrap" style={{ justifyContent: 'space-between' }}>
              <div className="inline-wrap">
                <button type="button" className="pill" disabled={busy} onClick={() => setReaderPreview(null)}>
                  ← Back
                </button>
                {canNativeCapture && (
                  <button type="button" className="pill" disabled={busy} onClick={handleNativeWebViewCapture}>
                    🌐 Open &amp; Capture Page
                  </button>
                )}
              </div>
              <button
                type="button"
                className="save-morph-btn"
                disabled={busy}
                onClick={() => commitPreviewToLibrary(readerPreview)}
              >
                ✓ Import to Shelf
              </button>
            </div>
          </div>
        ) : (
          <>
            {mode === 'file' && (
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.epub,.docx,.md,.markdown,.txt,.html,.htm,.zip,.mp4,.webm,.mov,.png,.jpg,.jpeg,.webp"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    if (e.target.files) processFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <div
                  className={`dropzone ${dragOver ? 'drag-over' : ''}`}
                  onClick={() => !busy && fileInputRef.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    if (e.dataTransfer.files.length > 0) processFiles(e.dataTransfer.files);
                  }}
                >
                  <div className="dropzone-icon">📄</div>
                  <div className="dropzone-title">{busy ? statusMsg : 'Tap to Choose Files or Drop Here'}</div>
                  <div className="dropzone-sub">PDF (original fidelity), EPUB, DOCX, MD, HTML, MP4 videos, Images &amp; ZIP bundles</div>
                </div>
              </div>
            )}

            {mode === 'url' && (
              <div className="form-stack">
                <label>
                  <span>X Post/Thread, Web Article, or YouTube URL</span>
                  <input
                    type="url"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://x.com/... or https://... or https://youtu.be/..."
                    disabled={busy}
                  />
                </label>
                <label>
                  <span>Optional Quick Note (for Bookmarks)</span>
                  <input value={bmNote} onChange={(e) => setBmNote(e.target.value)} placeholder="Why I saved this link…" disabled={busy} />
                </label>
                <p className="modal-desc" style={{ margin: 0 }}>
                  Unrolls full X threads with images &amp; videos, rescues web diagrams/code/videos in Reader Mode, and auto-opens a preview if a soft paywall is detected.
                </p>
                <div className="inline-wrap" style={{ justifyContent: 'space-between' }}>
                  <div className="inline-wrap">
                    <button type="button" className="pill" disabled={busy || !urlInput.trim()} onClick={handleSaveBookmark}>
                      🔖 Bookmark
                    </button>
                    <button type="button" className="pill" disabled={busy || !urlInput.trim()} onClick={() => handleClipOrPreview(true)}>
                      👁 Reader Preview
                    </button>
                    {canNativeCapture && (
                      <button type="button" className="pill" disabled={busy || !urlInput.trim()} onClick={handleNativeWebViewCapture}>
                        🌐 Open &amp; Capture
                      </button>
                    )}
                  </div>
                  <button type="button" className="primary-btn" disabled={busy || !urlInput.trim()} onClick={() => handleClipOrPreview(false)}>
                    {busy ? 'Clipping…' : '↓ Clip to Library'}
                  </button>
                </div>
              </div>
            )}

            {mode === 'manual' && (
              <form onSubmit={handleManualSubmit} className="form-stack">
                <label>
                  <span>Title</span>
                  <input value={manualTitle} onChange={(e) => setManualTitle(e.target.value)} placeholder="Article or Note Title" required />
                </label>
                <label>
                  <span>Text / Markdown Content</span>
                  <textarea rows={6} value={manualBody} onChange={(e) => setManualBody(e.target.value)} placeholder="Paste clean text or Markdown…" />
                </label>
                <button type="submit" className="primary-btn">Save to Library</button>
              </form>
            )}
          </>
        )}

        {busy && statusMsg && <p className="modal-desc" style={{ marginTop: 10 }}>↻ {statusMsg}</p>}
        {statusMsg && !busy && (
          <div className="formatter-status-banner kind-err" style={{ marginTop: 10 }}>
            <span>{statusMsg}</span>
            {canNativeCapture && mode === 'url' && urlInput.trim() && (
              <button type="button" className="pill" onClick={handleNativeWebViewCapture}>
                🌐 Open &amp; Capture Page
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
