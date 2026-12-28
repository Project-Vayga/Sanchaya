import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type {
  FontFamilyKey,
  HighlightColor,
  HighlightRect,
  KoshCatalog,
  KoshPrefs,
  KoshRuntimeSession,
  PageLayoutMode,
  PaperTheme,
  PdfFitMode,
  PdfViewMode,
  ReaderPrefs,
  ReadingFlowMode,
  SanchayaItem,
  SketchStroke,
} from '../types/sanchaya';
import { loadFileBlob } from '../lib/storage';
import { koshLookupTerm, koshTranslatePassage } from '../lib/koshRouter';
import { extractYouTubeVideoId } from '../lib/importer';
import { PdfPageCanvas, type PdfDocHandle } from './PdfPageCanvas';

interface ReaderScreenProps {
  item: SanchayaItem;
  prefs: ReaderPrefs;
  catalog: KoshCatalog;
  koshPrefs: KoshPrefs;
  koshSession: KoshRuntimeSession;
  isLandscapeTablet: boolean;
  onUpdatePrefs: (patch: Partial<ReaderPrefs>) => void;
  onUpdateProgress: (page: number, totalPages: number) => void;
  onBack: () => void;
  onToggleBookmark: () => void;
  onAddHighlight: (paragraphIndex: number, quote: string, color: HighlightColor, note?: string, pageNumber?: number, rects?: HighlightRect[]) => void;
  onAddNote: (text: string, pageNumber?: number) => void;
  onDeleteNote: (noteId: string) => void;
  onAddSketchStroke: (stroke: SketchStroke) => void;
  onUndoSketch: (pageNumber?: number) => void;
  onEraseSketch: (strokeId: string) => void;
  onClearSketches: (pageNumber?: number) => void;
  onGraftToMandala: (quote: string) => void;
  onUpdateTags: (tags: string[]) => void;
  onAutoTag: () => Promise<void>;
  onGenerateSvgCover: () => Promise<void>;
  onAttachOfflineVideo: (file: File) => Promise<void>;
  onOpenEditMaterial: () => void;
  onOpenFormatter: () => void;
  onOpenExport: () => void;
  onOpenKosh: () => void;
}

const HL_COLORS: Array<{ key: HighlightColor; hex: string }> = [
  { key: 'amber', hex: '#E8B84B' },
  { key: 'sage', hex: '#88A47C' },
  { key: 'indigo', hex: '#6C84B8' },
  { key: 'terracotta', hex: '#D8522B' },
];

interface CurlState {
  active: boolean;
  dir: 'next' | 'prev';
  progress: number; // 0 (flat) -> 1 (fully turned)
  animating: boolean;
}

