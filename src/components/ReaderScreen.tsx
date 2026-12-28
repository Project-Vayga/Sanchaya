import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type {
  FontFamilyKey,
  HighlightColor,
  KeyVaultConfig,
  PageLayoutMode,
  PaperTheme,
  PdfViewMode,
  ReaderPrefs,
  ReadingFlowMode,
  SanchayaItem,
  SketchStroke,
} from '../types/sanchaya';
import { loadFileBlob } from '../lib/storage';
import { lookupTermWithAI, translateTextWithAI } from '../lib/openrouter';
import { extractYouTubeVideoId } from '../lib/importer';
import { PdfPageCanvas, type PdfDocHandle } from './PdfPageCanvas';

interface ReaderScreenProps {
  item: SanchayaItem;
  prefs: ReaderPrefs;
  keyVault: KeyVaultConfig;
  isWideSpread: boolean;
  onUpdatePrefs: (patch: Partial<ReaderPrefs>) => void;
  onUpdateProgress: (page: number, totalPages: number) => void;
  onBack: () => void;
  onToggleBookmark: () => void;
  onAddHighlight: (paragraphIndex: number, quote: string, color: HighlightColor, note?: string, pageNumber?: number) => void;
  onAddSketchStroke: (stroke: SketchStroke) => void;
  onClearSketches: (pageNumber?: number) => void;
  onGraftToMandala: (quote: string) => void;
  onUpdateTags: (tags: string[]) => void;
  onAutoTag: () => Promise<void>;
  onGenerateCover: () => Promise<void>;
  onAttachOfflineVideo: (file: File) => Promise<void>;
  onOpenExport: () => void;
}

const HL_COLORS: Array<{ key: HighlightColor; hex: string }> = [
  { key: 'amber', hex: '#E8B84B' },
  { key: 'sage', hex: '#88A47C' },
  { key: 'indigo', hex: '#6C84B8' },
  { key: 'terracotta', hex: '#D8522B' },
];

