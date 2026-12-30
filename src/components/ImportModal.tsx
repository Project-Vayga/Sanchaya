import React, { useEffect, useRef, useState } from 'react';
import type {
  BlogFeedSubscription,
  BookmarkItem,
  FormatPreset,
  KoshAccessMode,
  KoshCatalog,
  KoshPrefs,
  KoshRuntimeSession,
  SanchayaItem,
  TeamVaultConnection,
} from '../types/sanchaya';
import {
  createBookmarkFromUrl,
  fileToOcrDataUrl,
  formatBytes,
  importLocalFile,
  markdownToBlocks,
  parseCapturedHtmlToImportResult,
  previewUrlForReaderMode,
  renderPdfPagesToOcrDataUrls,
  type ParsedImportResult,
  type ReaderPreviewResult,
} from '../lib/importer';
import { koshOcrImagesToArticle } from '../lib/koshRouter';
import { DEFAULT_UNCLASSIFIED_FOLDER, subscribeToBlogFeed } from '../lib/feedScanner';
import {
  capturePageInAndroidWebView,
  supportsNativeCaptureBrowser,
  type SharedAndroidImage,
} from '../lib/nativeBridge';

interface ImportModalProps {
  existingShelves: string[];
  defaultTag?: string;
  defaultMode?: 'file' | 'url' | 'manual' | 'feeds';
  koshAccessMode: KoshAccessMode;
  koshPrefs: KoshPrefs;
  koshCatalog: KoshCatalog;
  koshSession: KoshRuntimeSession;
  activeFormatPreset?: FormatPreset;
  feeds: BlogFeedSubscription[];
  scanningFeeds?: boolean;
  onAddFeed: (sub: BlogFeedSubscription, initialItems: SanchayaItem[]) => void;
  onUpdateFeed: (feedId: string, patch: Partial<BlogFeedSubscription>) => void;
  onDeleteFeed: (feedId: string) => void;
  onScanFeedsNow: () => Promise<void>;
  onOpenAiKeys: () => void;
  prefillShare?: { url?: string; title?: string; text?: string; images?: SharedAndroidImage[] } | null;
  onClose: () => void;
  teamVaults?: TeamVaultConnection[];
  defaultVaultId?: string;
  onImportedFiles: (results: ParsedImportResult[], autoEnrichTags: boolean, targetVaultId?: string) => void;
  onSavedBookmark: (bookmark: BookmarkItem) => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  existingShelves,
  defaultTag,
  defaultMode,
  koshAccessMode,
  koshPrefs,
  koshCatalog,
  koshSession,
  activeFormatPreset,
  feeds,
  scanningFeeds = false,
  onAddFeed,
  onUpdateFeed,
  onDeleteFeed,
  onScanFeedsNow,
  onOpenAiKeys,
  prefillShare,
  onClose,
  teamVaults = [],
  defaultVaultId = 'personal',
  onImportedFiles,
  onSavedBookmark,
}) => {
  const [mode, setMode] = useState<'file' | 'url' | 'manual' | 'feeds'>(
    prefillShare?.images && prefillShare.images.length > 0
      ? 'file'
      : prefillShare?.url
      ? 'url'
      : prefillShare?.text
      ? 'manual'
      : defaultMode || 'file'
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
  const [ocrImagesToText, setOcrImagesToText] = useState(true);
  const [ocrScannedPdf, setOcrScannedPdf] = useState(false);
  const [targetVaultId, setTargetVaultId] = useState<string>(defaultVaultId || 'personal');
  const [pendingSharedImages, setPendingSharedImages] = useState<SharedAndroidImage[]>(
    () => prefillShare?.images || []
  );

  // Substack & Blog Scanner state
  const [feedUrlInput, setFeedUrlInput] = useState('');
  const [feedShelfInput, setFeedShelfInput] = useState(defaultTag || '');
  const [feedInitialCount, setFeedInitialCount] = useState<0 | 1 | 3>(1);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ocrAbortRef = useRef<AbortController | null>(null);
  const canNativeCapture = supportsNativeCaptureBrowser();

  useEffect(() => {
    if (prefillShare?.images && prefillShare.images.length > 0) {
      setMode('file');
      setPendingSharedImages(prefillShare.images);
      setOcrImagesToText(true);
    } else if (prefillShare?.url) {
      setMode('url');
      setUrlInput(prefillShare.url);
      setReaderPreview(null);
    } else if (prefillShare?.text) {
      setMode('manual');
      setManualTitle(prefillShare.title || 'Shared Note');
      setManualBody(prefillShare.text);
    }
  }, [prefillShare]);

  useEffect(() => () => { ocrAbortRef.current?.abort(); }, []);

  const parseTagList = () =>
    tagInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

  const buildTextOnlyOcrItem = (
    ocrRes: { title: string; author: string; description: string; blocks: import('../types/sanchaya').ContentBlock[] },
    tags: string[]
  ): SanchayaItem => {
    const now = new Date().toISOString();
    const paragraphs = ocrRes.blocks
      .filter((b) => b.type !== 'img' && b.type !== 'hr' && b.type !== 'table' && b.type !== 'video' && b.text)
      .map((b) => b.text!.trim());
    const byteLen = new TextEncoder().encode(paragraphs.join('\n')).byteLength;
    return {
      id: `mat-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: ocrRes.title,
      description: ocrRes.description,
      author: ocrRes.author,
      kind: 'document',
      materialType: 'TXT',
      tags,
      shelfId: 'all',
      storage: 'local',
      sizeLabel: formatBytes(Math.max(1024, byteLen)),
      progress: 0,
      lastPage: 1,
      bookmarked: false,
      lastOpenedAt: now,
      contentUpdatedAt: now,
      updatedAt: now,
      language: 'en',
      coverSeed: Math.floor(Math.random() * 900) + 100,
      activeCoverMode: 'procedural',
      coverSource: 'procedural',
      hasLocalBlob: false,
      paragraphs,
      blocks: ocrRes.blocks,
      highlights: [],
      pageBookmarks: [],
      notes: [],
      sketches: [],
    };
  };

  const runOcrOnImageDataUrls = async (dataUrls: string[], fallbackTitle: string) => {
    if (dataUrls.length === 0) return;
    if (koshAccessMode === 'locked') {
      setStatusMsg('Unlock AI Keys first to convert ePaper / article images to readable text.');
      return;
    }
    ocrAbortRef.current?.abort();
    const ctrl = new AbortController();
    ocrAbortRef.current = ctrl;
    setBusy(true);
    setStatusMsg(`Converting ${dataUrls.length} image${dataUrls.length === 1 ? '' : 's'} to readable text via OCR…`);
    try {
      const ocrRes = await koshOcrImagesToArticle(
        dataUrls,
        { fallbackTitle, preset: activeFormatPreset },
        koshCatalog,
        koshPrefs,
        koshSession,
        {
          signal: ctrl.signal,
          onProgress: (m) => { if (!ctrl.signal.aborted) setStatusMsg(m); },
        }
      );
      if (ctrl.signal.aborted) return;
      const tags = parseTagList();
      // Raw image buffers discarded immediately — pure text-only article saved!
      const item = buildTextOnlyOcrItem(ocrRes, tags);
      setPendingSharedImages([]);
      setBusy(false);
      onImportedFiles([{ item }], useAiTags && tags.length === 0, targetVaultId === 'personal' ? undefined : targetVaultId);
      onClose();
    } catch (err) {
      setBusy(false);
      if (!ctrl.signal.aborted) {
        setStatusMsg(err instanceof Error ? err.message : 'OCR conversion failed.');
      }
    }
  };

  const processFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const tags = parseTagList();

    const imageFiles = files.filter(
      (f) => f.type.startsWith('image/') || /\.(?:png|jpe?g|webp|gif)$/i.test(f.name)
    );
    const nonImageFiles = files.filter((f) => !imageFiles.includes(f));

    // When OCR toggle is ON and images are uploaded, stitch all selected images into ONE clean text article (discard raw images!)
    if (imageFiles.length > 0 && ocrImagesToText) {
      if (koshAccessMode === 'locked') {
        setStatusMsg('Unlock AI Keys to run ePaper/Image OCR, or turn off OCR below to save as an image plate.');
        return;
      }
      setBusy(true);
      setStatusMsg(`Preparing ${imageFiles.length} image${imageFiles.length === 1 ? '' : 's'} for OCR…`);
      const dataUrls: string[] = [];
      for (const imgFile of imageFiles) {
        dataUrls.push(await fileToOcrDataUrl(imgFile, 1600));
      }
      const fallbackTitle = imageFiles[0].name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim();
      await runOcrOnImageDataUrls(dataUrls, fallbackTitle);
      if (nonImageFiles.length === 0) return;
    }

    setBusy(true);
    setStatusMsg(`Importing ${files.length} material${files.length === 1 ? '' : 's'}…`);

    const results: ParsedImportResult[] = [];
    const errors: string[] = [];
    const targetList = ocrImagesToText ? nonImageFiles : files;

    for (const file of targetList) {
      try {
        const isPdf = file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf';
        if (isPdf && ocrScannedPdf) {
          if (koshAccessMode === 'locked') {
            throw new Error('Unlock AI Keys first to OCR a scanned PDF.');
          }
          ocrAbortRef.current?.abort();
          const ctrl = new AbortController();
          ocrAbortRef.current = ctrl;
          const rendered = await renderPdfPagesToOcrDataUrls(file, {
            maxPages: 12,
            signal: ctrl.signal,
            onProgress: (m) => setStatusMsg(m),
          });
          const ocrRes = await koshOcrImagesToArticle(
            rendered.dataUrls,
            { fallbackTitle: file.name.replace(/\.pdf$/i, ''), preset: activeFormatPreset },
            koshCatalog,
            koshPrefs,
            koshSession,
            { signal: ctrl.signal, onProgress: (m) => setStatusMsg(m) }
          );
          results.push({ item: buildTextOnlyOcrItem(ocrRes, tags) });
          continue;
        }
        setStatusMsg(`Reading ${file.name}…`);
        const parsed = await importLocalFile(file, { tags, shelfId: 'all' });
        results.push(parsed);
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : 'Unable to read file'}`);
      }
    }

    setBusy(false);
    if (results.length > 0) {
      onImportedFiles(results, useAiTags && tags.length === 0, targetVaultId === 'personal' ? undefined : targetVaultId);
      if (errors.length === 0) {
        onClose();
        return;
      }
    }
    if (errors.length > 0) setStatusMsg(`Could not import: ${errors.join('; ')}`);
  };

  const handleSubscribeFeed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!feedUrlInput.trim()) return;
    setBusy(true);
    setStatusMsg('Detecting Substack / blog RSS feed…');
    try {
      const res = await subscribeToBlogFeed({
        url: feedUrlInput.trim(),
        targetShelf: feedShelfInput.trim() || undefined,
        initialImportCount: feedInitialCount,
      });
      onAddFeed(res.subscription, res.initialItems);
      setFeedUrlInput('');
      setBusy(false);
      const dest = res.subscription.targetShelf || DEFAULT_UNCLASSIFIED_FOLDER;
      setStatusMsg(
        `Subscribed to "${res.subscription.name}" → ${dest}${
          res.initialItems.length > 0 ? ` (pulled ${res.initialItems.length} latest post${res.initialItems.length === 1 ? '' : 's'})` : ' (watching for new posts)'
        }.`
      );
    } catch (err) {
      setBusy(false);
      setStatusMsg(err instanceof Error ? err.message : 'Could not add blog feed.');
    }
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
    onImportedFiles([{ item }], useAiTags && tags.length === 0, targetVaultId === 'personal' ? undefined : targetVaultId);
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
            <button className={`pill ${mode === 'file' ? 'active' : ''}`} onClick={() => setMode('file')}>📁 Files &amp; ePaper OCR</button>
            <button className={`pill ${mode === 'url' ? 'active' : ''}`} onClick={() => setMode('url')}>🌐 X / Web / YouTube</button>
            <button className={`pill ${mode === 'feeds' ? 'active' : ''}`} onClick={() => setMode('feeds')}>📡 Blogs / Substack ({feeds.length})</button>
            <button className={`pill ${mode === 'manual' ? 'active' : ''}`} onClick={() => setMode('manual')}>✎ Paste Text</button>
          </div>
        )}

        {mode !== 'feeds' && (
        <div className="form-stack" style={{ marginBottom: 12 }}>
          {teamVaults.length > 0 && (
            <label>
              <span>Save to Library Vault</span>
              <select value={targetVaultId} onChange={(e) => setTargetVaultId(e.target.value)}>
                <option value="personal">🔒 Personal Vault</option>
                {teamVaults.map((tv) => (
                  <option key={tv.id} value={tv.id}>👥 Team: {tv.name}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span>Assign to Topic Shelf / Tags (leave blank for AI Auto-Tag)</span>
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
              <span>Auto-assign topic Shelves &amp; 1-line summary via AI (when tags left blank)</span>
            </label>
          )}
        </div>
        )}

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
              <div className="form-stack">
                {pendingSharedImages.length > 0 && (
                  <div className="kosh-box form-stack vault-prompt-highlight">
                    <div className="section-kicker">
                      SHARED EPAPER / ARTICLE IMAGE{pendingSharedImages.length === 1 ? '' : 'S'} ({pendingSharedImages.length})
                    </div>
                    <p className="modal-desc" style={{ margin: 0 }}>
                      Ready to convert into a clean, readable text article via OCR (raw image{pendingSharedImages.length === 1 ? '' : 's'} will be discarded immediately after extraction).
                    </p>
                    <div className="inline-wrap">
                      <button
                        type="button"
                        className="primary-btn"
                        disabled={busy}
                        onClick={() =>
                          runOcrOnImageDataUrls(
                            pendingSharedImages.map((img) => img.dataUrl),
                            prefillShare?.title || 'Shared ePaper Article'
                          )
                        }
                      >
                        {busy ? 'Converting via OCR…' : `✦ Convert ${pendingSharedImages.length} Image${pendingSharedImages.length === 1 ? '' : 's'} to Readable Text`}
                      </button>
                      <button
                        type="button"
                        className="text-btn"
                        disabled={busy}
                        onClick={() => setPendingSharedImages([])}
                      >
                        Discard
                      </button>
                    </div>
                  </div>
                )}

                <div className="kosh-box form-stack">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="section-kicker">EPAPER &amp; IMAGE OCR OPTIONS</span>
                    {koshAccessMode === 'locked' && (
                      <button type="button" className="text-btn" onClick={() => { onClose(); onOpenAiKeys(); }}>
                        🔑 Unlock AI Keys
                      </button>
                    )}
                  </div>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={ocrImagesToText}
                      onChange={(e) => setOcrImagesToText(e.target.checked)}
                      disabled={busy}
                    />
                    <span><strong>Convert Images to Readable Text (OCR + Format)</strong> — stitches multi-image clippings &amp; deletes raw image after extraction</span>
                  </label>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={ocrScannedPdf}
                      onChange={(e) => setOcrScannedPdf(e.target.checked)}
                      disabled={busy}
                    />
                    <span>Convert scanned / ePaper PDFs via OCR (text-only output, up to 12 pages)</span>
                  </label>
                </div>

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
                  <div className="dropzone-icon">{ocrImagesToText ? '🗞' : '📄'}</div>
                  <div className="dropzone-title">{busy ? statusMsg : 'Tap to Choose Files or ePaper Images'}</div>
                  <div className="dropzone-sub">
                    ePaper / Article Images (select 1 or more in order for OCR), PDF, EPUB, DOCX, MD, HTML, MP4 &amp; ZIP
                  </div>
                </div>
              </div>
            )}

            {mode === 'feeds' && (
              <div className="form-stack">
                <form onSubmit={handleSubscribeFeed} className="kosh-box form-stack">
                  <div className="section-kicker">FOLLOW A SUBSTACK OR BLOG</div>
                  <p className="modal-desc" style={{ margin: 0 }}>
                    Sanchaya checks followed blogs automatically when you open the app and pulls new articles offline. Unclassified blogs file into <strong>{DEFAULT_UNCLASSIFIED_FOLDER}</strong>.
                  </p>
                  <input
                    type="url"
                    value={feedUrlInput}
                    onChange={(e) => setFeedUrlInput(e.target.value)}
                    placeholder="https://friend.substack.com or blog URL…"
                    disabled={busy || scanningFeeds}
                    required
                  />
                  <div className="two-inputs">
                    <label>
                      <span>Destination Folder (optional)</span>
                      <input
                        value={feedShelfInput}
                        onChange={(e) => setFeedShelfInput(e.target.value)}
                        placeholder={`${DEFAULT_UNCLASSIFIED_FOLDER} (default)`}
                        list="sanchaya-feed-shelves"
                        disabled={busy || scanningFeeds}
                      />
                      <datalist id="sanchaya-feed-shelves">
                        <option value={DEFAULT_UNCLASSIFIED_FOLDER} />
                        {existingShelves.map((s) => <option key={s} value={s} />)}
                      </datalist>
                    </label>
                    <label>
                      <span>On First Subscribe</span>
                      <select
                        value={feedInitialCount}
                        onChange={(e) => setFeedInitialCount(Number(e.target.value) as 0 | 1 | 3)}
                        disabled={busy || scanningFeeds}
                      >
                        <option value={1}>Pull latest 1 article</option>
                        <option value={3}>Pull latest 3 articles</option>
                        <option value={0}>New articles going forward only</option>
                      </select>
                    </label>
                  </div>
                  <div className="inline-wrap" style={{ justifyContent: 'space-between' }}>
                    <button type="submit" className="primary-btn" disabled={busy || scanningFeeds || !feedUrlInput.trim()}>
                      {busy ? 'Checking Feed…' : '+ Follow Blog'}
                    </button>
                    {feeds.length > 0 && (
                      <button
                        type="button"
                        className="pill"
                        disabled={busy || scanningFeeds}
                        onClick={() => onScanFeedsNow()}
                      >
                        {scanningFeeds ? 'Scanning…' : '↻ Check All Now'}
                      </button>
                    )}
                  </div>
                </form>

                <div className="kosh-box form-stack">
                  <div className="section-kicker">FOLLOWED BLOGS ({feeds.length})</div>
                  {feeds.length === 0 ? (
                    <p className="modal-desc" style={{ margin: 0 }}>
                      No Substacks or blogs followed yet. Paste any friend’s Substack link above to start auto-pulling new posts.
                    </p>
                  ) : (
                    <div className="feed-sub-list">
                      {feeds.map((fd) => (
                        <div key={fd.id} className="feed-sub-row">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <strong>{fd.name}</strong>
                              <span className="mono-chip">
                                📁 {fd.targetShelf || DEFAULT_UNCLASSIFIED_FOLDER}
                              </span>
                              {fd.paused && <span className="mono-chip">PAUSED</span>}
                            </div>
                            <div className="row-meta" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {fd.lastPostTitle ? `Latest: ${fd.lastPostTitle}` : fd.siteUrl}
                            </div>
                            {fd.lastCheckedAt && (
                              <div className="row-meta">
                                Checked {new Date(fd.lastCheckedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                              </div>
                            )}
                          </div>
                          <div className="inline-wrap" style={{ flexShrink: 0 }}>
                            <button
                              type="button"
                              className="text-btn"
                              onClick={() => {
                                const nextFolder = window.prompt(
                                  `Destination folder for "${fd.name}" (leave blank for ${DEFAULT_UNCLASSIFIED_FOLDER}):`,
                                  fd.targetShelf || ''
                                );
                                if (nextFolder !== null) {
                                  onUpdateFeed(fd.id, { targetShelf: nextFolder.trim() || undefined });
                                }
                              }}
                            >
                              Folder
                            </button>
                            <button
                              type="button"
                              className="text-btn"
                              onClick={() => onUpdateFeed(fd.id, { paused: !fd.paused })}
                            >
                              {fd.paused ? 'Resume' : 'Pause'}
                            </button>
                            <button
                              type="button"
                              className="text-btn"
                              style={{ color: '#c53030' }}
                              onClick={() => onDeleteFeed(fd.id)}
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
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

        {busy && statusMsg && (
          <div className="formatter-status-banner kind-info" style={{ marginTop: 10 }}>
            <span>↻ {statusMsg}</span>
            {ocrAbortRef.current && (
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  ocrAbortRef.current?.abort();
                  setBusy(false);
                  setStatusMsg('OCR cancelled.');
                }}
              >
                ✕ Cancel
              </button>
            )}
          </div>
        )}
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