export const ReaderScreen: React.FC<ReaderScreenProps> = ({
  item,
  prefs,
  catalog,
  koshPrefs,
  koshSession,
  isLandscapeTablet,
  onUpdatePrefs,
  onUpdateProgress,
  onBack,
  onToggleBookmark,
  onAddHighlight,
  onAddNote,
  onDeleteNote,
  onAddSketchStroke,
  onUndoSketch,
  onEraseSketch,
  onClearSketches,
  onGraftToMandala,
  onUpdateTags,
  onAutoTag,
  onGenerateSvgCover,
  onAttachOfflineVideo,
  onOpenEditMaterial,
  onOpenFormatter,
  onOpenExport,
  onOpenKosh,
}) => {
  const [hudVisible, setHudVisible] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [activePanel, setActivePanel] = useState<'none' | 'aa' | 'notes' | 'voice' | 'search' | 'tags'>('none');
  const [aaTab, setAaTab] = useState<'text' | 'lighting'>('text');
  const [sketchMode, setSketchMode] = useState(false);
  const [markupTool, setMarkupTool] = useState<'pen' | 'highlighter' | 'eraser'>('pen');
  const [markupColor, setMarkupColor] = useState<string>('#D8522B');
  const [markupSize, setMarkupSize] = useState<'fine' | 'med' | 'broad'>('med');
  const [liveStroke, setLiveStroke] = useState<SketchStroke | null>(null);
  const [notesTab, setNotesTab] = useState<'notes' | 'highlights' | 'sketches'>('notes');
  const [noteDraft, setNoteDraft] = useState('');
  const [noteAttachPage, setNoteAttachPage] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [inDocQuery, setInDocQuery] = useState('');
  const [selectionState, setSelectionState] = useState<{ text: string; pIdx: number; pageNum?: number; rects?: HighlightRect[] } | null>(null);
  const [infoCard, setInfoCard] = useState<{ title: string; body: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [tagDraft, setTagDraft] = useState(item.tags.join(', '));
  const [aiBusy, setAiBusy] = useState(false);

  // Media & PDF state
  const [localMediaUrl, setLocalMediaUrl] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PdfDocHandle | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfPage, setPdfPage] = useState<number>(Math.max(1, item.lastPage || 1));
  const [pdfZoom, setPdfZoom] = useState<number>(1.0);

  // Reflow pagination state
  const [reflowPage, setReflowPage] = useState<number>(0);
  const [reflowTotalPages, setReflowTotalPages] = useState<number>(1);
  const [stageDims, setStageDims] = useState<{ w: number; h: number }>({ w: 800, h: 640 });

  // Apple Books-style interactive Page Curl state
  const [curl, setCurl] = useState<CurlState>({ active: false, dir: 'next', progress: 0, animating: false });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const pdfScrollRef = useRef<HTMLDivElement | null>(null);
  const reflowContentRef = useRef<HTMLDivElement | null>(null);
  const drawingRef = useRef<SketchStroke | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const videoAttachRef = useRef<HTMLInputElement | null>(null);
  const lastTapAtRef = useRef<number>(0);
  const curlRafRef = useRef<number>(0);

  // Gesture tracking (strict separation between vertical scroll, horizontal Apple Page Curl, and pinch zoom)
  const gestureRef = useRef<{
    startX: number;
    startY: number;
    mode: 'idle' | 'curl' | 'scroll' | 'pinch';
    pinchStartDist: number;
    pinchStartZoom: number;
    curlDir: 'next' | 'prev';
    curlProgress: number;
  }>({
    startX: 0,
    startY: 0,
    mode: 'idle',
    pinchStartDist: 0,
    pinchStartZoom: 1,
    curlDir: 'next',
    curlProgress: 0,
  });

  const isPdfMaterial = item.materialType === 'PDF' && Boolean(item.hasLocalBlob);
  const showOriginalPdf = isPdfMaterial && prefs.pdfViewMode === 'original' && !pdfError;
  const isMediaOnly = item.kind === 'video' || item.kind === 'image';
  // Device-aware default: Pixel Fold (cover & unfolded) = 1-page, iPad Portrait = 1-page, iPad Landscape = 2-page!
  const useTwoCol = !isMediaOnly && (prefs.layout === '2-page' || (prefs.layout === 'auto' && isLandscapeTablet));
  const isPaginatedReflow = !showOriginalPdf && !isMediaOnly && prefs.readingFlow === 'paginated';
  const curlEnabled = showOriginalPdf || isPaginatedReflow;

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2400);
  };

  useEffect(() => {
    setTagDraft(item.tags.join(', '));
    setPdfZoom(1.0);
  }, [item.id, item.tags]);

  useEffect(() => {
    return () => {
      if (curlRafRef.current) window.cancelAnimationFrame(curlRafRef.current);
    };
  }, []);

  // Measure reader stage cleanly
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

  // Load PDF document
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
          const doc = await pdfjsLib.getDocument({ data }).promise;
          if (!active) {
            doc.destroy();
            return;
          }
          loadedDoc = doc;
          setPdfDoc(doc);
          setPdfPage(Math.min(Math.max(1, item.lastPage || 1), doc.numPages));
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

  // Reflow horizontal column metrics
  const padX = Math.max(20, Math.round(38 * prefs.marginScale));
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
    item.blocks,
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

  const computeNextPdfPage = (cur: number): number => {
    if (!pdfDoc) return cur;
    if (!useTwoCol) return Math.min(pdfDoc.numPages, cur + 1);
    if (cur <= 1) return Math.min(pdfDoc.numPages, 2);
    const left = cur % 2 === 0 ? cur : cur - 1;
    return Math.min(pdfDoc.numPages, left + 2);
  };

  const computePrevPdfPage = (cur: number): number => {
    if (!pdfDoc) return cur;
    if (!useTwoCol) return Math.max(1, cur - 1);
    if (cur <= 1) return 1;
    const left = cur % 2 === 0 ? cur : cur - 1;
    return left <= 2 ? 1 : left - 2;
  };

  const canTurn = (dir: 'next' | 'prev'): boolean => {
    if (showOriginalPdf && pdfDoc) {
      return dir === 'next' ? computeNextPdfPage(pdfPage) !== pdfPage : computePrevPdfPage(pdfPage) !== pdfPage;
    }
    if (isPaginatedReflow) {
      return dir === 'next' ? reflowPage < reflowTotalPages - 1 : reflowPage > 0;
    }
    return false;
  };

  const commitPageStep = (dir: 'next' | 'prev') => {
    if (showOriginalPdf && pdfDoc) {
      setPdfPage((cur) => (dir === 'next' ? computeNextPdfPage(cur) : computePrevPdfPage(cur)));
      if (pdfScrollRef.current) pdfScrollRef.current.scrollTop = 0;
    } else if (isPaginatedReflow) {
      setReflowPage((cur) => (dir === 'next' ? Math.min(reflowTotalPages - 1, cur + 1) : Math.max(0, cur - 1)));
    }
  };

  // Smooth Apple Books-style animated curl (used for edge taps, keyboard arrows, and drag completion)
  const animateCurl = (dir: 'next' | 'prev', fromProgress: number, toProgress: number, commitOnDone: boolean) => {
    if (curlRafRef.current) window.cancelAnimationFrame(curlRafRef.current);
    const start = performance.now();
    const duration = Math.max(150, Math.round(Math.abs(toProgress - fromProgress) * 330));

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      // Smooth cubic ease-out
      const eased = 1 - Math.pow(1 - t, 3);
      const val = fromProgress + (toProgress - fromProgress) * eased;
      setCurl({ active: true, dir, progress: val, animating: true });
      if (t < 1) {
        curlRafRef.current = window.requestAnimationFrame(tick);
      } else {
        if (commitOnDone) commitPageStep(dir);
        setCurl({ active: false, dir, progress: 0, animating: false });
      }
    };
    curlRafRef.current = window.requestAnimationFrame(tick);
  };

  const triggerCurlTurn = (dir: 'next' | 'prev') => {
    if (!canTurn(dir) || curl.animating) return;
    setHudVisible(false);
    setSelectionState(null);
    animateCurl(dir, 0.04, 1, true);
  };

  // Keyboard arrows
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        triggerCurlTurn('next');
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        triggerCurlTurn('prev');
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

  // Compute visible PDF spread pages: Cover (1) solo, then [2,3], [4,5]...
  const getSpreadFor = (p: number): number[] => {
    if (!pdfDoc) return [1];
    const total = pdfDoc.numPages;
    if (!useTwoCol) return [Math.min(Math.max(1, p), total)];
    if (p <= 1) return [1];
    const left = p % 2 === 0 ? p : p - 1;
    const right = left + 1;
    return right <= total ? [left, right] : [left];
  };

  const visiblePdfPages = useMemo(() => getSpreadFor(pdfPage), [pdfDoc, pdfPage, useTwoCol]);
  const targetCurlPdfPages = useMemo(() => {
    if (!curl.active || !pdfDoc) return [];
    const targetP = curl.dir === 'next' ? computeNextPdfPage(pdfPage) : computePrevPdfPage(pdfPage);
    return getSpreadFor(targetP);
  }, [curl.active, curl.dir, pdfDoc, pdfPage, useTwoCol]);

  // Tap zones + double-tap smart PDF zoom
  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (sketchMode || curl.active) return;
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length > 0) return;

    if (railOpen) {
      setRailOpen(false);
      setActivePanel('none');
      return;
    }

    const target = e.target as HTMLElement;
    if (target.closest('button, input, video, iframe, a, .selection-popup, .lookup-card')) return;

    const now = Date.now();
    if (showOriginalPdf && now - lastTapAtRef.current < 300) {
      lastTapAtRef.current = 0;
      setPdfZoom((z) => (z > 1.1 ? 1.0 : 1.65));
      return;
    }
    lastTapAtRef.current = now;

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);

    if (curlEnabled && pdfZoom <= 1.05 && relX < 0.2) {
      triggerCurlTurn('prev');
    } else if (curlEnabled && pdfZoom <= 1.05 && relX > 0.8) {
      triggerCurlTurn('next');
    } else {
      setHudVisible((v) => !v);
    }
  };

  // Interactive Apple Books Page Curl + Pinch-to-Zoom Touch Handlers
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (sketchMode) return;
    if (e.touches.length === 2 && showOriginalPdf) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      gestureRef.current = {
        startX: 0,
        startY: 0,
        mode: 'pinch',
        pinchStartDist: Math.max(10, dist),
        pinchStartZoom: pdfZoom,
        curlDir: 'next',
        curlProgress: 0,
      };
      return;
    }

    if (e.touches.length === 1 && curlEnabled) {
      gestureRef.current = {
        startX: e.touches[0].clientX,
        startY: e.touches[0].clientY,
        mode: 'idle',
        pinchStartDist: 0,
        pinchStartZoom: pdfZoom,
        curlDir: 'next',
        curlProgress: 0,
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (sketchMode) return;
    const g = gestureRef.current;

    if (g.mode === 'pinch' && e.touches.length === 2 && showOriginalPdf) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const ratio = dist / Math.max(10, g.pinchStartDist);
      setPdfZoom(Math.min(2.6, Math.max(1.0, Number((g.pinchStartZoom * ratio).toFixed(2)))));
      return;
    }

    if (e.touches.length !== 1 || !curlEnabled || pdfZoom > 1.08) return;
    const dx = e.touches[0].clientX - g.startX;
    const dy = e.touches[0].clientY - g.startY;

    if (g.mode === 'idle') {
      if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) {
        g.mode = 'scroll';
        return;
      }
      if (Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        const dir: 'next' | 'prev' = dx < 0 ? 'next' : 'prev';
        if (!canTurn(dir)) {
          g.mode = 'scroll';
          return;
        }
        g.mode = 'curl';
        g.curlDir = dir;
        setHudVisible(false);
        setSelectionState(null);
      }
    }

    if (g.mode === 'curl') {
      const span = Math.max(200, stageDims.w * 0.72);
      const raw = g.curlDir === 'next' ? -dx / span : dx / span;
      const clamped = Math.min(0.98, Math.max(0.02, raw));
      g.curlProgress = clamped;
      setCurl({ active: true, dir: g.curlDir, progress: clamped, animating: false });
    }
  };

  const handleTouchEnd = () => {
    const g = gestureRef.current;
    if (g.mode === 'curl') {
      const commit = g.curlProgress >= 0.24;
      animateCurl(g.curlDir, g.curlProgress, commit ? 1 : 0, commit);
    }
    g.mode = 'idle';
  };

  const handleTextMouseUp = (pIdx: number) => {
    if (sketchMode) return;
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length > 1) setSelectionState({ text: sel, pIdx });
  };

  const currentLogicalPage = showOriginalPdf ? pdfPage : isPaginatedReflow ? reflowPage + 1 : 1;

  const eraseNearPoint = (px: number, py: number) => {
    for (const st of pageSketches) {
      if (st.points.some((pt) => Math.hypot(pt.x - px, pt.y - py) < 3.6)) {
        onEraseSketch(st.id);
        return;
      }
    }
  };

  // Clear native OS text selection immediately when entering Pen/Highlighter markup mode
  useEffect(() => {
    if (sketchMode) {
      setSelectionState(null);
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // Ignore
      }
    }
  }, [sketchMode]);

  // Mobile-proof selectionchange listener (Android Chrome & iPad Safari long-press + handle drags)
  useEffect(() => {
    if (sketchMode) return;
    let timer: number | undefined;

    const readSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        return;
      }
      const txt = sel.toString().trim();
      if (txt.length < 2) return;

      const stage = stageRef.current;
      const anchorNode = sel.anchorNode;
      if (!stage || !anchorNode || !stage.contains(anchorNode)) return;

      const anchorEl = anchorNode.nodeType === 1 ? (anchorNode as HTMLElement) : anchorNode.parentElement;
      const pdfFrame = anchorEl?.closest('.pdf-page-frame') as HTMLElement | null;

      if (pdfFrame) {
        const pageAttr = Number(pdfFrame.getAttribute('data-pdf-page') || currentLogicalPage);
        const frameRect = pdfFrame.getBoundingClientRect();
        const range = sel.getRangeAt(0);
        const clientRects = Array.from(range.getClientRects());
        const rects: HighlightRect[] = [];
        for (const cr of clientRects) {
          if (cr.width < 2 || cr.height < 2) continue;
          const x = ((cr.left - frameRect.left) / Math.max(1, frameRect.width)) * 100;
          const y = ((cr.top - frameRect.top) / Math.max(1, frameRect.height)) * 100;
          const w = (cr.width / Math.max(1, frameRect.width)) * 100;
          const h = (cr.height / Math.max(1, frameRect.height)) * 100;
          if (x >= -2 && y >= -2 && x <= 102 && y <= 102) {
            rects.push({
              x: Math.max(0, x),
              y: Math.max(0, y),
              w: Math.min(100, w),
              h: Math.min(100, h),
            });
          }
        }
        setSelectionState({ text: txt, pIdx: 0, pageNum: pageAttr, rects });
        return;
      }

      const docBlk = anchorEl?.closest('[data-block-idx]') as HTMLElement | null;
      const pIdx = docBlk ? Number(docBlk.getAttribute('data-block-idx') || 0) : 0;
      setSelectionState({ text: txt, pIdx, pageNum: currentLogicalPage });
    };

    const onSelChange = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(readSelection, 140);
    };

    document.addEventListener('selectionchange', onSelChange);
    return () => {
      if (timer) window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onSelChange);
    };
  }, [sketchMode, currentLogicalPage]);

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'pen' && !sketchMode) setSketchMode(true);
    if (!sketchMode && e.pointerType !== 'pen') return;
    e.preventDefault();
    e.stopPropagation();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;

    if (markupTool === 'eraser') {
      eraseNearPoint(x, y);
      drawingRef.current = { id: 'eraser', pageNumber: currentLogicalPage, color: '', width: 0, points: [{ x, y }] };
      return;
    }

    const isHl = markupTool === 'highlighter';
    const widthVal = isHl
      ? markupSize === 'fine' ? 1.9 : markupSize === 'broad' ? 3.8 : 2.7
      : markupSize === 'fine' ? 0.3 : markupSize === 'broad' ? 0.85 : 0.5;

    const stroke: SketchStroke = {
      id: `sk-${Date.now()}`,
      pageNumber: currentLogicalPage,
      tool: markupTool,
      color: markupColor,
      width: widthVal,
      opacity: isHl ? 0.36 : 0.94,
      points: [{ x, y }],
    };
    drawingRef.current = stroke;
    setLiveStroke({ ...stroke, points: [...stroke.points] });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!drawingRef.current || !svgRef.current) return;
    e.preventDefault();
    const rect = svgRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    if (drawingRef.current.id === 'eraser') {
      eraseNearPoint(x, y);
      return;
    }
    drawingRef.current.points.push({ x, y });
    setLiveStroke({ ...drawingRef.current, points: [...drawingRef.current.points] });
  };

  const handlePointerUp = () => {
    if (drawingRef.current && drawingRef.current.id !== 'eraser' && drawingRef.current.points.length > 1) {
      onAddSketchStroke(drawingRef.current);
    }
    drawingRef.current = null;
    setLiveStroke(null);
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
      ? Math.max(160, Math.floor((stageDims.w - 48) / 2))
      : Math.max(220, stageDims.w - 20);

  // Dynamic Apple Books Page-Curl Geometry (diagonal peel clip-path + cream underside flap + soft shadow)
  const curlP = curl.progress;
  const peelX = curl.dir === 'next' ? 100 - curlP * 112 : curlP * 112;
  const peelTipX = curl.dir === 'next' ? Math.max(0, 100 - curlP * 130) : Math.min(100, curlP * 130);
  const flapW = Math.min(44, Math.max(8, curlP * 48));

  const renderBlocksMarkup = () => (
    <>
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
          <div key={idx} data-block-idx={idx} className={cls} onMouseUp={() => handleTextMouseUp(idx)} onTouchEnd={() => handleTextMouseUp(idx)}>
            {blk.type === 'li' ? `• ${txt}` : txt}
          </div>
        );
      })}
    </>
  );

  return (
    <div className={`reader-shell theme-${prefs.theme} ${isPaginatedReflow || showOriginalPdf ? 'locked-viewport' : ''} ${sketchMode ? 'sketch-active' : ''}`}>
      {/* Quiet top-left exit button (proper top clearance above content) */}
      <button className={`corner-back-btn ${hudVisible ? 'hud-active' : ''}`} onClick={onBack} title="Back" aria-label="Back">
        ←
      </button>

      {/* Top-right quiet bookmark ribbon */}
      <button
        className={`bookmark-ribbon ${item.bookmarked ? 'active' : ''}`}
        onClick={onToggleBookmark}
        title="Bookmark Page"
        aria-label="Bookmark Page"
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
                <button className={prefs.pdfViewMode === 'original' ? 'active' : ''} onClick={() => onUpdatePrefs({ pdfViewMode: 'original' })}>Original</button>
                <button className={prefs.pdfViewMode === 'reflow' ? 'active' : ''} onClick={() => onUpdatePrefs({ pdfViewMode: 'reflow' })}>Reflow</button>
              </div>
            )}
            {!showOriginalPdf && !isMediaOnly && (
              <button className="hud-btn" onClick={() => { setHudVisible(false); onOpenFormatter(); }}>▤ Format</button>
            )}
            <button className="hud-btn" onClick={() => { setRailOpen(true); setActivePanel('aa'); setHudVisible(false); }}>Aa</button>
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
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {showOriginalPdf ? (
          pdfDoc ? (
            <div className="curl-host">
              {/* Underlying Next/Prev PDF spread revealed as the corner peels back */}
              {curl.active && targetCurlPdfPages.length > 0 && (
                <div className="curl-under-layer">
                  <div className={`pdf-spread-wrap ${targetCurlPdfPages.length === 2 ? 'duplex' : 'single'}`}>
                    {targetCurlPdfPages.map((pNum) => (
                      <PdfPageCanvas
                        key={`under-${item.id}-p-${pNum}`}
                        pdfDoc={pdfDoc}
                        pageNumber={pNum}
                        maxWidth={pdfMaxW}
                        maxHeight={pdfMaxH}
                        fitMode={prefs.pdfFitMode}
                        autoCrop={prefs.pdfAutoCrop}
                        zoomScale={1.0}
                        theme={prefs.theme}
                        brightness={prefs.brightness}
                        sketchMode={true}
                        highlights={item.highlights}
                        highlightQuery={inDocQuery}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Active Current PDF spread (supports Fit-Width vertical scroll & pinch zoom, peels during curl) */}
              <div
                ref={pdfScrollRef}
                className={`pdf-scroll-container ${prefs.pdfFitMode === 'fit-width' || pdfZoom > 1.05 ? 'pannable' : 'centered'}`}
                style={
                  curl.active
                    ? {
                        clipPath:
                          curl.dir === 'next'
                            ? `polygon(0% 0%, ${Math.max(0, peelX + 14)}% 0%, ${Math.max(0, peelTipX)}% 100%, 0% 100%)`
                            : `polygon(${Math.min(100, peelX - 14)}% 0%, 100% 0%, 100% 100%, ${Math.min(100, peelTipX)}% 100%)`,
                      }
                    : undefined
                }
              >
                <div className={`pdf-spread-wrap ${visiblePdfPages.length === 2 ? 'duplex' : 'single'}`}>
                  {visiblePdfPages.map((pNum) => (
                    <PdfPageCanvas
                      key={`${item.id}-p-${pNum}`}
                      pdfDoc={pdfDoc}
                      pageNumber={pNum}
                      maxWidth={pdfMaxW}
                      maxHeight={pdfMaxH}
                      fitMode={prefs.pdfFitMode}
                      autoCrop={prefs.pdfAutoCrop}
                      zoomScale={pdfZoom}
                      theme={prefs.theme}
                      brightness={prefs.brightness}
                      sketchMode={sketchMode}
                      highlights={item.highlights}
                      highlightQuery={inDocQuery}
                    />
                  ))}
                </div>
              </div>

              {/* Apple Books Curl Backside Crease & Dynamic Drop Shadow */}
              {curl.active && (
                <div
                  className={`apple-curl-flap dir-${curl.dir} theme-${prefs.theme}`}
                  style={{
                    left: curl.dir === 'next' ? `${Math.max(-20, peelTipX - flapW * 0.45)}%` : `${Math.min(100, peelTipX - flapW * 0.55)}%`,
                    width: `${flapW}%`,
                    opacity: Math.min(1, Math.sin(curlP * Math.PI) * 1.25 + 0.15),
                  }}
                />
              )}
            </div>
          ) : (
            <div className="pdf-loading">Rendering original document pages…</div>
          )
        ) : isPaginatedReflow ? (
          <div className="curl-host centered-curl">
            {/* Underlying Next/Prev Reflow Spread revealed during Apple Page Curl */}
            {curl.active && (
              <div
                className="paginated-clip curl-under-layer"
                style={{ width: `${reflowViewportW}px`, height: `${Math.max(200, stageDims.h - 24)}px` }}
              >
                <div
                  className="paginated-columns"
                  style={{
                    ...paperStyle,
                    height: '100%',
                    columnWidth: `${reflowColW}px`,
                    columnGap: `${reflowColGap}px`,
                    transform: `translate3d(-${(curl.dir === 'next' ? Math.min(reflowTotalPages - 1, reflowPage + 1) : Math.max(0, reflowPage - 1)) * reflowStride}px, 0, 0)`,
                  }}
                >
                  {renderBlocksMarkup()}
                </div>
              </div>
            )}

            {/* Current Active Reflow Spread */}
            <div
              className="paginated-clip"
              style={{
                width: `${reflowViewportW}px`,
                height: `${Math.max(200, stageDims.h - 24)}px`,
                clipPath: curl.active
                  ? curl.dir === 'next'
                    ? `polygon(0% 0%, ${Math.max(0, peelX + 14)}% 0%, ${Math.max(0, peelTipX)}% 100%, 0% 100%)`
                    : `polygon(${Math.min(100, peelX - 14)}% 0%, 100% 0%, 100% 100%, ${Math.min(100, peelTipX)}% 100%)`
                  : undefined,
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
                {renderBlocksMarkup()}
              </div>
            </div>

            {/* Apple Books Curl Backside Crease & Dynamic Drop Shadow */}
            {curl.active && (
              <div
                className={`apple-curl-flap dir-${curl.dir} theme-${prefs.theme}`}
                style={{
                  left: curl.dir === 'next' ? `${Math.max(-20, peelTipX - flapW * 0.45)}%` : `${Math.min(100, peelTipX - flapW * 0.55)}%`,
                  width: `${flapW}%`,
                  opacity: Math.min(1, Math.sin(curlP * Math.PI) * 1.25 + 0.15),
                }}
              />
            )}
          </div>
        ) : (
          <div className="reader-scroll-inner" style={{ paddingInline: `${padX}px` }}>
            <div className={`reader-flow ${useTwoCol ? 'two-col' : 'one-col'}`} style={paperStyle}>
              <header className="doc-header">
                <div className="doc-kicker">{item.materialType} · {item.tags.join(' · ')}</div>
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
                if (blk.type === 'img' && blk.src) return <img key={idx} src={blk.src} alt={blk.alt || ''} className="doc-inline-img" />;
                const txt = blk.text || '';
                const hl = item.highlights.find((h) => h.paragraphIndex === idx);
                const hasHit = inDocQuery.trim() && txt.toLowerCase().includes(inDocQuery.toLowerCase());
                const cls = `doc-block doc-${blk.type} ${hl ? `hl-${hl.color}` : ''} ${hasHit ? 'search-hit-p' : ''}`;
                return (
                  <div key={idx} data-block-idx={idx} className={cls} onMouseUp={() => handleTextMouseUp(idx)} onTouchEnd={() => handleTextMouseUp(idx)}>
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
          onPointerCancel={handlePointerUp}
        >
          {[...pageSketches, ...(liveStroke ? [liveStroke] : [])].map((st) => {
            const isHl = st.tool === 'highlighter';
            const sw = st.width ? (st.width > 4 ? 0.5 : st.width) : 0.48;
            return (
              <polyline
                key={st.id}
                fill="none"
                stroke={st.color}
                strokeWidth={sw}
                strokeOpacity={st.opacity ?? (isHl ? 0.36 : 0.94)}
                strokeLinecap={isHl ? 'butt' : 'round'}
                strokeLinejoin="round"
                style={isHl ? { mixBlendMode: 'multiply' } : undefined}
                points={st.points.map((pt) => `${pt.x},${pt.y}`).join(' ')}
              />
            );
          })}
        </svg>
      </div>

      {/* Dedicated Safe-Area Bottom Telemetry & Scrubber */}
      <footer className={`reader-telemetry-bar ${hudVisible ? 'hud-scrubber' : ''}`}>
        {hudVisible && curlEnabled && totalPagesDisplay > 1 ? (
          <div className="scrubber-wrap" onClick={(e) => e.stopPropagation()}>
            <button className="hud-btn" onClick={() => triggerCurlTurn('prev')}>‹</button>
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
            <button className="hud-btn" onClick={() => triggerCurlTurn('next')}>›</button>
            <span className="scrubber-label">{pageLabel}</span>
          </div>
        ) : (
          <>
            <span>
              {curlEnabled ? pageLabel : `${item.paragraphs.length} passages`}
              {showOriginalPdf && pdfZoom > 1.05 ? ` · ${Math.round(pdfZoom * 100)}%` : ''}
            </span>
            <span>{sketchMode ? '✎ SKETCHING · ' : ''}{pctDisplay}%</span>
          </>
        )}
      </footer>

      {/* Two-Row Word Selection Popup */}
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
                  onAddHighlight(selectionState.pIdx, selectionState.text, c.key, undefined, selectionState.pageNum || currentLogicalPage, selectionState.rects);
                  setSelectionState(null);
                  try { window.getSelection()?.removeAllRanges(); } catch {}
                  notify('Highlighted on page');
                }}
              />
            ))}
            <button
              className="sel-btn"
              onClick={() => {
                const note = window.prompt('Add margin note:');
                onAddHighlight(selectionState.pIdx, selectionState.text, 'amber', note || undefined, selectionState.pageNum || currentLogicalPage, selectionState.rects);
                setSelectionState(null);
                try { window.getSelection()?.removeAllRanges(); } catch {}
                notify('Highlight & note saved');
              }}
            >
              🗒 Note
            </button>
            <button
              className="sel-btn accent"
              onClick={() => {
                onGraftToMandala(selectionState.text);
                setSelectionState(null);
                try { window.getSelection()?.removeAllRanges(); } catch {}
                notify('Grafted to Mandala');
              }}
            >
              ✦ Graft
            </button>
            <button
              className="sel-btn"
              title="Close"
              onClick={() => {
                setSelectionState(null);
                try { window.getSelection()?.removeAllRanges(); } catch {}
              }}
            >
              ✕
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
                setInfoCard({ title: `Lookup · ${term}`, body: 'Consulting Yantra Kosh…' });
                try {
                  const ans = await koshLookupTerm(term, ctx, catalog, koshPrefs, koshSession);
                  setInfoCard({ title: `Lookup · ${term}`, body: ans });
                } catch (err) {
                  setInfoCard({ title: `Lookup · ${term}`, body: err instanceof Error ? err.message : 'Unlock Yantra Kosh (🔑) for AI lookup.' });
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
                setInfoCard({ title: `Translate (${target.toUpperCase()})`, body: 'Translating via Yantra Kosh…' });
                try {
                  const ans = await koshTranslatePassage(text, target, catalog, koshPrefs, koshSession);
                  setInfoCard({ title: `Translate (${target.toUpperCase()})`, body: ans });
                } catch (err) {
                  setInfoCard({ title: 'Translate', body: err instanceof Error ? err.message : 'Unlock Yantra Kosh (🔑) to translate.' });
                }
              }}
            >
              Translate
            </button>
          </div>
        </div>
      )}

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
          <button className={`rail-btn ${activePanel === 'aa' ? 'active' : ''}`} onClick={() => setActivePanel(activePanel === 'aa' ? 'none' : 'aa')} title="Text, Zoom & Lighting">Aa</button>
          {!showOriginalPdf && !isMediaOnly && (
            <button className="rail-btn" onClick={() => { setRailOpen(false); onOpenFormatter(); }} title="Sanchaya Formatter & Editor">▤</button>
          )}
          <button className={`rail-btn ${sketchMode ? 'active' : ''}`} onClick={() => { setSketchMode((v) => { const next = !v; if (next) { setActivePanel('none'); setRailOpen(false); setHudVisible(false); } return next; }); }} title="Pen & Highlighter Markup">✎</button>
          <button className={`rail-btn ${activePanel === 'notes' ? 'active' : ''}`} onClick={() => setActivePanel(activePanel === 'notes' ? 'none' : 'notes')} title="Highlights & Notes">🗒</button>
          <button className={`rail-btn ${activePanel === 'voice' || speaking ? 'active' : ''}`} onClick={() => setActivePanel(activePanel === 'voice' ? 'none' : 'voice')} title="Voice Narration">🎧</button>
          <button className={`rail-btn ${activePanel === 'search' ? 'active' : ''}`} onClick={() => setActivePanel(activePanel === 'search' ? 'none' : 'search')} title="Search in Material">⌕</button>
          <button className={`rail-btn ${activePanel === 'tags' ? 'active' : ''}`} onClick={() => setActivePanel(activePanel === 'tags' ? 'none' : 'tags')} title="Tags, Cover & Kosh">🏷</button>
          <button className="rail-btn" onClick={onOpenExport} title="Export / Combine">↗</button>
        </aside>
      )}

      {/* Aa Text, PDF Fit/Auto-Crop & Lighting Popover */}
      {railOpen && activePanel === 'aa' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          {isPdfMaterial && (
            <>
              <div className="stepper-row" style={{ marginBottom: 8 }}>
                {(['original', 'reflow'] as PdfViewMode[]).map((m) => (
                  <button key={m} className={prefs.pdfViewMode === m ? 'active' : ''} onClick={() => onUpdatePrefs({ pdfViewMode: m })}>
                    {m === 'original' ? 'Original Page' : 'Clean Reflow'}
                  </button>
                ))}
              </div>
              {showOriginalPdf && (
                <>
                  <div className="stepper-row" style={{ marginBottom: 8 }}>
                    {(['fit-width', 'fit-page'] as PdfFitMode[]).map((fm) => (
                      <button
                        key={fm}
                        className={prefs.pdfFitMode === fm ? 'active' : ''}
                        onClick={() => {
                          setPdfZoom(1.0);
                          onUpdatePrefs({ pdfFitMode: fm });
                        }}
                      >
                        {fm === 'fit-width' ? 'Fit Width' : 'Fit Page'}
                      </button>
                    ))}
                  </div>
                  <div className="stepper-row" style={{ marginBottom: 10 }}>
                    <button
                      className={prefs.pdfAutoCrop ? 'active' : ''}
                      onClick={() => onUpdatePrefs({ pdfAutoCrop: !prefs.pdfAutoCrop })}
                    >
                      {prefs.pdfAutoCrop ? '✓ Auto-Crop Margins' : 'Auto-Crop Margins'}
                    </button>
                    {pdfZoom > 1.05 && (
                      <button onClick={() => setPdfZoom(1.0)}>Reset {Math.round(pdfZoom * 100)}%</button>
                    )}
                  </div>
                </>
              )}
            </>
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
                {(['auto', '1-page', '2-page'] as PageLayoutMode[]).map((m) => (
                  <button key={m} className={prefs.layout === m ? 'active' : ''} onClick={() => onUpdatePrefs({ layout: m })}>
                    {m === 'auto' ? 'Auto' : m === '2-page' ? '2 Pages' : '1 Page'}
                  </button>
                ))}
              </div>
              {!showOriginalPdf && (
                <div className="stepper-row">
                  {(['paginated', 'scroll'] as ReadingFlowMode[]).map((fl) => (
                    <button key={fl} className={prefs.readingFlow === fl ? 'active' : ''} onClick={() => onUpdatePrefs({ readingFlow: fl })}>
                      {fl === 'paginated' ? 'Page Curl' : 'Scroll'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="aa-body">
              <div className="swatch-row">
                {(['white', 'ivory', 'sepia', 'dark'] as PaperTheme[]).map((t) => (
                  <button key={t} className={`paper-swatch sw-${t} ${prefs.theme === t ? 'active' : ''}`} onClick={() => onUpdatePrefs({ theme: t })}>
                    {t === 'white' && showOriginalPdf ? 'Original' : t}
                  </button>
                ))}
              </div>
              <label className="slider-label">
                <span>Brightness ({prefs.brightness}%)</span>
                <input type="range" min={60} max={110} value={prefs.brightness} onChange={(e) => onUpdatePrefs({ brightness: Number(e.target.value) })} />
              </label>
            </div>
          )}
        </div>
      )}

      {railOpen && activePanel === 'notes' && (
        <div className="aa-popover notes-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Notes &amp; Markup</strong>
            <button
              type="button"
              className="pill"
              onClick={() => {
                setSketchMode(true);
                setActivePanel('none');
                setRailOpen(false);
              }}
            >
              ✎ Open Pen / Highlighter
            </button>
          </div>

          <div className="aa-tabs" style={{ marginBottom: 10 }}>
            <button className={notesTab === 'notes' ? 'active' : ''} onClick={() => setNotesTab('notes')}>
              Notes ({(item.notes || []).length})
            </button>
            <button className={notesTab === 'highlights' ? 'active' : ''} onClick={() => setNotesTab('highlights')}>
              Highlights ({item.highlights.length})
            </button>
            <button className={notesTab === 'sketches' ? 'active' : ''} onClick={() => setNotesTab('sketches')}>
              Ink ({pageSketches.length})
            </button>
          </div>

          {notesTab === 'notes' && (
            <div className="aa-body">
              <textarea
                rows={3}
                className="note-composer-input"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder={`Write a thought for ${noteAttachPage ? `Page ${currentLogicalPage}` : 'this material'}…`}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <label className="checkbox-row" style={{ fontSize: 11.5, color: '#d8d2c6' }}>
                  <input type="checkbox" checked={noteAttachPage} onChange={(e) => setNoteAttachPage(e.target.checked)} />
                  <span>Attach to Page {currentLogicalPage}</span>
                </label>
                <button
                  type="button"
                  className="primary-btn"
                  style={{ padding: '6px 12px', fontSize: 12 }}
                  disabled={!noteDraft.trim()}
                  onClick={() => {
                    onAddNote(noteDraft.trim(), noteAttachPage ? currentLogicalPage : undefined);
                    setNoteDraft('');
                    notify('Note saved');
                  }}
                >
                  Save Note
                </button>
              </div>
              {(item.notes || []).length > 0 && (
                <div className="notes-list" style={{ marginTop: 6 }}>
                  {(item.notes || []).map((n) => (
                    <div key={n.id} className="note-item">
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, marginBottom: 4 }}>
                        <span className="row-meta" style={{ color: '#e8b84b' }}>
                          {n.pageNumber ? `Page ${n.pageNumber}` : 'Material Note'}
                        </span>
                        <button type="button" className="text-btn" style={{ color: '#c8c2b8' }} onClick={() => onDeleteNote(n.id)}>✕</button>
                      </div>
                      <div className="note-comment" style={{ color: '#faf8f3' }}>{n.text}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {notesTab === 'highlights' && (
            item.highlights.length === 0 ? (
              <p className="modal-desc no-select" style={{ color: '#c8c2b8' }}>
                Use ✎ Highlighter to draw directly over PDFs/articles, or select text to save a quoted highlight.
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
            )
          )}

          {notesTab === 'sketches' && (
            <div className="aa-body">
              <p className="modal-desc no-select" style={{ color: '#c8c2b8', margin: 0 }}>
                {pageSketches.length} pen/highlighter stroke(s) on Page {currentLogicalPage}.
              </p>
              <div className="stepper-row">
                <button onClick={() => onUndoSketch(currentLogicalPage)} disabled={pageSketches.length === 0}>↶ Undo</button>
                <button onClick={() => onClearSketches(currentLogicalPage)} disabled={pageSketches.length === 0}>Clear Page</button>
              </div>
            </div>
          )}
        </div>
      )}

      {railOpen && activePanel === 'voice' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head"><strong>Multilingual Voice</strong></div>
          <div className="aa-body">
            <button className="primary-btn" onClick={toggleVoiceRead}>{speaking ? '■ Stop Narration' : '▶ Listen Aloud'}</button>
            <div className="stepper-row">
              {(['source', 'en', 'hi'] as const).map((lang) => (
                <button key={lang} className={prefs.voiceLang === lang ? 'active' : ''} onClick={() => onUpdatePrefs({ voiceLang: lang })}>
                  {lang === 'source' ? 'Source' : lang === 'en' ? 'English' : 'Hindi'}
                </button>
              ))}
            </div>
            <label className="slider-label">
              <span>Pace ({prefs.voiceRate.toFixed(1)}x)</span>
              <input type="range" min={0.8} max={1.5} step={0.1} value={prefs.voiceRate} onChange={(e) => onUpdatePrefs({ voiceRate: Number(e.target.value) })} />
            </label>
          </div>
        </div>
      )}

      {railOpen && activePanel === 'search' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head"><strong>Search In Material</strong></div>
          <input type="search" className="search-input" value={inDocQuery} onChange={(e) => setInDocQuery(e.target.value)} placeholder="Find words in material…" autoFocus />
          <p className="modal-desc" style={{ color: '#c8c2b8' }}>{inDocQuery.trim() ? `${matchCount} passage match(es) highlighted.` : 'Type to locate passages.'}</p>
        </div>
      )}

      {railOpen && activePanel === 'tags' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Tags &amp; Cover</strong>
            <button className="text-btn" onClick={onOpenKosh}>🔑 Kosh</button>
          </div>
          <div className="aa-body">
            <input className="search-input" value={tagDraft} onChange={(e) => setTagDraft(e.target.value)} placeholder="Comma-separated tags…" />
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
            <button className="pill" disabled={aiBusy} onClick={async () => { setAiBusy(true); await onAutoTag(); setAiBusy(false); }}>
              {aiBusy ? 'Asking Yantra Kosh…' : '✦ Kosh Auto-Tag & Describe'}
            </button>
            <button className="pill active" onClick={() => { setRailOpen(false); setActivePanel('none'); onOpenEditMaterial(); }}>
              ✎ Full Edit (Shelves, Blurb &amp; Cover)
            </button>
            <button className="pill" disabled={aiBusy} onClick={async () => { setAiBusy(true); await onGenerateSvgCover(); setAiBusy(false); }}>
              {aiBusy ? 'Designing SVG…' : '✦ Free AI SVG Cover ($0)'}
            </button>
          </div>
        </div>
      )}

            {/* Floating Pen, Highlighter & Eraser Markup Dock */}
      {sketchMode && (
        <div className="markup-dock" onClick={(e) => e.stopPropagation()}>
          <div className="markup-row">
            <button
              type="button"
              className={`dock-btn ${markupTool === 'pen' ? 'active' : ''}`}
              onClick={() => {
                setMarkupTool('pen');
                if (markupColor === '#E8B84B') setMarkupColor('#D8522B');
              }}
            >
              ✎ Pen
            </button>
            <button
              type="button"
              className={`dock-btn ${markupTool === 'highlighter' ? 'active' : ''}`}
              onClick={() => {
                setMarkupTool('highlighter');
                if (markupColor === '#1C1E21') setMarkupColor('#E8B84B');
              }}
            >
              🖍 Highlight
            </button>
            <button
              type="button"
              className={`dock-btn ${markupTool === 'eraser' ? 'active' : ''}`}
              onClick={() => setMarkupTool('eraser')}
            >
              ⌫ Erase
            </button>
            <span className="dock-sep" />
            {(['fine', 'med', 'broad'] as const).map((sz) => (
              <button
                key={sz}
                type="button"
                className={`dock-mini ${markupSize === sz ? 'active' : ''}`}
                onClick={() => setMarkupSize(sz)}
              >
                {sz === 'fine' ? 'S' : sz === 'med' ? 'M' : 'L'}
              </button>
            ))}
          </div>
          <div className="markup-row">
            {[
              { hex: '#E8B84B', name: 'Amber' },
              { hex: '#D8522B', name: 'Terracotta' },
              { hex: '#6E9B63', name: 'Sage' },
              { hex: '#5B76B2', name: 'Indigo' },
              { hex: '#1C1E21', name: 'Ink' },
            ].map((c) => (
              <button
                key={c.hex}
                type="button"
                className={`color-dot ${markupColor === c.hex && markupTool !== 'eraser' ? 'selected-dot' : ''}`}
                style={{ background: c.hex }}
                title={c.name}
                onClick={() => {
                  setMarkupColor(c.hex);
                  if (markupTool === 'eraser') setMarkupTool('pen');
                }}
              />
            ))}
            <span className="dock-sep" />
            <button type="button" className="dock-mini" onClick={() => onUndoSketch(currentLogicalPage)} disabled={pageSketches.length === 0}>
              ↶ Undo
            </button>
            <button type="button" className="dock-mini" onClick={() => onClearSketches(currentLogicalPage)} disabled={pageSketches.length === 0}>
              Clear
            </button>
            <button type="button" className="dock-btn done-btn" onClick={() => setSketchMode(false)}>
              ✓ Done
            </button>
          </div>
        </div>
      )}

      {toast && <div className="toast-pill">{toast}</div>}
    </div>
  );
};