export const ReaderScreen: React.FC<ReaderScreenProps> = ({
  item,
  prefs,
  keyVault,
  isWideSpread,
  onUpdatePrefs,
  onUpdateProgress,
  onBack,
  onToggleBookmark,
  onAddHighlight,
  onAddSketchStroke,
  onClearSketches,
  onGraftToMandala,
  onUpdateTags,
  onAutoTag,
  onGenerateCover,
  onAttachOfflineVideo,
  onOpenExport,
}) => {
  const [hudVisible, setHudVisible] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [activePanel, setActivePanel] = useState<'none' | 'aa' | 'notes' | 'voice' | 'search' | 'tags'>('none');
  const [aaTab, setAaTab] = useState<'text' | 'lighting'>('text');
  const [sketchMode, setSketchMode] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [inDocQuery, setInDocQuery] = useState('');
  const [selectionState, setSelectionState] = useState<{ text: string; pIdx: number; pageNum?: number } | null>(null);
  const [infoCard, setInfoCard] = useState<{ title: string; body: string; loading?: boolean } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [tagDraft, setTagDraft] = useState(item.tags.join(', '));
  const [aiBusy, setAiBusy] = useState(false);

  // Local media blob (video / image)
  const [localMediaUrl, setLocalMediaUrl] = useState<string | null>(null);

  // Native PDF state
  const [pdfDoc, setPdfDoc] = useState<PdfDocHandle | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfPage, setPdfPage] = useState<number>(Math.max(1, item.lastPage || 1));

  // Reflow pagination state
  const [reflowPage, setReflowPage] = useState<number>(0);
  const [reflowTotalPages, setReflowTotalPages] = useState<number>(1);
  const [stageDims, setStageDims] = useState<{ w: number; h: number }>({ w: 800, h: 640 });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const reflowContentRef = useRef<HTMLDivElement | null>(null);
  const drawingRef = useRef<SketchStroke | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const videoAttachRef = useRef<HTMLInputElement | null>(null);

  const isPdfMaterial = item.materialType === 'PDF' && Boolean(item.hasLocalBlob);
  const showOriginalPdf = isPdfMaterial && prefs.pdfViewMode === 'original' && !pdfError;
  const isMediaOnly = item.kind === 'video' || item.kind === 'image';
  const useTwoCol = !isMediaOnly && (prefs.layout === '2-page' || (prefs.layout === 'auto' && isWideSpread));
  const isPaginatedReflow = !showOriginalPdf && !isMediaOnly && prefs.readingFlow === 'paginated';

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2400);
  };

  useEffect(() => {
    setTagDraft(item.tags.join(', '));
  }, [item.id, item.tags]);

  // Measure reader stage dimensions cleanly
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        setStageDims({ w: Math.floor(rect.width), h: Math.floor(rect.height) });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load PDF document when in PDF material
  useEffect(() => {
    let active = true;
    let loadedDoc: PdfDocHandle | null = null;
    setPdfDoc(null);
    setPdfError(null);
    setPdfPage(Math.max(1, item.lastPage || 1));

    if (item.materialType === 'PDF' && item.hasLocalBlob) {
      loadFileBlob(item.id)
        .then(async (blob) => {
          if (!blob || !active) {
            if (active) setPdfError('Original PDF blob not stored locally.');
            return;
          }
          const data = new Uint8Array(await blob.arrayBuffer());
          const task = pdfjsLib.getDocument({ data });
          const doc = await task.promise;
          if (!active) {
            doc.destroy();
            return;
          }
          loadedDoc = doc;
          setPdfDoc(doc);
          const clamped = Math.min(Math.max(1, item.lastPage || 1), doc.numPages);
          setPdfPage(clamped);
        })
        .catch(() => {
          if (active) setPdfError('Could not render original PDF; switched to Clean Reflow.');
        });
    }

    return () => {
      active = false;
      if (loadedDoc) loadedDoc.destroy();
    };
  }, [item.id, item.materialType, item.hasLocalBlob]);

  // Load local video/image blob
  useEffect(() => {
    let activeUrl: string | null = null;
    if (item.hasLocalBlob && (item.kind === 'video' || item.kind === 'image')) {
      loadFileBlob(item.id).then((blob) => {
        if (blob) {
          activeUrl = URL.createObjectURL(blob);
          setLocalMediaUrl(activeUrl);
        }
      });
    } else {
      setLocalMediaUrl(null);
    }
    return () => {
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [item.id, item.hasLocalBlob, item.kind]);

  // Compute reflow total pages whenever layout/typography/dimensions change
  const padX = Math.max(18, Math.round(38 * prefs.marginScale));
  const reflowColGap = useTwoCol ? 54 : 32;
  const reflowViewportW = Math.max(220, stageDims.w - padX * 2);
  const reflowColW = useTwoCol ? Math.max(140, Math.floor((reflowViewportW - reflowColGap) / 2)) : reflowViewportW;
  const reflowStride = reflowViewportW + reflowColGap;

  useEffect(() => {
    if (!isPaginatedReflow) return;
    const id = window.requestAnimationFrame(() => {
      const el = reflowContentRef.current;
      if (!el) return;
      const total = Math.max(1, Math.ceil((el.scrollWidth + 4) / Math.max(1, reflowStride)));
      setReflowTotalPages(total);
      setReflowPage((cur) => Math.min(cur, total - 1));
    });
    return () => window.cancelAnimationFrame(id);
  }, [
    isPaginatedReflow,
    stageDims.w,
    stageDims.h,
    prefs.fontFamily,
    prefs.fontSizePct,
    prefs.lineHeight,
    prefs.marginScale,
    prefs.justify,
    useTwoCol,
    item.id,
    reflowStride,
  ]);

  // Persist real reading progress
  useEffect(() => {
    if (showOriginalPdf && pdfDoc) {
      onUpdateProgress(pdfPage, pdfDoc.numPages);
    } else if (isPaginatedReflow) {
      onUpdateProgress(reflowPage + 1, reflowTotalPages);
    }
  }, [pdfPage, pdfDoc, showOriginalPdf, isPaginatedReflow, reflowPage, reflowTotalPages]);

  // Compute duplex PDF spread pages: Cover (1) solo, then [2,3], [4,5]...
  const visiblePdfPages = useMemo<number[]>(() => {
    if (!pdfDoc) return [1];
    const total = pdfDoc.numPages;
    if (!useTwoCol) return [Math.min(Math.max(1, pdfPage), total)];
    if (pdfPage <= 1) return [1];
    const left = pdfPage % 2 === 0 ? pdfPage : pdfPage - 1;
    const right = left + 1;
    return right <= total ? [left, right] : [left];
  }, [pdfDoc, pdfPage, useTwoCol]);

  const turnNext = () => {
    setHudVisible(false);
    setSelectionState(null);
    if (showOriginalPdf && pdfDoc) {
      setPdfPage((cur) => {
        if (!useTwoCol) return Math.min(pdfDoc.numPages, cur + 1);
        if (cur <= 1) return Math.min(pdfDoc.numPages, 2);
        const left = cur % 2 === 0 ? cur : cur - 1;
        return Math.min(pdfDoc.numPages, left + 2);
      });
    } else if (isPaginatedReflow) {
      setReflowPage((cur) => Math.min(reflowTotalPages - 1, cur + 1));
    }
  };

  const turnPrev = () => {
    setHudVisible(false);
    setSelectionState(null);
    if (showOriginalPdf && pdfDoc) {
      setPdfPage((cur) => {
        if (!useTwoCol) return Math.max(1, cur - 1);
        if (cur <= 1) return 1;
        const left = cur % 2 === 0 ? cur : cur - 1;
        return left <= 2 ? 1 : left - 2;
      });
    } else if (isPaginatedReflow) {
      setReflowPage((cur) => Math.max(0, cur - 1));
    }
  };

  // Keyboard arrow navigation on iPad keyboard / MacBook
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        turnNext();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        turnPrev();
      } else if (e.key === 'Escape') {
        if (railOpen) {
          setRailOpen(false);
          setActivePanel('none');
        } else if (hudVisible) {
          setHudVisible(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Tap zones (left 22% prev, right 22% next, center toggle Quiet HUD)
  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (sketchMode) return;
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length > 0) return;

    if (railOpen) {
      setRailOpen(false);
      setActivePanel('none');
      return;
    }

    const target = e.target as HTMLElement;
    if (target.closest('button, input, video, iframe, a, .selection-popup, .lookup-card')) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);

    if ((showOriginalPdf || isPaginatedReflow) && relX < 0.22) {
      turnPrev();
    } else if ((showOriginalPdf || isPaginatedReflow) && relX > 0.78) {
      turnNext();
    } else {
      setHudVisible((v) => !v);
    }
  };

  // Horizontal swipe page turn (disabled when sketching)
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (sketchMode || e.touches.length !== 1) return;
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (sketchMode || !touchStartRef.current || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (Math.abs(dx) > 52 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0) turnNext();
      else turnPrev();
    }
  };

  const handleTextMouseUp = (pIdx: number) => {
    if (sketchMode) return;
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length > 1) {
      setSelectionState({ text: sel, pIdx });
    }
  };

  const currentLogicalPage = showOriginalPdf ? pdfPage : isPaginatedReflow ? reflowPage + 1 : 1;

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'pen' && !sketchMode) setSketchMode(true);
    if (!sketchMode && e.pointerType !== 'pen') return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    drawingRef.current = {
      id: `sk-${Date.now()}`,
      pageNumber: currentLogicalPage,
      color: '#D8522B',
      width: 2.2,
      points: [{ x: ((e.clientX - rect.left) / rect.width) * 100, y: ((e.clientY - rect.top) / rect.height) * 100 }],
    };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    drawingRef.current.points.push({
      x: ((e.clientX - rect.left) / rect.width) * 100,
      y: ((e.clientY - rect.top) / rect.height) * 100,
    });
  };

  const handlePointerUp = () => {
    if (drawingRef.current && drawingRef.current.points.length > 1) {
      onAddSketchStroke(drawingRef.current);
    }
    drawingRef.current = null;
  };

  const toggleVoiceRead = () => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      notify('Browser voice unavailable on this device');
      return;
    }
    if (speaking) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    const utter = new SpeechSynthesisUtterance(item.paragraphs.join(' '));
    utter.rate = prefs.voiceRate;
    utter.lang = prefs.voiceLang === 'hi' ? 'hi-IN' : 'en-IN';
    utter.onend = () => setSpeaking(false);
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utter);
    setSpeaking(true);
  };

  const handleTypoPrefChange = (patch: Partial<ReaderPrefs>) => {
    if (isPdfMaterial && prefs.pdfViewMode === 'original') {
      onUpdatePrefs({ ...patch, pdfViewMode: 'reflow' });
      notify('Switched to Clean Reflow for custom typography (tap Original anytime)');
    } else {
      onUpdatePrefs(patch);
    }
  };

  const matchCount = useMemo(() => {
    if (!inDocQuery.trim()) return 0;
    const re = new RegExp(inDocQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    return item.paragraphs.reduce((acc, p) => acc + (p.match(re)?.length || 0), 0);
  }, [item.paragraphs, inDocQuery]);

  const ytId = item.videoUrl ? extractYouTubeVideoId(item.videoUrl) : null;
  const ytEmbed = ytId ? `https://www.youtube.com/embed/${ytId}` : null;

  const contentBlocks = useMemo(() => {
    if (item.blocks && item.blocks.length > 0) return item.blocks;
    return item.paragraphs.map((text) => ({ type: 'p' as const, text }));
  }, [item.blocks, item.paragraphs]);

  const pageSketches = useMemo(
    () => item.sketches.filter((s) => (s.pageNumber || 1) === currentLogicalPage),
    [item.sketches, currentLogicalPage]
  );

  const totalPagesDisplay = showOriginalPdf && pdfDoc ? pdfDoc.numPages : isPaginatedReflow ? reflowTotalPages : 1;
  const pctDisplay = totalPagesDisplay > 0 ? Math.min(100, Math.round((currentLogicalPage / totalPagesDisplay) * 100)) : item.progress;
  const pageLabel =
    showOriginalPdf && visiblePdfPages.length === 2
      ? `Pages ${visiblePdfPages[0]}–${visiblePdfPages[1]} of ${totalPagesDisplay}`
      : `Page ${currentLogicalPage} of ${totalPagesDisplay}`;

  const paperStyle: React.CSSProperties = {
    fontFamily: `'${prefs.fontFamily}', Georgia, serif`,
    fontSize: `${(17 * prefs.fontSizePct) / 100}px`,
    lineHeight: prefs.lineHeight,
    textAlign: prefs.justify ? 'justify' : 'left',
    filter: `brightness(${prefs.brightness}%)`,
  };

  const pdfMaxH = Math.max(240, stageDims.h - 24);
  const pdfMaxW =
    visiblePdfPages.length === 2
      ? Math.max(160, Math.floor((stageDims.w - 64) / 2))
      : Math.max(220, stageDims.w - 36);

  return (
    <div className={`reader-shell theme-${prefs.theme} ${isPaginatedReflow || showOriginalPdf ? 'locked-viewport' : ''}`}>
      {/* Whisper-quiet top-left exit button (always 1-tap reachable, never intrusive) */}
      <button
        className={`corner-back-btn ${hudVisible ? 'hud-active' : ''}`}
        onClick={onBack}
        title="Back to Folder"
        aria-label="Back to Folder"
      >
        ←
      </button>

      {/* Top-right quiet bookmark ribbon */}
      <button
        className={`bookmark-ribbon ${item.bookmarked ? 'active' : ''}`}
        onClick={onToggleBookmark}
        title="Toggle Bookmark"
        aria-label="Toggle Bookmark"
      >
        {item.bookmarked ? '🔖' : '▯'}
      </button>

      {/* Center-Tap Quiet Top HUD */}
      {hudVisible && (
        <div className="reader-hud-top" onClick={(e) => e.stopPropagation()}>
          <div className="hud-left">
            <button className="hud-btn" onClick={onBack}>← Back</button>
            <span className="type-pill">{item.materialType}</span>
            <span className="hud-title">{item.title}</span>
          </div>
          <div className="hud-right">
            {isPdfMaterial && (
              <div className="hud-seg">
                <button
                  className={prefs.pdfViewMode === 'original' ? 'active' : ''}
                  onClick={() => onUpdatePrefs({ pdfViewMode: 'original' })}
                >
                  Original
                </button>
                <button
                  className={prefs.pdfViewMode === 'reflow' ? 'active' : ''}
                  onClick={() => onUpdatePrefs({ pdfViewMode: 'reflow' })}
                >
                  Reflow
                </button>
              </div>
            )}
            <button className="hud-btn" onClick={() => { setRailOpen(true); setActivePanel('aa'); setHudVisible(false); }}>
              Aa
            </button>
            <button className="hud-btn" onClick={onOpenExport}>↗ Export</button>
          </div>
        </div>
      )}

      {/* Main Reader Stage */}
      <div
        ref={stageRef}
        className={`reader-stage ${showOriginalPdf ? 'pdf-stage' : isPaginatedReflow ? 'paginated-stage' : 'scroll-stage'}`}
        onClick={handleStageClick}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        {showOriginalPdf ? (
          pdfDoc ? (
            <div className={`pdf-spread-wrap ${visiblePdfPages.length === 2 ? 'duplex' : 'single'}`}>
              {visiblePdfPages.map((pNum) => (
                <PdfPageCanvas
                  key={`${item.id}-p-${pNum}`}
                  pdfDoc={pdfDoc}
                  pageNumber={pNum}
                  maxWidth={pdfMaxW}
                  maxHeight={pdfMaxH}
                  theme={prefs.theme}
                  brightness={prefs.brightness}
                  highlightQuery={inDocQuery}
                  onTextSelect={(txt, pageNum) => setSelectionState({ text: txt, pIdx: 0, pageNum })}
                />
              ))}
            </div>
          ) : (
            <div className="pdf-loading">Rendering original document pages…</div>
          )
        ) : isPaginatedReflow ? (
          <div
            className="paginated-clip"
            style={{
              width: `${reflowViewportW}px`,
              height: `${Math.max(200, stageDims.h - 24)}px`,
            }}
          >
            <div
              ref={reflowContentRef}
              className="paginated-columns"
              style={{
                ...paperStyle,
                height: '100%',
                columnWidth: `${reflowColW}px`,
                columnGap: `${reflowColGap}px`,
                transform: `translate3d(-${reflowPage * reflowStride}px, 0, 0)`,
              }}
            >
              <header className="doc-header">
                <div className="doc-kicker">
                  {item.materialType} · {item.tags.join(' · ')}
                </div>
                <h2 className="doc-title">{item.title}</h2>
                <div className="doc-author">{item.author}</div>
              </header>

              {contentBlocks.map((blk, idx) => {
                if (blk.type === 'hr') return <hr key={idx} className="doc-hr" />;
                if (blk.type === 'img' && blk.src) {
                  return <img key={idx} src={blk.src} alt={blk.alt || ''} className="doc-inline-img" />;
                }
                const txt = blk.text || '';
                const hl = item.highlights.find((h) => h.paragraphIndex === idx);
                const hasHit = inDocQuery.trim() && txt.toLowerCase().includes(inDocQuery.toLowerCase());
                const cls = `doc-block doc-${blk.type} ${hl ? `hl-${hl.color}` : ''} ${hasHit ? 'search-hit-p' : ''}`;
                return (
                  <div
                    key={idx}
                    className={cls}
                    onMouseUp={() => handleTextMouseUp(idx)}
                    onTouchEnd={() => handleTextMouseUp(idx)}
                  >
                    {blk.type === 'li' ? `• ${txt}` : txt}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="reader-scroll-inner" style={{ paddingInline: `${padX}px` }}>
            <div className={`reader-flow ${useTwoCol ? 'two-col' : 'one-col'}`} style={paperStyle}>
              <header className="doc-header">
                <div className="doc-kicker">
                  {item.materialType} · {item.tags.join(' · ')}
                </div>
                <h2 className="doc-title">{item.title}</h2>
                <div className="doc-author">{item.author}</div>
              </header>

              {item.kind === 'video' && (
                <div className="media-stage">
                  {localMediaUrl ? (
                    <video src={localMediaUrl} controls className="media-video" />
                  ) : ytEmbed ? (
                    <iframe
                      src={ytEmbed}
                      title={item.title}
                      className="media-iframe"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  ) : null}
                  {item.materialType === 'YT' && (
                    <div className="yt-offline-bar">
                      <span>{localMediaUrl ? '✓ Offline .MP4 attached to this YouTube Material' : 'Online stream — want offline flight playback?'}</span>
                      <input
                        ref={videoAttachRef}
                        type="file"
                        accept="video/mp4,video/webm,video/quicktime"
                        style={{ display: 'none' }}
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (f) {
                            await onAttachOfflineVideo(f);
                            notify('Offline video attached to this material');
                          }
                          e.target.value = '';
                        }}
                      />
                      <button type="button" className="mini-link" onClick={() => videoAttachRef.current?.click()}>
                        {localMediaUrl ? 'Replace .MP4' : '+ Attach Offline .MP4'}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {item.kind === 'image' && (localMediaUrl || item.coverDataUrl) && (
                <div className="media-stage">
                  <img src={localMediaUrl || item.coverDataUrl} alt={item.title} className="media-image" />
                </div>
              )}

              {item.kind === 'package' && item.packageFiles && (
                <div className="package-box">
                  <div className="section-kicker">PACKAGE CONTENTS ({item.packageFiles.length} FILES)</div>
                  {item.packageFiles.map((f) => (
                    <div key={f.name} className="pkg-file-row">
                      <span>{f.name}</span>
                      <span className="mono-chip">{f.kind} · {f.size}</span>
                    </div>
                  ))}
                </div>
              )}

              {contentBlocks.map((blk, idx) => {
                if (blk.type === 'hr') return <hr key={idx} className="doc-hr" />;
                if (blk.type === 'img' && blk.src) {
                  return <img key={idx} src={blk.src} alt={blk.alt || ''} className="doc-inline-img" />;
                }
                const txt = blk.text || '';
                const hl = item.highlights.find((h) => h.paragraphIndex === idx);
                const hasHit = inDocQuery.trim() && txt.toLowerCase().includes(inDocQuery.toLowerCase());
                const cls = `doc-block doc-${blk.type} ${hl ? `hl-${hl.color}` : ''} ${hasHit ? 'search-hit-p' : ''}`;
                return (
                  <div
                    key={idx}
                    className={cls}
                    onMouseUp={() => handleTextMouseUp(idx)}
                    onTouchEnd={() => handleTextMouseUp(idx)}
                  >
                    {blk.type === 'li' ? `• ${txt}` : txt}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* YantraSketch SVG ink overlay anchored per page */}
        <svg
          ref={svgRef}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className={`sketch-overlay ${sketchMode ? 'drawing' : ''}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
        >
          {pageSketches.map((st) => (
            <polyline
              key={st.id}
              fill="none"
              stroke={st.color}
              strokeWidth={0.45}
              strokeLinecap="round"
              strokeLinejoin="round"
              points={st.points.map((pt) => `${pt.x},${pt.y}`).join(' ')}
            />
          ))}
        </svg>
      </div>

      {/* Dedicated Safe-Area Bottom Telemetry / Scrubber Bar (Never overlaps text!) */}
      <footer className={`reader-telemetry-bar ${hudVisible ? 'hud-scrubber' : ''}`}>
        {hudVisible && (showOriginalPdf || isPaginatedReflow) && totalPagesDisplay > 1 ? (
          <div className="scrubber-wrap" onClick={(e) => e.stopPropagation()}>
            <button className="hud-btn" onClick={turnPrev}>‹</button>
            <input
              type="range"
              min={1}
              max={totalPagesDisplay}
              value={currentLogicalPage}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (showOriginalPdf) setPdfPage(v);
                else setReflowPage(Math.max(0, v - 1));
              }}
              className="page-scrubber"
            />
            <button className="hud-btn" onClick={turnNext}>›</button>
            <span className="scrubber-label">{pageLabel}</span>
          </div>
        ) : (
          <>
            <span>{showOriginalPdf || isPaginatedReflow ? pageLabel : `${item.paragraphs.length} passages`}</span>
            <span>{sketchMode ? '✎ SKETCHING · ' : ''}{pctDisplay}%</span>
          </>
        )}
      </footer>

      {/* Two-Row Word Selection Popup Bar */}
      {selectionState && (
        <div className="selection-popup" onClick={(e) => e.stopPropagation()}>
          <div className="sel-row">
            {HL_COLORS.map((c) => (
              <button
                key={c.key}
                className="color-dot"
                style={{ background: c.hex }}
                title={`Highlight ${c.key}`}
                onClick={() => {
                  onAddHighlight(selectionState.pIdx, selectionState.text, c.key, undefined, selectionState.pageNum || currentLogicalPage);
                  setSelectionState(null);
                  notify('Highlighted to vault');
                }}
              />
            ))}
            <button
              className="sel-btn"
              onClick={() => {
                const note = window.prompt('Add margin note:');
                onAddHighlight(selectionState.pIdx, selectionState.text, 'amber', note || undefined, selectionState.pageNum || currentLogicalPage);
                setSelectionState(null);
                notify('Margin note saved');
              }}
            >
              🗒 Note
            </button>
            <button
              className="sel-btn accent"
              onClick={() => {
                onGraftToMandala(selectionState.text);
                setSelectionState(null);
                notify('Grafted to Mandala');
              }}
            >
              ✦ Graft
            </button>
          </div>
          <div className="sel-row secondary">
            <button
              className="sel-btn"
              onClick={() => {
                navigator.clipboard?.writeText(`“${selectionState.text}” — ${item.title}`);
                setSelectionState(null);
                notify('Copied with citation');
              }}
            >
              Copy
            </button>
            <button
              className="sel-btn"
              onClick={async () => {
                const term = selectionState.text.slice(0, 64);
                const ctx = item.paragraphs[selectionState.pIdx] || selectionState.text;
                setSelectionState(null);
                setInfoCard({ title: `Lookup · ${term}`, body: 'Looking up in context…', loading: true });
                try {
                  const ans = await lookupTermWithAI(term, ctx, keyVault);
                  setInfoCard({ title: `Lookup · ${term}`, body: ans });
                } catch (err) {
                  setInfoCard({ title: `Lookup · ${term}`, body: err instanceof Error ? err.message : 'Lookup unavailable.' });
                }
              }}
            >
              Lookup
            </button>
            <button
              className="sel-btn"
              onClick={() => {
                setInDocQuery(selectionState.text.slice(0, 32));
                setRailOpen(true);
                setActivePanel('search');
                setSelectionState(null);
              }}
            >
              Search
            </button>
            <button
              className="sel-btn"
              onClick={async () => {
                const text = selectionState.text;
                const target = prefs.voiceLang === 'hi' ? 'hi' : 'en';
                setSelectionState(null);
                setInfoCard({ title: `Translate (${target.toUpperCase()})`, body: 'Translating…', loading: true });
                try {
                  const ans = await translateTextWithAI(text, target, keyVault);
                  setInfoCard({ title: `Translate (${target.toUpperCase()})`, body: ans });
                } catch (err) {
                  setInfoCard({ title: 'Translate', body: err instanceof Error ? err.message : 'Translation unavailable.' });
                }
              }}
            >
              Translate
            </button>
          </div>
        </div>
      )}

      {/* Lookup / Translate Info Popover */}
      {infoCard && (
        <div className="lookup-card" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>{infoCard.title}</strong>
            <button className="icon-btn" onClick={() => setInfoCard(null)}>✕</button>
          </div>
          <p className="modal-desc" style={{ color: '#e8e2d7', margin: 0 }}>{infoCard.body}</p>
        </div>
      )}

      {/* Hidden Right-Edge Micro-Arrow */}
      <button
        className="edge-arrow"
        onClick={(e) => {
          e.stopPropagation();
          setRailOpen((prev) => !prev);
          if (railOpen) setActivePanel('none');
        }}
        aria-label="Toggle reader sidebar"
        title="Reader tools"
      >
        {railOpen ? '›' : '‹'}
      </button>

      {/* Slide-Over Utility Rail */}
      {railOpen && (
        <aside className="floating-rail" onClick={(e) => e.stopPropagation()}>
          <button className="rail-btn" onClick={onBack} title="Back to Folder">←</button>
          <button
            className={`rail-btn ${activePanel === 'aa' ? 'active' : ''}`}
            onClick={() => setActivePanel(activePanel === 'aa' ? 'none' : 'aa')}
            title="Text & Lighting"
          >
            Aa
          </button>
          <button
            className={`rail-btn ${sketchMode ? 'active' : ''}`}
            onClick={() => setSketchMode((v) => !v)}
            title="YantraSketch Stylus Mode"
          >
            ✎
          </button>
          <button
            className={`rail-btn ${activePanel === 'notes' ? 'active' : ''}`}
            onClick={() => setActivePanel(activePanel === 'notes' ? 'none' : 'notes')}
            title="Highlights & Notes"
          >
            🗒
          </button>
          <button
            className={`rail-btn ${activePanel === 'voice' || speaking ? 'active' : ''}`}
            onClick={() => setActivePanel(activePanel === 'voice' ? 'none' : 'voice')}
            title="Voice Narration"
          >
            🎧
          </button>
          <button
            className={`rail-btn ${activePanel === 'search' ? 'active' : ''}`}
            onClick={() => setActivePanel(activePanel === 'search' ? 'none' : 'search')}
            title="Search in Material"
          >
            ⌕
          </button>
          <button
            className={`rail-btn ${activePanel === 'tags' ? 'active' : ''}`}
            onClick={() => setActivePanel(activePanel === 'tags' ? 'none' : 'tags')}
            title="Tags & AI Cover"
          >
            🏷
          </button>
          <button className="rail-btn" onClick={onOpenExport} title="Export / Combine">
            ↗
          </button>
        </aside>
      )}

      {/* Aa Text & Lighting Popover */}
      {railOpen && activePanel === 'aa' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          {isPdfMaterial && (
            <div className="stepper-row" style={{ marginBottom: 10 }}>
              {(['original', 'reflow'] as PdfViewMode[]).map((m) => (
                <button
                  key={m}
                  className={prefs.pdfViewMode === m ? 'active' : ''}
                  onClick={() => onUpdatePrefs({ pdfViewMode: m })}
                >
                  {m === 'original' ? 'Original Page' : 'Clean Reflow'}
                </button>
              ))}
            </div>
          )}

          <div className="aa-tabs">
            <button className={aaTab === 'text' ? 'active' : ''} onClick={() => setAaTab('text')}>Text</button>
            <button className={aaTab === 'lighting' ? 'active' : ''} onClick={() => setAaTab('lighting')}>Lighting</button>
          </div>

          {aaTab === 'text' ? (
            <div className="aa-body">
              <div className="font-circles">
                {(['EB Garamond', 'Literata', 'Merriweather', 'Inter'] as FontFamilyKey[]).map((f) => (
                  <button
                    key={f}
                    className={`font-circle ${prefs.fontFamily === f ? 'active' : ''}`}
                    style={{ fontFamily: `'${f}', serif` }}
                    onClick={() => handleTypoPrefChange({ fontFamily: f })}
                  >
                    <span>A</span>
                    <small>{f.split(' ')[0]}</small>
                  </button>
                ))}
              </div>
              <div className="stepper-row">
                <button onClick={() => handleTypoPrefChange({ fontSizePct: Math.max(85, prefs.fontSizePct - 10) })}>t</button>
                <span>{prefs.fontSizePct}%</span>
                <button onClick={() => handleTypoPrefChange({ fontSizePct: Math.min(180, prefs.fontSizePct + 10) })}>T</button>
              </div>
              <div className="stepper-row">
                <button onClick={() => handleTypoPrefChange({ lineHeight: Math.max(1.3, Number((prefs.lineHeight - 0.1).toFixed(2))) })}>≡−</button>
                <span>Line {prefs.lineHeight.toFixed(1)}</span>
                <button onClick={() => handleTypoPrefChange({ lineHeight: Math.min(2.2, Number((prefs.lineHeight + 0.1).toFixed(2))) })}>≡+</button>
              </div>
              <div className="stepper-row">
                <button onClick={() => handleTypoPrefChange({ justify: true })} className={prefs.justify ? 'active' : ''}>Justify</button>
                <button onClick={() => handleTypoPrefChange({ justify: false })} className={!prefs.justify ? 'active' : ''}>Left</button>
              </div>
              <div className="stepper-row">
                {(['auto', '2-page', '1-page'] as PageLayoutMode[]).map((m) => (
                  <button key={m} className={prefs.layout === m ? 'active' : ''} onClick={() => onUpdatePrefs({ layout: m })}>
                    {m === 'auto' ? 'Auto' : m === '2-page' ? '2 Pages' : '1 Page'}
                  </button>
                ))}
              </div>
              {!showOriginalPdf && (
                <div className="stepper-row">
                  {(['paginated', 'scroll'] as ReadingFlowMode[]).map((fl) => (
                    <button key={fl} className={prefs.readingFlow === fl ? 'active' : ''} onClick={() => onUpdatePrefs({ readingFlow: fl })}>
                      {fl === 'paginated' ? 'Page Flip' : 'Scroll'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="aa-body">
              <div className="swatch-row">
                {(['white', 'ivory', 'sepia', 'dark'] as PaperTheme[]).map((t) => (
                  <button
                    key={t}
                    className={`paper-swatch sw-${t} ${prefs.theme === t ? 'active' : ''}`}
                    onClick={() => onUpdatePrefs({ theme: t })}
                  >
                    {t === 'white' && showOriginalPdf ? 'Original' : t}
                  </button>
                ))}
              </div>
              <label className="slider-label">
                <span>Brightness ({prefs.brightness}%)</span>
                <input
                  type="range"
                  min={60}
                  max={110}
                  value={prefs.brightness}
                  onChange={(e) => onUpdatePrefs({ brightness: Number(e.target.value) })}
                />
              </label>
            </div>
          )}
        </div>
      )}

      {/* Highlights & Notes Popover */}
      {railOpen && activePanel === 'notes' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Highlights &amp; Sketches</strong>
            {pageSketches.length > 0 && (
              <button className="text-btn" onClick={() => onClearSketches(currentLogicalPage)}>Clear Page Ink</button>
            )}
          </div>
          {item.highlights.length === 0 ? (
            <p className="modal-desc" style={{ color: '#c8c2b8' }}>
              Select any text on the page to highlight, add a margin note, or graft to Mandala.
            </p>
          ) : (
            <div className="notes-list">
              {item.highlights.map((h) => (
                <div key={h.id} className="note-item">
                  <div className="note-quote">“{h.quote}”</div>
                  {h.note && <div className="note-comment">{h.note}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Voice Popover */}
      {railOpen && activePanel === 'voice' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Multilingual Voice</strong>
          </div>
          <div className="aa-body">
            <button className="primary-btn" onClick={toggleVoiceRead}>
              {speaking ? '■ Stop Narration' : '▶ Listen Aloud'}
            </button>
            <div className="stepper-row">
              {(['source', 'en', 'hi'] as const).map((lang) => (
                <button
                  key={lang}
                  className={prefs.voiceLang === lang ? 'active' : ''}
                  onClick={() => onUpdatePrefs({ voiceLang: lang })}
                >
                  {lang === 'source' ? 'Source' : lang === 'en' ? 'English' : 'Hindi'}
                </button>
              ))}
            </div>
            <label className="slider-label">
              <span>Pace ({prefs.voiceRate.toFixed(1)}x)</span>
              <input
                type="range"
                min={0.8}
                max={1.5}
                step={0.1}
                value={prefs.voiceRate}
                onChange={(e) => onUpdatePrefs({ voiceRate: Number(e.target.value) })}
              />
            </label>
          </div>
        </div>
      )}

      {/* Search Popover */}
      {railOpen && activePanel === 'search' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Search In Material</strong>
          </div>
          <input
            type="search"
            className="search-input"
            value={inDocQuery}
            onChange={(e) => setInDocQuery(e.target.value)}
            placeholder="Find words in material…"
            autoFocus
          />
          <p className="modal-desc" style={{ color: '#c8c2b8' }}>
            {inDocQuery.trim() ? `${matchCount} passage match(es) highlighted.` : 'Type to locate passages.'}
          </p>
        </div>
      )}

      {/* Tags & OpenRouter Cover Popover */}
      {railOpen && activePanel === 'tags' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Tags &amp; Cover</strong>
          </div>
          <div className="aa-body">
            <input
              className="search-input"
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              placeholder="Comma-separated tags…"
            />
            <button
              className="primary-btn"
              onClick={() => {
                const parsed = tagDraft.split(',').map((t) => t.trim()).filter(Boolean);
                if (parsed.length > 0) {
                  onUpdateTags(parsed);
                  notify('Tags updated');
                }
              }}
            >
              Save Tags
            </button>
            <button
              className="pill"
              disabled={aiBusy}
              onClick={async () => {
                setAiBusy(true);
                await onAutoTag();
                setAiBusy(false);
              }}
            >
              {aiBusy ? 'Asking OpenRouter…' : '✦ Suggest Tags (OpenRouter)'}
            </button>
            <button
              className="pill"
              disabled={aiBusy}
              onClick={async () => {
                setAiBusy(true);
                await onGenerateCover();
                setAiBusy(false);
              }}
            >
              {aiBusy ? 'Generating Cover…' : '✦ Generate AI Cover'}
            </button>
          </div>
        </div>
      )}

      {toast && <div className="toast-pill">{toast}</div>}
    </div>
  );
};
