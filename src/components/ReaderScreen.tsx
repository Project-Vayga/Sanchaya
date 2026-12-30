import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type {
  FontFamilyKey,
  HighlightColor,
  HighlightItem,
  HighlightRect,
  HighlightStyle,
  KoshCatalog,
  KoshPrefs,
  KoshRuntimeSession,
  PageBookmark,
  PageLayoutMode,
  PaperTheme,
  PdfFitMode,
  PdfViewMode,
  ReaderPrefs,
  ReadingFlowMode,
  SanchayaItem,
  ShrutiVoiceNote,
  SketchStroke,
} from '../types/sanchaya';
import { loadFileBlob, saveFileBlob } from '../lib/storage';
import { fetchBinaryBlobOffline } from '../lib/nativeBridge';
import { canonicalProviderId } from '../lib/koshCatalog';
import { buildSmoothSvgPath, isPointNearStroke, resolveStrokePixelWidth } from '../lib/inkUtils';
import { getVoiceOptionsForTtsBinding, koshLookupTerm, koshOcrImagesToArticle, koshSynthesizeSpeech, koshTranslatePassage } from '../lib/koshRouter';
import { extractYouTubeVideoId, renderPdfPagesToOcrDataUrls } from '../lib/importer';
import type { StaleCloudReport } from '../lib/driveSync';
import { PdfPageCanvas, type PdfDocHandle } from './PdfPageCanvas';
import { SketchpadCanvas } from './SketchpadCanvas';
import { ShrutiRecorder } from './ShrutiRecorder';
import { ZipInspectorModal } from './ZipInspectorModal';
import { HighlightsModal } from './HighlightsModal';

export interface ReadingCheckpoint {
  page?: number;
  totalPages?: number;
  blockIndex?: number;
  scrollRatio?: number;
  progress: number;
  deviceLabel?: string;
}

interface ReaderScreenProps {
  item: SanchayaItem;
  prefs: ReaderPrefs;
  hasCustomPrefs: boolean;
  catalog: KoshCatalog;
  koshPrefs: KoshPrefs;
  koshSession: KoshRuntimeSession;
  isLandscapeTablet: boolean;
  onUpdatePrefs: (patch: Partial<ReaderPrefs>) => void;
  onSaveAsDefaultPrefs: () => void;
  onApplyPrefsToAll: () => void;
  onResetMaterialPrefs: () => void;
  staleAlert?: StaleCloudReport | null;
  onSyncNewerOnly?: () => void;
  onDismissStale?: () => void;
  onUpdateProgress: (checkpoint: ReadingCheckpoint) => void;
  onBack: () => void;
  onToggleBookmark: () => void;
  onAddHighlight: (
    paragraphIndex: number,
    quote: string,
    color: HighlightColor,
    style: HighlightStyle,
    note?: string,
    pageNumber?: number,
    rects?: HighlightRect[]
  ) => string;
  onUpdateHighlight: (
    highlightId: string,
    patch: { color?: HighlightColor; style?: HighlightStyle; note?: string; isPrivate?: boolean }
  ) => void;
  onDeleteHighlight: (highlightId: string) => void;
  onAddNote: (text: string, pageNumber?: number, isPrivate?: boolean) => void;
  onDeleteNote: (noteId: string) => void;
  onAddSketchNote: (dataUrl: string, pageNumber?: number, title?: string) => void;
  onDeleteSketchNote: (sketchNoteId: string) => void;
  onAddShrutiNote: (note: Omit<ShrutiVoiceNote, 'id' | 'createdAt'>) => void;
  onDeleteShrutiNote: (shrutiId: string) => void;
  onExtractZipFile: (file: File) => Promise<void>;
  onAddSketchStroke: (stroke: SketchStroke) => void;
  onUndoSketch: (pageNumber?: number) => void;
  onEraseSketch: (strokeId: string) => void;
  onClearSketches: (pageNumber?: number) => void;
  onUpdateTags: (tags: string[]) => void;
  onAutoTag: () => Promise<void>;
  onGenerateSvgCover: () => Promise<void>;
  onAttachOfflineVideo: (file: File) => Promise<void>;
  onMarkVideoBlockOffline?: (blockIndex: number, blobKey: string) => void;
  deviceLabel?: string;
  onAddPageBookmark: (bm: Omit<PageBookmark, 'id' | 'createdAt'>) => void;
  onDeletePageBookmark: (bookmarkId: string) => void;
  onCreatePlainNoteFromHighlights: (title: string, body: string) => void;
  onCreateOcrArticle?: (data: { title: string; author: string; description: string; blocks: import('../types/sanchaya').ContentBlock[]; tags: string[] }) => void;
  onOpenShare: () => void;
  onOpenSummary: () => void;
  onOpenEditMaterial: () => void;
  onOpenFormatter: () => void;
  onOpenExport: () => void;
  onOpenKosh: () => void;
  existingShelves: string[];
  teamVaultName?: string;
  currentUserEmail?: string;
  jumpRequest?: { pageNumber?: number; blockIndex?: number; quote?: string; nonce: number } | null;
  onOpenGlobalSearch: (initialQuery?: string) => void;
}

const HL_COLORS: Array<{ key: HighlightColor; hex: string; label: string }> = [
  { key: 'amber', hex: '#E8B84B', label: 'Amber' },
  { key: 'sage', hex: '#7DA070', label: 'Sage' },
  { key: 'indigo', hex: '#637EB8', label: 'Indigo' },
  { key: 'terracotta', hex: '#D8522B', label: 'Terracotta' },
];

const SERIF_FONTS: Array<{ key: FontFamilyKey; short: string }> = [
  { key: 'EB Garamond', short: 'Garamond' },
  { key: 'Literata', short: 'Literata' },
  { key: 'Source Serif 4', short: 'Source Serif' },
  { key: 'Lora', short: 'Lora' },
  { key: 'Crimson Pro', short: 'Crimson' },
  { key: 'Merriweather', short: 'Merri' },
];

const SANS_FONTS: Array<{ key: FontFamilyKey; short: string }> = [
  { key: 'Inter', short: 'Inter' },
  { key: 'IBM Plex Sans', short: 'IBM Plex' },
  { key: 'DM Sans', short: 'DM Sans' },
  { key: 'Lexend', short: 'Lexend' },
];

interface CurlState {
  active: boolean;
  dir: 'next' | 'prev';
  progress: number;
  animating: boolean;
}

interface InlineRun {
  text: string;
  kind: 'normal' | 'bold' | 'italic' | 'code';
}

function parseInlineMarkdownRuns(raw: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const tokenRe = /(\*{2}[^*]+\*{2}|`[^`]+`|\*[^*\n]+\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(raw)) !== null) {
    if (m.index > last) runs.push({ text: raw.slice(last, m.index), kind: 'normal' });
    const tok = m[0];
    if (tok.startsWith('**') && tok.endsWith('**')) {
      runs.push({ text: tok.slice(2, -2), kind: 'bold' });
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      runs.push({ text: tok.slice(1, -1), kind: 'code' });
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      runs.push({ text: tok.slice(1, -1), kind: 'italic' });
    } else {
      runs.push({ text: tok, kind: 'normal' });
    }
    last = m.index + tok.length;
  }
  if (last < raw.length) runs.push({ text: raw.slice(last), kind: 'normal' });
  return runs.length > 0 ? runs : [{ text: raw, kind: 'normal' }];
}

function wrapStyledRun(text: string, kind: InlineRun['kind'], key: string): React.ReactNode {
  if (kind === 'bold') return <strong key={key}>{text}</strong>;
  if (kind === 'italic') return <em key={key}>{text}</em>;
  if (kind === 'code') return <code key={key} className="inline-code">{text}</code>;
  return <React.Fragment key={key}>{text}</React.Fragment>;
}

/** Renders inline **bold** / *italic* / `code` AND exact whitespace-tolerant <mark> highlights & underlines */
function renderInlineHighlights(
  rawText: string,
  highlights: HighlightItem[],
  onTapHighlight: (h: HighlightItem) => void
): React.ReactNode {
  if (!rawText) return rawText;
  const runs = parseInlineMarkdownRuns(rawText);
  const plainText = runs.map((r) => r.text).join('');

  const matches: Array<{ start: number; end: number; hl: HighlightItem }> = [];
  for (const hl of highlights) {
    const cleanNeedle = hl.quote.replace(/\s+/g, ' ').trim();
    if (cleanNeedle.length < 2) continue;
    const escaped = cleanNeedle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
    try {
      const m = new RegExp(escaped, 'i').exec(plainText);
      if (m) matches.push({ start: m.index, end: m.index + m[0].length, hl });
    } catch {
      const idx = plainText.toLowerCase().indexOf(cleanNeedle.toLowerCase());
      if (idx !== -1) matches.push({ start: idx, end: idx + cleanNeedle.length, hl });
    }
  }

  if (matches.length === 0) {
    return runs.map((r, i) => wrapStyledRun(r.text, r.kind, `r-${i}`));
  }

  matches.sort((a, b) => a.start - b.start || b.end - a.end);
  const nonOverlapping: typeof matches = [];
  let cur = 0;
  for (const m of matches) {
    if (m.start >= cur) {
      nonOverlapping.push(m);
      cur = m.end;
    }
  }

  const out: React.ReactNode[] = [];
  let offset = 0;
  runs.forEach((run, rIdx) => {
    const runStart = offset;
    const runEnd = offset + run.text.length;
    offset = runEnd;

    let pos = runStart;
    for (const m of nonOverlapping) {
      if (m.end <= pos || m.start >= runEnd) continue;
      if (m.start > pos) {
        out.push(wrapStyledRun(run.text.slice(pos - runStart, m.start - runStart), run.kind, `r-${rIdx}-${pos}`));
      }
      const segStart = Math.max(pos, m.start);
      const segEnd = Math.min(runEnd, m.end);
      const segTxt = run.text.slice(segStart - runStart, segEnd - runStart);
      const st = m.hl.style === 'underline' ? 'style-underline' : 'style-highlight';
      out.push(
        <mark
          key={`hl-${m.hl.id}-${rIdx}-${segStart}`}
          className={`inline-hl hl-${m.hl.color} ${st}`}
          onClick={(e) => {
            const sel = window.getSelection()?.toString().trim();
            if (sel && sel.length > 1) return;
            e.stopPropagation();
            onTapHighlight(m.hl);
          }}
        >
          {wrapStyledRun(segTxt, run.kind, `in-${rIdx}-${segStart}`)}
        </mark>
      );
      pos = segEnd;
    }
    if (pos < runEnd) {
      out.push(wrapStyledRun(run.text.slice(pos - runStart), run.kind, `r-${rIdx}-tail-${pos}`));
    }
  });

  return out;
}

export const ReaderScreen: React.FC<ReaderScreenProps> = ({
  item,
  prefs,
  hasCustomPrefs,
  catalog,
  koshPrefs,
  koshSession,
  isLandscapeTablet,
  onUpdatePrefs,
  onSaveAsDefaultPrefs,
  onApplyPrefsToAll,
  onResetMaterialPrefs,
  staleAlert,
  onSyncNewerOnly,
  onDismissStale,
  onUpdateProgress,
  onBack,
  onToggleBookmark,
  onAddHighlight,
  onUpdateHighlight,
  onDeleteHighlight,
  onAddNote,
  onDeleteNote,
  onAddSketchNote,
  onDeleteSketchNote,
  onAddShrutiNote,
  onDeleteShrutiNote,
  onExtractZipFile,
  onAddSketchStroke,
  onUndoSketch,
  onEraseSketch,
  onClearSketches,
  onUpdateTags,
  onAutoTag,
  onGenerateSvgCover,
  onAttachOfflineVideo,
  onMarkVideoBlockOffline,
  deviceLabel,
  onAddPageBookmark,
  onDeletePageBookmark,
  onCreatePlainNoteFromHighlights,
  onCreateOcrArticle,
  onOpenShare,
  onOpenSummary,
  onOpenEditMaterial,
  onOpenFormatter,
  onOpenExport,
  onOpenKosh,
  existingShelves,
  teamVaultName,
  currentUserEmail,
  jumpRequest,
  onOpenGlobalSearch,
}) => {
  const [hudVisible, setHudVisible] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [activePanel, setActivePanel] = useState<'none' | 'actions' | 'aa' | 'toc' | 'notes' | 'voice' | 'tags'>('none');
  const [tagFilter, setTagFilter] = useState('');
  const [newTagInput, setNewTagInput] = useState('');
  const [noteIsPrivate, setNoteIsPrivate] = useState(false);
  const [aaTab, setAaTab] = useState<'text' | 'lighting'>('text');

  // On-Page Annotation (Pen / Marker Highlight / Eraser)
  const [sketchMode, setSketchMode] = useState(false);
  const [markupTool, setMarkupTool] = useState<'pen' | 'highlighter' | 'eraser'>('pen');
  const [penColor, setPenColor] = useState<string>('#D8522B');
  const [markerColor, setMarkerColor] = useState<string>('#E8B84B');
  const [penWidthPx, setPenWidthPx] = useState<number>(() => {
    try {
      const v = Number(window.localStorage.getItem('sanchaya_pen_width_px'));
      return v >= 1 && v <= 6 ? v : 2;
    } catch { return 2; }
  });
  const [markerWidthPx, setMarkerWidthPx] = useState<number>(() => {
    try {
      const v = Number(window.localStorage.getItem('sanchaya_marker_width_px'));
      return v >= 8 && v <= 28 ? v : 14;
    } catch { return 14; }
  });
  const [markerStraight, setMarkerStraight] = useState<boolean>(false);
  const [liveStroke, setLiveStroke] = useState<SketchStroke | null>(null);

  const activeMarkupColor = markupTool === 'highlighter' ? markerColor : penColor;
  const activeMarkupWidthPx = markupTool === 'highlighter' ? markerWidthPx : penWidthPx;

  useEffect(() => {
    try { window.localStorage.setItem('sanchaya_pen_width_px', String(penWidthPx)); } catch {}
  }, [penWidthPx]);

  useEffect(() => {
    try { window.localStorage.setItem('sanchaya_marker_width_px', String(markerWidthPx)); } catch {}
  }, [markerWidthPx]);

  // Notes, Dedicated Sketchpad & Highlights Panel
  const [notesTab, setNotesTab] = useState<'notes' | 'sketchpad' | 'shruti' | 'highlights' | 'ink'>('notes');
  const [noteDraft, setNoteDraft] = useState('');
  const [noteAttachPage, setNoteAttachPage] = useState(true);
  const [previewSketchUrl, setPreviewSketchUrl] = useState<string | null>(null);
  const [previewDiagram, setPreviewDiagram] = useState<{ src: string; caption?: string } | null>(null);
  const [diagramZoomed, setDiagramZoomed] = useState(false);
  const [inlineSummaryOpen, setInlineSummaryOpen] = useState(false);
  const [playingVideoIdxs, setPlayingVideoIdxs] = useState<Record<number, boolean>>({});
  const [offlineVideoUrls, setOfflineVideoUrls] = useState<Record<number, string>>({});
  const [savingVideoIdx, setSavingVideoIdx] = useState<number | null>(null);
  const [sessionPdfMode, setSessionPdfMode] = useState<PdfViewMode>(item.readerOverrides?.pdfViewMode || 'original');

  // Unified Progressive Selection & Highlight Style Box (range-aware across multiple paragraphs!)
  const [selectionState, setSelectionState] = useState<{
    text: string;
    pIdx: number;
    pageNum?: number;
    rects?: HighlightRect[];
    segments?: Array<{ pIdx: number; text: string }>;
  } | null>(null);
  const [editingHighlightId, setEditingHighlightId] = useState<string | null>(null);

  const [speaking, setSpeaking] = useState(false);
  const [voicePaused, setVoicePaused] = useState(false);
  const [voiceLoading, setVoiceLoading] = useState(false);
  const [voiceParaIdx, setVoiceParaIdx] = useState<number>(-1);
  const [pdfOutline, setPdfOutline] = useState<Array<{ title: string; pageNumber: number; level: number }>>([]);
  const [zipInspectEntry, setZipInspectEntry] = useState<string | null>(null);
  const [highlightsModalOpen, setHighlightsModalOpen] = useState(false);
  const [scrollPct, setScrollPct] = useState(0);
  const [remoteResumeBanner, setRemoteResumeBanner] = useState<{
    page?: number;
    blockIndex?: number;
    scrollRatio?: number;
    progress: number;
    device?: string;
  } | null>(null);
  const userNavigatedRef = useRef<boolean>(false);
  const initialLastReadAtRef = useRef<string>(item.lastReadAt || '');
  const lastSwipeEndedAtRef = useRef<number>(0);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const voiceRunIdRef = useRef<number>(0);
  const restoredModeKeyRef = useRef<string>('');
  const scrollSaveTimerRef = useRef<number | null>(null);
  const lastScrollSnapshotRef = useRef<ReadingCheckpoint | null>(null);
  const [inDocQuery, setInDocQuery] = useState('');
  const [infoCard, setInfoCard] = useState<{ title: string; body: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);

  // Media & PDF state
  const [localMediaUrl, setLocalMediaUrl] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PdfDocHandle | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfPage, setPdfPage] = useState<number>(Math.max(1, item.lastPage || 1));
  const [pdfZoom, setPdfZoom] = useState<number>(1.0);
  const [pdfPageAspect, setPdfPageAspect] = useState<number>(1.33);
  const [pdfOcrBusy, setPdfOcrBusy] = useState<boolean>(false);

  // Reflow pagination state
  const [reflowPage, setReflowPage] = useState<number>(0);
  const [reflowTotalPages, setReflowTotalPages] = useState<number>(1);
  const [stageDims, setStageDims] = useState<{ w: number; h: number }>({ w: 800, h: 640 });
  const [curl, setCurl] = useState<CurlState>({ active: false, dir: 'next', progress: 0, animating: false });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const pdfScrollRef = useRef<HTMLDivElement | null>(null);
  const pdfVScrollRef = useRef<HTMLDivElement | null>(null);
  const pdfVScrollRestoredRef = useRef<string>('');
  const reflowContentRef = useRef<HTMLDivElement | null>(null);
  const drawingRef = useRef<SketchStroke | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const videoAttachRef = useRef<HTMLInputElement | null>(null);
  const lastTapAtRef = useRef<number>(0);
  const curlRafRef = useRef<number>(0);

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
  const showOriginalPdf = isPdfMaterial && sessionPdfMode === 'original' && !pdfError;
  const isMediaOnly = item.kind === 'video' || item.kind === 'image';
  const useTwoCol = !isMediaOnly && (prefs.layout === '2-page' || (prefs.layout === 'auto' && isLandscapeTablet));
  const isPaginatedReflow = !showOriginalPdf && !isMediaOnly && prefs.readingFlow === 'paginated';
  const isPdfScroll = showOriginalPdf && prefs.readingFlow === 'scroll';
  const curlEnabled = (showOriginalPdf && !isPdfScroll) || isPaginatedReflow;
  const isPdfFullScreen = showOriginalPdf && Boolean(prefs.pdfFullScreen);
  const isLikelyScannedPdf =
    showOriginalPdf &&
    item.paragraphs.join(' ').trim().length < 180;

  const editingHighlight = useMemo(
    () => (editingHighlightId ? item.highlights.find((h) => h.id === editingHighlightId) || null : null),
    [editingHighlightId, item.highlights]
  );

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2400);
  };

  useEffect(() => {
    setPdfZoom(1.0);
    setPdfPage(Math.max(1, item.lastPage || 1));
    setSessionPdfMode(item.readerOverrides?.pdfViewMode || 'original');
    setInlineSummaryOpen(false);
    setPlayingVideoIdxs({});
    setOfflineVideoUrls({});
    setSavingVideoIdx(null);
    setEditingHighlightId(null);
    setSelectionState(null);
    restoredModeKeyRef.current = '';
    pdfVScrollRestoredRef.current = '';
    lastScrollSnapshotRef.current = null;
    userNavigatedRef.current = false;
    initialLastReadAtRef.current = item.lastReadAt || '';
    setRemoteResumeBanner(null);
    setScrollPct(0);
  }, [item.id]);

  useEffect(() => {
    return () => {
      if (curlRafRef.current) window.cancelAnimationFrame(curlRafRef.current);
    };
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      const pt = parseFloat(cs.paddingTop) || 0;
      const pb = parseFloat(cs.paddingBottom) || 0;
      const innerH = Math.floor(rect.height - pt - pb);
      if (rect.width > 40 && innerH > 40) {
        setStageDims({ w: Math.floor(rect.width), h: innerH });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isPdfFullScreen, showOriginalPdf, isPaginatedReflow]);

  useEffect(() => {
    if (!jumpRequest) return;
    if (jumpRequest.quote) {
      const firstWords = jumpRequest.quote.replace(/[…“”"]/g, '').trim().split(/\s+/).slice(0, 4).join(' ');
      if (firstWords.length >= 3) setInDocQuery(firstWords);
    }
    if (jumpRequest.pageNumber && jumpRequest.pageNumber >= 1) {
      if (showOriginalPdf && pdfDoc) {
        const clamped = Math.min(jumpRequest.pageNumber, pdfDoc.numPages);
        userNavigatedRef.current = true;
        setPdfPage(clamped);
        if (isPdfScroll) window.requestAnimationFrame(() => scrollPdfVerticalToPage(clamped, true));
      } else if (isPaginatedReflow) {
        setReflowPage(Math.max(0, Math.min(jumpRequest.pageNumber - 1, reflowTotalPages - 1)));
      }
      return;
    }
    if (typeof jumpRequest.blockIndex === 'number' && jumpRequest.blockIndex >= 0 && !showOriginalPdf) {
      const idx = jumpRequest.blockIndex;
      window.setTimeout(() => {
        const targetEl = stageRef.current?.querySelector(`[data-block-idx="${idx}"]`) as HTMLElement | null;
        if (targetEl) {
          if (isPaginatedReflow) {
            const pageW = Math.max(240, stageDims.w);
            const approxPage = Math.max(0, Math.floor(targetEl.offsetLeft / pageW));
            setReflowPage(Math.min(approxPage, Math.max(0, reflowTotalPages - 1)));
          } else {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }
      }, 120);
    }
  }, [jumpRequest?.nonce]);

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
          doc.getPage(1).then((p1) => {
            if (!active) return;
            const vp = p1.getViewport({ scale: 1 });
            if (vp.width > 10 && vp.height > 10) {
              setPdfPageAspect(Math.min(2.2, Math.max(0.6, vp.height / vp.width)));
            }
          }).catch(() => {});
          // Resolve native PDF Table of Contents / Outline asynchronously
          doc
            .getOutline()
            .then(async (rawOutline) => {
              if (!active || !rawOutline || rawOutline.length === 0) {
                if (active) setPdfOutline([]);
                return;
              }
              const flat: Array<{ title: string; pageNumber: number; level: number }> = [];
              const walk = async (entries: NonNullable<typeof rawOutline>, level: number) => {
                for (const ent of entries) {
                  if (flat.length >= 160) return;
                  let pageNum = 0;
                  try {
                    const dest = typeof ent.dest === 'string' ? await doc.getDestination(ent.dest) : ent.dest;
                    if (Array.isArray(dest) && dest[0]) {
                      const idx = await doc.getPageIndex(dest[0] as Parameters<typeof doc.getPageIndex>[0]);
                      pageNum = idx + 1;
                    }
                  } catch {
                    // Unresolved destination
                  }
                  if (ent.title && pageNum > 0) {
                    flat.push({ title: ent.title.trim(), pageNumber: pageNum, level });
                  }
                  if (ent.items && ent.items.length > 0 && level < 2) {
                    await walk(ent.items, level + 1);
                  }
                }
              };
              await walk(rawOutline, 0);
              if (active) setPdfOutline(flat);
            })
            .catch(() => {
              if (active) setPdfOutline([]);
            });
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
  const rawMargin = Math.max(0.2, Math.min(2.0, prefs.marginScale ?? 1.0));
  const stageW = Math.max(320, stageDims.w || 390);
  const marginRatio = Math.max(0, (rawMargin - 0.2) / 1.8);
  const maxSidePad = Math.max(44, Math.round(stageW * 0.22));
  const padX = Math.round(12 + Math.pow(marginRatio, 1.35) * (maxSidePad - 12));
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

      const modeKey = `${item.id}:paginated`;
      if (restoredModeKeyRef.current !== modeKey) {
        restoredModeKeyRef.current = modeKey;
        let target = 0;
        let resolvedByBlock = false;
        if (typeof item.lastBlockIndex === 'number' && item.lastBlockIndex > 0) {
          const blkEl = el.querySelector(`[data-block-idx="${item.lastBlockIndex}"]`) as HTMLElement | null;
          if (blkEl && reflowStride > 0) {
            target = Math.floor(blkEl.offsetLeft / reflowStride);
            resolvedByBlock = true;
          }
        }
        if (!resolvedByBlock && typeof item.lastScrollRatio === 'number' && item.lastScrollRatio > 0.01) {
          target = Math.round(item.lastScrollRatio * Math.max(0, total - 1));
        } else if (!resolvedByBlock && item.lastPage && item.lastPage > 1) {
          target = item.lastPage - 1;
        }
        setReflowPage(Math.max(0, Math.min(target, total - 1)));
      } else {
        setReflowPage((cur) => Math.min(cur, total - 1));
      }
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

  // Restore exact reading checkpoint in Scroll mode (prefers device-independent lastBlockIndex, falls back to lastScrollRatio)
  useEffect(() => {
    if (showOriginalPdf || isPaginatedReflow || isMediaOnly) return;
    const modeKey = `${item.id}:scroll`;
    if (restoredModeKeyRef.current === modeKey) return;

    const applyScrollRestore = () => {
      const stage = stageRef.current;
      if (!stage) return;
      let applied = false;
      if (typeof item.lastBlockIndex === 'number' && item.lastBlockIndex > 0) {
        const blkEl = stage.querySelector(`[data-block-idx="${item.lastBlockIndex}"]`) as HTMLElement | null;
        if (blkEl) {
          stage.scrollTop = Math.max(0, blkEl.offsetTop - 18);
          applied = true;
        }
      }
      if (!applied && typeof item.lastScrollRatio === 'number' && item.lastScrollRatio > 0.01) {
        const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight);
        stage.scrollTop = Math.round(item.lastScrollRatio * maxScroll);
      }
    };

    const rafId = window.requestAnimationFrame(() => {
      applyScrollRestore();
      restoredModeKeyRef.current = modeKey;
    });
    const settleTimer = window.setTimeout(applyScrollRestore, 180);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
    };
  }, [item.id, showOriginalPdf, isPaginatedReflow, isMediaOnly, item.blocks]);

  // Flush any pending scroll checkpoint when leaving Reader or switching materials
  useEffect(() => {
    return () => {
      if (scrollSaveTimerRef.current) {
        window.clearTimeout(scrollSaveTimerRef.current);
        scrollSaveTimerRef.current = null;
      }
      if (lastScrollSnapshotRef.current) {
        onUpdateProgress(lastScrollSnapshotRef.current);
        lastScrollSnapshotRef.current = null;
      }
    };
  }, [item.id]);

  // Detect the first visible paragraph block & opening phrase at the reader's current spot (for cross-device sync & bookmarks)
  const detectCurrentSpot = (): { blockIndex?: number; snippet?: string; scrollRatio?: number } => {
    if (showOriginalPdf) {
      const total = pdfDoc?.numPages || item.totalPages || 1;
      return {
        scrollRatio: total > 1 ? Number(((pdfPage - 1) / (total - 1)).toFixed(4)) : 0,
        snippet: `Page ${pdfPage} of ${total}`,
      };
    }
    if (isPaginatedReflow) {
      const container = reflowContentRef.current;
      const total = Math.max(1, reflowTotalPages);
      const ratio = total > 1 ? Number((reflowPage / (total - 1)).toFixed(4)) : 0;
      if (!container) return { scrollRatio: ratio };
      const minX = reflowPage * reflowStride - 16;
      const blocks = container.querySelectorAll('[data-block-idx]');
      for (let i = 0; i < blocks.length; i++) {
        const el = blocks[i] as HTMLElement;
        if (el.offsetLeft + el.offsetWidth >= minX && el.offsetLeft >= minX - reflowColW * 0.4) {
          const idx = Number(el.getAttribute('data-block-idx') || 0);
          const rawTxt = (el.textContent || '').replace(/\s+/g, ' ').trim();
          const words = rawTxt.split(' ').slice(0, 9).join(' ');
          return { blockIndex: idx, snippet: words || undefined, scrollRatio: ratio };
        }
      }
      return { scrollRatio: ratio };
    }
    const stage = stageRef.current;
    if (!stage) return {};
    const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight);
    const ratio = maxScroll > 10 ? Math.min(1, Math.max(0, stage.scrollTop / maxScroll)) : 0;
    const blocks = stage.querySelectorAll('[data-block-idx]');
    const threshold = stage.scrollTop + 26;
    for (let i = 0; i < blocks.length; i++) {
      const el = blocks[i] as HTMLElement;
      if (el.offsetTop + el.offsetHeight >= threshold) {
        const idx = Number(el.getAttribute('data-block-idx') || 0);
        const rawTxt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const words = rawTxt.split(' ').slice(0, 9).join(' ');
        return { blockIndex: idx, snippet: words || undefined, scrollRatio: Number(ratio.toFixed(4)) };
      }
    }
    return { scrollRatio: Number(ratio.toFixed(4)) };
  };

  // If Google Drive sync finishes AFTER opening this material and brings a newer cross-device checkpoint,
  // auto-jump if user hasn't navigated yet, or show a quiet one-tap Resume pill!
  useEffect(() => {
    const incomingTs = item.lastReadAt || '';
    if (!incomingTs || incomingTs === initialLastReadAtRef.current) return;
    const incomingMs = Date.parse(incomingTs);
    const prevMs = Date.parse(initialLastReadAtRef.current || '');
    if (!Number.isFinite(incomingMs) || (Number.isFinite(prevMs) && incomingMs <= prevMs + 1500)) {
      return;
    }
    initialLastReadAtRef.current = incomingTs;
    const targetInfo = {
      page: item.lastPage,
      blockIndex: item.lastBlockIndex,
      scrollRatio: item.lastScrollRatio,
      progress: item.progress,
      device: item.lastReadDevice,
    };
    if (!userNavigatedRef.current) {
      // Automatically jump to the newer synced location seamlessly!
      if (showOriginalPdf && pdfDoc && item.lastPage) {
        setPdfPage(Math.min(Math.max(1, item.lastPage), pdfDoc.numPages));
      } else if (isPaginatedReflow) {
        const el = reflowContentRef.current;
        if (el && typeof item.lastBlockIndex === 'number' && item.lastBlockIndex > 0) {
          const blkEl = el.querySelector(`[data-block-idx="${item.lastBlockIndex}"]`) as HTMLElement | null;
          if (blkEl && reflowStride > 0) {
            setReflowPage(Math.max(0, Math.min(reflowTotalPages - 1, Math.floor(blkEl.offsetLeft / reflowStride))));
            return;
          }
        }
        if (typeof item.lastScrollRatio === 'number') {
          setReflowPage(Math.max(0, Math.min(reflowTotalPages - 1, Math.round(item.lastScrollRatio * Math.max(0, reflowTotalPages - 1)))));
        }
      } else {
        const stage = stageRef.current;
        if (stage) {
          const blkEl =
            typeof item.lastBlockIndex === 'number' && item.lastBlockIndex > 0
              ? (stage.querySelector(`[data-block-idx="${item.lastBlockIndex}"]`) as HTMLElement | null)
              : null;
          if (blkEl) stage.scrollTop = Math.max(0, blkEl.offsetTop - 18);
          else if (typeof item.lastScrollRatio === 'number') {
            stage.scrollTop = Math.round(item.lastScrollRatio * Math.max(0, stage.scrollHeight - stage.clientHeight));
          }
        }
      }
      return;
    }
    setRemoteResumeBanner(targetInfo);
  }, [item.lastReadAt, item.lastPage, item.lastBlockIndex, item.lastScrollRatio, item.progress, item.lastReadDevice]);

  // Save checkpoint for Original PDF and Paginated Reflow ONLY after the user actually navigates (never clobbers on mount!)
  useEffect(() => {
    if (!userNavigatedRef.current) return;
    let snapshot: ReadingCheckpoint | null = null;
    if (showOriginalPdf && pdfDoc) {
      const total = pdfDoc.numPages;
      snapshot = {
        page: pdfPage,
        totalPages: total,
        scrollRatio: total > 1 ? Number(((pdfPage - 1) / (total - 1)).toFixed(4)) : 0,
        progress: total > 0 ? Math.min(100, Math.round((pdfPage / total) * 100)) : item.progress,
        deviceLabel,
      };
    } else if (isPaginatedReflow && restoredModeKeyRef.current === `${item.id}:paginated`) {
      const total = Math.max(1, reflowTotalPages);
      const spot = detectCurrentSpot();
      snapshot = {
        page: reflowPage + 1,
        totalPages: total,
        blockIndex: spot.blockIndex,
        scrollRatio: total > 1 ? Number((reflowPage / (total - 1)).toFixed(4)) : 0,
        progress: Math.min(100, Math.round(((reflowPage + 1) / total) * 100)),
        deviceLabel,
      };
    }
    if (!snapshot) return;
    lastScrollSnapshotRef.current = snapshot;
    const tId = window.setTimeout(() => {
      if (lastScrollSnapshotRef.current === snapshot) {
        onUpdateProgress(snapshot);
        lastScrollSnapshotRef.current = null;
      }
    }, 300);
    return () => window.clearTimeout(tId);
  }, [pdfPage, pdfDoc, showOriginalPdf, isPaginatedReflow, reflowPage, reflowTotalPages]);

  const handleStageScroll = () => {
    if (showOriginalPdf || isPaginatedReflow || isMediaOnly) return;
    if (restoredModeKeyRef.current !== `${item.id}:scroll`) return;
    const stage = stageRef.current;
    if (!stage) return;

    const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight);
    const ratio = maxScroll > 10 ? Math.min(1, Math.max(0, stage.scrollTop / maxScroll)) : 0;

    // Identify the first visible content block so the checkpoint transfers accurately between Pixel Fold and iPad!
    let topBlockIdx = 0;
    const blocks = stage.querySelectorAll('[data-block-idx]');
    const threshold = stage.scrollTop + 26;
    for (let i = 0; i < blocks.length; i++) {
      const el = blocks[i] as HTMLElement;
      if (el.offsetTop + el.offsetHeight >= threshold) {
        topBlockIdx = Number(el.getAttribute('data-block-idx') || 0);
        break;
      }
    }

    userNavigatedRef.current = true;
    const progress = maxScroll <= 20 ? 100 : Math.min(100, Math.round(ratio * 100));
    setScrollPct(Math.round(ratio * 100));
    const snapshot: ReadingCheckpoint = {
      blockIndex: topBlockIdx,
      scrollRatio: Number(ratio.toFixed(4)),
      progress,
      deviceLabel,
    };
    lastScrollSnapshotRef.current = snapshot;

    if (scrollSaveTimerRef.current) window.clearTimeout(scrollSaveTimerRef.current);
    scrollSaveTimerRef.current = window.setTimeout(() => {
      scrollSaveTimerRef.current = null;
      if (lastScrollSnapshotRef.current) {
        onUpdateProgress(lastScrollSnapshotRef.current);
      }
    }, 280);
  };

  const scrollPdfVerticalToPage = (targetPage: number, smooth = false) => {
    const container = pdfVScrollRef.current;
    if (!container) return;
    const slot = container.querySelector(`[data-pdf-slot="${targetPage}"]`) as HTMLElement | null;
    if (slot) {
      container.scrollTo({ top: Math.max(0, slot.offsetTop - 6), behavior: smooth ? 'smooth' : 'auto' });
    }
  };

  useEffect(() => {
    if (!isPdfScroll || !pdfDoc) return;
    const key = `${item.id}:pdf-scroll`;
    if (pdfVScrollRestoredRef.current === key) return;
    pdfVScrollRestoredRef.current = key;
    window.requestAnimationFrame(() => scrollPdfVerticalToPage(pdfPage, false));
  }, [isPdfScroll, pdfDoc, item.id]);

  const handlePdfVerticalScroll = () => {
    if (!isPdfScroll || !pdfDoc || !pdfVScrollRef.current) return;
    const container = pdfVScrollRef.current;
    const midY = container.scrollTop + container.clientHeight * 0.35;
    const slots = container.querySelectorAll('[data-pdf-slot]');
    let detected = pdfPage;
    for (let i = 0; i < slots.length; i++) {
      const el = slots[i] as HTMLElement;
      if (el.offsetTop + el.offsetHeight >= midY) {
        detected = Number(el.getAttribute('data-pdf-slot') || 1);
        break;
      }
    }
    if (detected !== pdfPage && detected >= 1 && detected <= pdfDoc.numPages) {
      userNavigatedRef.current = true;
      setPdfPage(detected);
    }
  };

  const handleConvertCurrentPdfViaOcr = async () => {
    if (!onCreateOcrArticle || pdfOcrBusy) return;
    if (koshSession.accessMode === 'locked') {
      notify('Unlock AI Keys first to run PDF OCR.');
      onOpenKosh();
      return;
    }
    setPdfOcrBusy(true);
    setHudVisible(false);
    notify('Rendering scanned PDF pages for OCR…');
    try {
      const blob = await loadFileBlob(item.id);
      if (!blob) throw new Error('Local PDF file not found.');
      const rendered = await renderPdfPagesToOcrDataUrls(blob, {
        maxPages: 12,
        onProgress: (m) => notify(m),
      });
      const ocrRes = await koshOcrImagesToArticle(
        rendered.dataUrls,
        { fallbackTitle: item.title },
        catalog,
        koshPrefs,
        koshSession,
        { onProgress: (m) => notify(m) }
      );
      onCreateOcrArticle({
        title: ocrRes.title || item.title,
        author: ocrRes.author || item.author,
        description: ocrRes.description || item.description,
        blocks: ocrRes.blocks,
        tags: item.tags,
      });
      notify('Created clean readable text article via OCR!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'PDF OCR failed.');
    }
    setPdfOcrBusy(false);
  };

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
    userNavigatedRef.current = true;
    if (showOriginalPdf && pdfDoc) {
      setPdfPage((cur) => (dir === 'next' ? computeNextPdfPage(cur) : computePrevPdfPage(cur)));
      if (pdfScrollRef.current) pdfScrollRef.current.scrollTop = 0;
    } else if (isPaginatedReflow) {
      setReflowPage((cur) => (dir === 'next' ? Math.min(reflowTotalPages - 1, cur + 1) : Math.max(0, cur - 1)));
    }
  };

  const animateCurl = (dir: 'next' | 'prev', fromProgress: number, toProgress: number, commitOnDone: boolean) => {
    if (curlRafRef.current) window.cancelAnimationFrame(curlRafRef.current);
    const start = performance.now();
    const duration = Math.max(150, Math.round(Math.abs(toProgress - fromProgress) * 320));

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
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
    setEditingHighlightId(null);
    animateCurl(dir, 0.02, 1, true);
  };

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
        if (editingHighlightId) setEditingHighlightId(null);
        else if (selectionState) setSelectionState(null);
        else if (railOpen) { setRailOpen(false); setActivePanel('none'); }
        else if (hudVisible) setHudVisible(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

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

  const currentLogicalPage = showOriginalPdf ? pdfPage : isPaginatedReflow ? reflowPage + 1 : 1;

  // Clear OS selection immediately when entering On-Page Annotation mode
  useEffect(() => {
    if (sketchMode) {
      setSelectionState(null);
      setEditingHighlightId(null);
      try { window.getSelection()?.removeAllRanges(); } catch {}
    }
  }, [sketchMode]);

  // Mobile-proof selectionchange listener (Android Chrome & iPad Safari)
  useEffect(() => {
    if (sketchMode) return;
    let timer: number | undefined;

    const readSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const txt = sel.toString().trim();
      if (txt.length < 2) return;

      const stage = stageRef.current;
      const anchorNode = sel.anchorNode;
      if (!stage || !anchorNode || !stage.contains(anchorNode)) return;

      const anchorEl = anchorNode.nodeType === 1 ? (anchorNode as HTMLElement) : anchorNode.parentElement;
      const pdfFrame = anchorEl?.closest('.pdf-page-frame') as HTMLElement | null;

      // Check if user re-selected already-highlighted text -> open Highlight Style Box directly!
      const cleanSel = txt.toLowerCase().replace(/\s+/g, ' ');
      if (pdfFrame) {
        const pageAttr = Number(pdfFrame.getAttribute('data-pdf-page') || currentLogicalPage);
        const existing = item.highlights.find(
          (h) =>
            h.pageNumber === pageAttr &&
            (h.quote.toLowerCase().includes(cleanSel) || cleanSel.includes(h.quote.toLowerCase()))
        );
        if (existing) {
          setSelectionState(null);
          setEditingHighlightId(existing.id);
          return;
        }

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
            rects.push({ x: Math.max(0, x), y: Math.max(0, y), w: Math.min(100, w), h: Math.min(100, h) });
          }
        }
        setEditingHighlightId(null);
        setSelectionState({ text: txt, pIdx: 0, pageNum: pageAttr, rects });
        return;
      }

      const range = sel.getRangeAt(0);
      const blockEls = Array.from(stage.querySelectorAll('[data-block-idx]')) as HTMLElement[];
      const segments: Array<{ pIdx: number; text: string }> = [];

      for (const blkEl of blockEls) {
        try {
          if (!range.intersectsNode(blkEl)) continue;
          const sub = document.createRange();
          sub.selectNodeContents(blkEl);
          if (range.compareBoundaryPoints(Range.START_TO_START, sub) > 0) {
            sub.setStart(range.startContainer, range.startOffset);
          }
          if (range.compareBoundaryPoints(Range.END_TO_END, sub) < 0) {
            sub.setEnd(range.endContainer, range.endOffset);
          }
          const segText = sub.toString().replace(/\s+/g, ' ').trim();
          const idxNum = Number(blkEl.getAttribute('data-block-idx') || 0);
          if (segText.length >= 2) {
            segments.push({ pIdx: idxNum, text: segText });
          }
        } catch {
          // Skip out-of-tree node
        }
      }

      const primaryIdx = segments[0]?.pIdx ?? Number((anchorEl?.closest('[data-block-idx]') as HTMLElement | null)?.getAttribute('data-block-idx') || 0);
      const primaryClean = (segments[0]?.text || cleanSel).toLowerCase();
      const existing = item.highlights.find(
        (h) =>
          h.paragraphIndex === primaryIdx &&
          (h.quote.toLowerCase().includes(primaryClean) || primaryClean.includes(h.quote.toLowerCase()))
      );
      if (existing) {
        setSelectionState(null);
        setEditingHighlightId(existing.id);
        return;
      }

      setEditingHighlightId(null);
      setSelectionState({
        text: txt.replace(/\s+/g, ' ').trim(),
        pIdx: primaryIdx,
        pageNum: currentLogicalPage,
        segments: segments.length > 0 ? segments : undefined,
      });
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
  }, [sketchMode, currentLogicalPage, item.highlights]);

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (sketchMode || curl.active) return;
    if (Date.now() - lastSwipeEndedAtRef.current < 260) return;
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length > 0) return;

    if (editingHighlightId) {
      setEditingHighlightId(null);
      return;
    }
    if (railOpen || activePanel !== 'none') {
      setRailOpen(false);
      setActivePanel('none');
      return;
    }

    const target = e.target as HTMLElement;
    if (target.closest('button, input, video, iframe, a, mark, table, figure, .pdf-hl-rect, .selection-popup, .lookup-card, .inline-summary-card')) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const relY = e.clientY - rect.top;
    const relFromBottom = rect.bottom - e.clientY;
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);

    // Full-width top 120px (or 15% viewport) strip ALWAYS toggles HUD and NEVER curls a page accidentally!
    const topHudBand = Math.max(120, Math.round(rect.height * 0.15));
    if (relY <= topHudBand) {
      setHudVisible((v) => !v);
      return;
    }

    const now = Date.now();
    if (showOriginalPdf && now - lastTapAtRef.current < 300) {
      lastTapAtRef.current = 0;
      setPdfZoom((z) => (z > 1.1 ? 1.0 : 1.65));
      return;
    }
    lastTapAtRef.current = now;

    if (curlEnabled && pdfZoom <= 1.05 && relFromBottom > 48 && relX < 0.18) {
      triggerCurlTurn('prev');
    } else if (curlEnabled && pdfZoom <= 1.05 && relFromBottom > 48 && relX > 0.82) {
      triggerCurlTurn('next');
    } else {
      setHudVisible((v) => !v);
    }
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (sketchMode) return;
    if (e.touches.length === 2 && showOriginalPdf) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      gestureRef.current = {
        startX: 0, startY: 0, mode: 'pinch', pinchStartDist: Math.max(10, dist), pinchStartZoom: pdfZoom, curlDir: 'next', curlProgress: 0,
      };
      return;
    }
    if (e.touches.length === 1 && curlEnabled) {
      gestureRef.current = {
        startX: e.touches[0].clientX, startY: e.touches[0].clientY, mode: 'idle', pinchStartDist: 0, pinchStartZoom: pdfZoom, curlDir: 'next', curlProgress: 0,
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
      setPdfZoom(Math.min(2.6, Math.max(1.0, Number((g.pinchStartZoom * (dist / Math.max(10, g.pinchStartDist))).toFixed(2)))));
      return;
    }

    if (e.touches.length !== 1 || !curlEnabled || pdfZoom > 1.08) return;
    const dx = e.touches[0].clientX - g.startX;
    const dy = e.touches[0].clientY - g.startY;

    if (g.mode === 'idle') {
      const stageTop = stageRef.current?.getBoundingClientRect().top ?? 0;
      const topGuard = Math.max(104, Math.round(stageDims.h * 0.12));
      if (g.startY - stageTop <= topGuard) {
        return;
      }
      if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) {
        g.mode = 'scroll';
        return;
      }
      if (Math.abs(dx) > 24 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        const dir: 'next' | 'prev' = dx < 0 ? 'next' : 'prev';
        if (!canTurn(dir)) { g.mode = 'scroll'; return; }
        g.mode = 'curl';
        g.curlDir = dir;
        setHudVisible(false);
        setSelectionState(null);
        setEditingHighlightId(null);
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
      lastSwipeEndedAtRef.current = Date.now();
      const commit = g.curlProgress >= 0.24;
      animateCurl(g.curlDir, g.curlProgress, commit ? 1 : 0, commit);
    }
    g.mode = 'idle';
  };

  // Reflow-stage SVG ink handlers (PDF uses page-anchored ink inside PdfPageCanvas!)
  const pageSketches = useMemo(
    () => item.sketches.filter((s) => (s.pageNumber || 1) === currentLogicalPage),
    [item.sketches, currentLogicalPage]
  );

  const eraseNearPoint = (px: number, py: number) => {
    for (const st of pageSketches) {
      if (isPointNearStroke(px, py, st, 3.2)) {
        onEraseSketch(st.id);
        return;
      }
    }
  };

  const handleReflowPointerDown = (e: React.PointerEvent<Element>) => {
    const isApplePencil = e.pointerType === 'pen';
    if (!sketchMode && !isApplePencil) return;
    if (isApplePencil && !sketchMode) {
      setSketchMode(true);
      setActivePanel('none');
      setRailOpen(false);
      setHudVisible(false);
    }
    const svg = svgRef.current;
    if (!svg) return;
    e.preventDefault();
    e.stopPropagation();
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch {}
    const rect = svg.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100;

    if (markupTool === 'eraser') {
      eraseNearPoint(x, y);
      drawingRef.current = { id: 'eraser', pageNumber: currentLogicalPage, color: '', width: 0, widthUnit: 'px', points: [{ x, y }] };
      return;
    }

    const isHl = markupTool === 'highlighter';
    const swPx = isHl ? markerWidthPx : penWidthPx;
    const color = isHl ? markerColor : penColor;

    const stroke: SketchStroke = {
      id: `sk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      pageNumber: currentLogicalPage,
      tool: markupTool,
      color,
      width: swPx,
      widthUnit: 'px',
      opacity: isHl ? (prefs.theme === 'dark' ? 0.38 : 0.34) : 0.96,
      points: [{ x, y }],
    };
    drawingRef.current = stroke;
    setLiveStroke({ ...stroke, points: [{ x, y }] });
  };

  const handleReflowPointerMove = (e: React.PointerEvent<Element>) => {
    if (!drawingRef.current || !svgRef.current) return;
    e.preventDefault();
    const rect = svgRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100;
    if (drawingRef.current.id === 'eraser') {
      eraseNearPoint(x, y);
      return;
    }
    const pts = drawingRef.current.points;
    if (drawingRef.current.tool === 'highlighter' && markerStraight && pts.length >= 1) {
      const origin = pts[0];
      const dx = Math.abs(x - origin.x);
      const dy = Math.abs(y - origin.y);
      const snapped = dx >= dy ? { x, y: origin.y } : { x: origin.x, y };
      drawingRef.current.points = [origin, snapped];
      setLiveStroke({ ...drawingRef.current, points: [origin, snapped] });
      return;
    }
    const prev = pts[pts.length - 1];
    if (prev && Math.hypot(x - prev.x, y - prev.y) < 0.12) return;
    pts.push({ x, y });
    setLiveStroke({ ...drawingRef.current, points: [...pts] });
  };

  const handleReflowPointerUp = () => {
    if (drawingRef.current && drawingRef.current.id !== 'eraser' && drawingRef.current.points.length >= 1) {
      onAddSketchStroke({ ...drawingRef.current, points: [...drawingRef.current.points] });
    }
    drawingRef.current = null;
    setLiveStroke(null);
  };

  const voiceRateRef = useRef<number>(prefs.voiceRate || 1.0);
  const voiceLangRef = useRef<'source' | 'en' | 'hi'>(prefs.voiceLang || 'source');
  const voiceSpeakerRef = useRef<string>(prefs.voiceSpeaker || '');
  const voicePrefetchRef = useRef<{ idx: number; runId: number; promise: Promise<{ audioUri: string; engineLabel: string } | null> } | null>(null);
  const [voiceActiveModelLabel, setVoiceActiveModelLabel] = useState<string>('');

  const ttsBinding = koshPrefs.bindings.tts || { providerId: 'google', modelId: 'gemini-3.8-flash-lite-tts' };
  const ttsProviderId = canonicalProviderId(ttsBinding.providerId || 'google');
  const ttsModelId = ttsBinding.modelId || 'gemini-3.8-flash-lite-tts';
  const ttsVoiceOptions = getVoiceOptionsForTtsBinding(ttsProviderId, ttsModelId);
  const ttsIsLocal = ttsProviderId === 'local' || ttsModelId === 'device-voice';
  const ttsKeyReady = !ttsIsLocal && Boolean(koshSession.keys[ttsProviderId]);

  useEffect(() => {
    const rate = Math.min(2.0, Math.max(0.7, Number(prefs.voiceRate || 1.0)));
    voiceRateRef.current = rate;
    if (voiceAudioRef.current) {
      try {
        voiceAudioRef.current.preservesPitch = true;
        voiceAudioRef.current.playbackRate = rate;
      } catch {
        // Ignore
      }
    }
  }, [prefs.voiceRate]);

  useEffect(() => {
    voiceLangRef.current = prefs.voiceLang || 'source';
  }, [prefs.voiceLang]);

  useEffect(() => {
    voiceSpeakerRef.current = prefs.voiceSpeaker || '';
  }, [prefs.voiceSpeaker]);

  const stopVoiceRead = () => {
    voiceRunIdRef.current += 1;
    voicePrefetchRef.current = null;
    try { window.speechSynthesis?.cancel(); } catch {}
    if (voiceAudioRef.current) {
      voiceAudioRef.current.pause();
      voiceAudioRef.current.src = '';
      voiceAudioRef.current = null;
    }
    setSpeaking(false);
    setVoicePaused(false);
    setVoiceLoading(false);
    setVoiceParaIdx(-1);
    setVoiceActiveModelLabel('');
  };

  useEffect(() => stopVoiceRead, [item.id]);

  const speakFromIndex = async (startIdx: number) => {
    const passages = item.paragraphs.filter((p) => p && p.trim().length > 1);
    if (passages.length === 0) {
      notify('No readable text passages in this material');
      return;
    }
    const clampedIdx = Math.max(0, Math.min(startIdx, passages.length - 1));
    stopVoiceRead();
    const runId = voiceRunIdRef.current;
    setSpeaking(true);
    setVoicePaused(false);

    const engine = prefs.voiceEngine || 'device';

    const playBrowserSpeech = (passage: string, idx: number) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        notify('Browser voice unavailable on this device');
        stopVoiceRead();
        return;
      }
      setVoiceActiveModelLabel('Device Voice ($0)');
      const utter = new SpeechSynthesisUtterance(passage);
      utter.rate = voiceRateRef.current;
      utter.lang = voiceLangRef.current === 'hi' ? 'hi-IN' : 'en-IN';
      utter.onend = () => {
        if (voiceRunIdRef.current === runId) playPassage(idx + 1);
      };
      utter.onerror = () => {
        if (voiceRunIdRef.current === runId) stopVoiceRead();
      };
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    };

    const playPassage = async (idx: number) => {
      if (voiceRunIdRef.current !== runId || idx >= passages.length) {
        if (voiceRunIdRef.current === runId) stopVoiceRead();
        return;
      }
      setVoiceParaIdx(idx);
      const passage = passages[idx];

      if (!showOriginalPdf && !isPaginatedReflow) {
        const el = stageRef.current?.querySelector(`[data-block-idx="${idx}"]`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }

      if (engine === 'kosh' && !ttsIsLocal) {
        setVoiceLoading(true);
        try {
          let synthPromise: Promise<{ audioUri: string; engineLabel: string } | null>;
          if (voicePrefetchRef.current && voicePrefetchRef.current.runId === runId && voicePrefetchRef.current.idx === idx) {
            synthPromise = voicePrefetchRef.current.promise;
            voicePrefetchRef.current = null;
          } else {
            synthPromise = koshSynthesizeSpeech(
              passage,
              voiceLangRef.current,
              koshPrefs,
              koshSession,
              voiceSpeakerRef.current || undefined
            );
          }

          const result = await synthPromise;
          if (voiceRunIdRef.current !== runId) return;
          setVoiceLoading(false);

          if (!result) {
            playBrowserSpeech(passage, idx);
            return;
          }

          setVoiceActiveModelLabel(result.engineLabel);
          const audio = new Audio(result.audioUri);
          audio.preservesPitch = true;
          audio.playbackRate = voiceRateRef.current;
          voiceAudioRef.current = audio;

          if (idx + 1 < passages.length) {
            const nextPassage = passages[idx + 1];
            const nextPromise = koshSynthesizeSpeech(
              nextPassage,
              voiceLangRef.current,
              koshPrefs,
              koshSession,
              voiceSpeakerRef.current || undefined
            ).catch(() => null);
            voicePrefetchRef.current = { idx: idx + 1, runId, promise: nextPromise };
          }

          audio.onended = () => {
            if (voiceRunIdRef.current === runId) playPassage(idx + 1);
          };
          audio.onerror = () => {
            if (voiceRunIdRef.current === runId) stopVoiceRead();
          };
          await audio.play();
        } catch (err) {
          setVoiceLoading(false);
          notify(err instanceof Error ? err.message : 'AI Voice failed — switch provider in AI Routing or use Device Voice');
          stopVoiceRead();
        }
        return;
      }

      playBrowserSpeech(passage, idx);
    };

    playPassage(clampedIdx);
  };

  const toggleVoicePause = () => {
    if (!speaking) {
      speakFromIndex(voiceParaIdx >= 0 ? voiceParaIdx : 0);
      return;
    }
    const engine = prefs.voiceEngine || 'device';
    if (engine === 'kosh' && voiceAudioRef.current) {
      if (voicePaused) {
        voiceAudioRef.current.playbackRate = voiceRateRef.current;
        voiceAudioRef.current.play().catch(() => {});
        setVoicePaused(false);
      } else {
        voiceAudioRef.current.pause();
        setVoicePaused(true);
      }
    } else if ('speechSynthesis' in window) {
      if (voicePaused) {
        window.speechSynthesis.resume();
        setVoicePaused(false);
      } else {
        window.speechSynthesis.pause();
        setVoicePaused(true);
      }
    }
  };

  const handleTypoPrefChange = (patch: Partial<ReaderPrefs>) => {
    onUpdatePrefs(patch);
    if (isPdfMaterial && sessionPdfMode === 'original') {
      notify('Saved for this document (Original PDF preserved)');
    }
  };


  const ytId = item.videoUrl ? extractYouTubeVideoId(item.videoUrl) : null;
  const ytEmbed = ytId ? `https://www.youtube.com/embed/${ytId}` : null;

  const contentBlocks = useMemo(() => {
    if (item.blocks && item.blocks.length > 0) return item.blocks;
    return item.paragraphs.map((text) => ({ type: 'p' as const, text }));
  }, [item.blocks, item.paragraphs]);

  const reflowHeadings = useMemo(() => {
    const out: Array<{ title: string; blockIdx: number; level: number }> = [];
    contentBlocks.forEach((b, idx) => {
      if ((b.type === 'h1' || b.type === 'h2' || b.type === 'h3') && b.text) {
        out.push({
          title: b.text.replace(/[*_`]/g, '').trim(),
          blockIdx: idx,
          level: b.type === 'h1' ? 0 : b.type === 'h2' ? 1 : 2,
        });
      }
    });
    return out;
  }, [contentBlocks]);

  const jumpToReflowBlock = (blockIdx: number) => {
    userNavigatedRef.current = true;
    if (isPaginatedReflow) {
      const targetEl = reflowContentRef.current?.querySelector(`[data-block-idx="${blockIdx}"]`) as HTMLElement | null;
      if (targetEl && reflowStride > 0) {
        const pageIdx = Math.max(0, Math.min(reflowTotalPages - 1, Math.floor(targetEl.offsetLeft / reflowStride)));
        setReflowPage(pageIdx);
      }
    } else {
      const targetEl = stageRef.current?.querySelector(`[data-block-idx="${blockIdx}"]`);
      targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    setRailOpen(false);
    setActivePanel('none');
  };

  const totalPagesDisplay = showOriginalPdf && pdfDoc ? pdfDoc.numPages : isPaginatedReflow ? reflowTotalPages : 1;
  const pctDisplay = totalPagesDisplay > 0 ? Math.min(100, Math.round((currentLogicalPage / totalPagesDisplay) * 100)) : item.progress;
  const pageLabel =
    showOriginalPdf && visiblePdfPages.length === 2
      ? `Pages ${visiblePdfPages[0]}–${visiblePdfPages[1]} of ${totalPagesDisplay}`
      : `Page ${currentLogicalPage} of ${totalPagesDisplay}`;

  const isSans = SANS_FONTS.some((f) => f.key === prefs.fontFamily);
  const paperStyle: React.CSSProperties = {
    fontFamily: `'${prefs.fontFamily}', ${isSans ? 'system-ui, sans-serif' : 'Georgia, serif'}`,
    fontSize: `${(17 * prefs.fontSizePct) / 100}px`,
    lineHeight: prefs.lineHeight,
    textAlign: prefs.justify ? 'justify' : 'left',
    filter: `brightness(${prefs.brightness}%)`,
  };

  const paginatedH = Math.max(200, stageDims.h - 14);
  const pdfMaxH = isPdfFullScreen
    ? Math.max(240, stageDims.h)
    : Math.max(240, stageDims.h - 16);
  const pdfMaxW = isPdfFullScreen
    ? visiblePdfPages.length === 2
      ? Math.max(160, Math.floor((stageDims.w - 10) / 2))
      : Math.max(220, stageDims.w)
    : visiblePdfPages.length === 2
    ? Math.max(160, Math.floor((stageDims.w - 48) / 2))
    : Math.max(220, stageDims.w - 20);

  const curlP = Math.min(1, Math.max(0, curl.progress));
  const foldX = curl.dir === 'next' ? (1 - curlP) * 100 : curlP * 100;
  const shiftPct = foldX - 100;
  const curlCurve = Math.sin(curlP * Math.PI);
  const curlBackW = Math.min(foldX, Math.max(0, curlCurve * 17.5));
  const castShadowW = Math.max(0, curlCurve * 11.5);
  const curlAlpha = Math.min(1, curlCurve * 2.4);


  const handlePlayInlineVideo = async (blkIdx: number, blobKey?: string) => {
    if (blobKey && !offlineVideoUrls[blkIdx]) {
      try {
        const blob = await loadFileBlob(blobKey);
        if (blob) {
          const objUrl = URL.createObjectURL(blob);
          setOfflineVideoUrls((prev) => ({ ...prev, [blkIdx]: objUrl }));
        }
      } catch {
        // Fallback to streaming URL
      }
    }
    setPlayingVideoIdxs((prev) => ({ ...prev, [blkIdx]: true }));
  };

  const handleSaveInlineVideoOffline = async (blkIdx: number, videoUrl: string) => {
    if (savingVideoIdx !== null) return;
    setSavingVideoIdx(blkIdx);
    notify('Downloading video clip for offline playback…');
    try {
      const blob = await fetchBinaryBlobOffline(videoUrl, 'video/mp4');
      if (blob.size > 45 * 1024 * 1024) {
        notify('Clip is larger than 45 MB — stream online instead to keep storage light.');
        setSavingVideoIdx(null);
        return;
      }
      const key = `vid-${item.id}-${blkIdx}`;
      await saveFileBlob(key, blob);
      const objUrl = URL.createObjectURL(blob);
      setOfflineVideoUrls((prev) => ({ ...prev, [blkIdx]: objUrl }));
      onMarkVideoBlockOffline?.(blkIdx, key);
      notify(`Saved clip offline (${(blob.size / (1024 * 1024)).toFixed(1)} MB)`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not save clip offline (host may block downloads).');
    }
    setSavingVideoIdx(null);
  };

  const blocksMarkup = useMemo(() => (
    <>
      <header className="doc-header">
        <div className="doc-kicker">
          {item.materialType} · {item.tags.length > 0 ? item.tags.join(' · ') : 'Library'}
        </div>
        <h2 className="doc-title">{item.title}</h2>
        <div className="doc-author">{item.author}</div>

        {/* Quiet Collapsible Summary Strip (expands saved brief or launches SummaryModal) */}
        {item.summary && (
          <div className="inline-summary-row" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="inline-summary-pill"
              onClick={() => setInlineSummaryOpen((v) => !v)}
            >
              {inlineSummaryOpen ? '▾ Hide Summary' : '▸ Summary & Takeaways'}
            </button>
          </div>
        )}

        {item.summary && inlineSummaryOpen && (
          <div className="inline-summary-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span className="section-kicker" style={{ color: 'var(--terracotta)' }}>READING BRIEF</span>
              <button type="button" className="text-btn" style={{ fontSize: 11 }} onClick={onOpenSummary}>
                Edit / Refresh
              </button>
            </div>
            <p className="inline-summary-overview">{item.summary.overview}</p>
            {item.summary.takeaways.length > 0 && (
              <ul className="inline-summary-list">
                {item.summary.takeaways.map((tk, i) => <li key={i}>{tk}</li>)}
              </ul>
            )}
          </div>
        )}
      </header>

      {contentBlocks.map((blk, idx) => {
        if (blk.type === 'hr') return <hr key={idx} className="doc-hr" />;
        if (blk.type === 'img' && (blk.cachedSrc || blk.src)) {
          const resolvedImgSrc = blk.cachedSrc || blk.src!;
          return (
            <figure key={idx} className="doc-figure" onClick={(e) => e.stopPropagation()}>
              <img
                src={resolvedImgSrc}
                alt={blk.alt || 'Diagram'}
                className="doc-inline-img zoomable"
                onClick={() => {
                  setDiagramZoomed(false);
                  setPreviewDiagram({ src: resolvedImgSrc, caption: blk.caption || blk.alt });
                }}
              />
              {blk.caption && <figcaption className="doc-figcaption">{blk.caption}</figcaption>}
            </figure>
          );
        }
        if (blk.type === 'code' && blk.text) {
          return (
            <div key={idx} data-block-idx={idx} className="doc-code-card" onClick={(e) => e.stopPropagation()}>
              <div className="doc-code-bar">
                <span className="doc-code-lang">{blk.language || 'code'}</span>
                <button
                  type="button"
                  className="doc-code-copy-btn"
                  onClick={() => {
                    navigator.clipboard?.writeText(blk.text || '').then(
                      () => notify('Code copied'),
                      () => notify('Could not access clipboard')
                    );
                  }}
                >
                  Copy
                </button>
              </div>
              <pre className="doc-code-pre"><code>{blk.text}</code></pre>
            </div>
          );
        }
        if (blk.type === 'video' && (blk.videoUrl || blk.embedUrl)) {
          const isPlaying = Boolean(playingVideoIdxs[idx]);
          const localObjUrl = offlineVideoUrls[idx];
          const poster = blk.cachedPosterUrl || blk.posterUrl;
          const isDirectMp4 = Boolean(blk.videoUrl && !blk.embedUrl);
          return (
            <figure key={idx} data-block-idx={idx} className="doc-video-card" onClick={(e) => e.stopPropagation()}>
              <div className="doc-video-frame">
                {isPlaying ? (
                  localObjUrl || isDirectMp4 ? (
                    <video
                      src={localObjUrl || blk.videoUrl}
                      poster={poster}
                      controls
                      playsInline
                      autoPlay
                      className="doc-video-player"
                    />
                  ) : (
                    <iframe
                      src={blk.embedUrl}
                      title={blk.caption || 'Embedded Video'}
                      className="doc-video-player"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  )
                ) : (
                  <button
                    type="button"
                    className="doc-video-poster-btn"
                    onClick={() => handlePlayInlineVideo(idx, blk.offlineBlobKey)}
                    aria-label={`Play ${blk.caption || 'video'}`}
                  >
                    {poster ? (
                      <img src={poster} alt={blk.caption || 'Video thumbnail'} className="doc-video-poster-img" />
                    ) : (
                      <div className="doc-video-poster-fallback">▶</div>
                    )}
                    <span className="doc-video-play-badge">▶ Play</span>
                  </button>
                )}
              </div>
              <figcaption className="doc-video-foot">
                <span className="doc-video-cap">{blk.caption || 'Embedded Video'}</span>
                <div className="doc-video-actions">
                  {isDirectMp4 && blk.videoUrl && (
                    blk.offlineBlobKey ? (
                      <span className="doc-video-offline-chip">✓ Saved Offline</span>
                    ) : (
                      <button
                        type="button"
                        className="doc-video-mini-btn"
                        disabled={savingVideoIdx === idx}
                        onClick={() => handleSaveInlineVideoOffline(idx, blk.videoUrl!)}
                      >
                        {savingVideoIdx === idx ? 'Saving…' : '↓ Save Offline'}
                      </button>
                    )
                  )}
                  {(blk.videoUrl || blk.embedUrl) && (
                    <a
                      href={blk.videoUrl || blk.embedUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="doc-video-mini-btn"
                    >
                      ↗ Open
                    </a>
                  )}
                </div>
              </figcaption>
            </figure>
          );
        }
        if (blk.type === 'table' && blk.headers) {
          return (
            <div key={idx} className="doc-table-wrap" onClick={(e) => e.stopPropagation()}>
              <table className="doc-table">
                <thead>
                  <tr>
                    {blk.headers.map((h, hIdx) => (
                      <th key={hIdx}>{renderInlineHighlights(h, [], () => {})}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(blk.rows || []).map((row, rIdx) => (
                    <tr key={rIdx}>
                      {blk.headers!.map((_, cIdx) => (
                        <td key={cIdx}>{renderInlineHighlights(row[cIdx] || '', [], () => {})}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        const txt = blk.text || '';
        const blockHls = item.highlights.filter((h) => h.paragraphIndex === idx);
        const hasHit = inDocQuery.trim() && txt.toLowerCase().includes(inDocQuery.toLowerCase());
        const isNarrating = speaking && voiceParaIdx === idx;
        const cls = `doc-block doc-${blk.type} ${hasHit ? 'search-hit-p' : ''} ${isNarrating ? 'narrating-block' : ''}`;
        return (
          <div key={idx} data-block-idx={idx} className={cls}>
            {blk.type === 'li' ? '• ' : ''}
            {renderInlineHighlights(txt, blockHls, (h) => {
              setSelectionState(null);
              setEditingHighlightId(h.id);
            })}
          </div>
        );
      })}
    </>
  ), [
    item.materialType,
    item.tags,
    item.title,
    item.author,
    item.summary,
    item.highlights,
    inlineSummaryOpen,
    contentBlocks,
    playingVideoIdxs,
    offlineVideoUrls,
    savingVideoIdx,
    inDocQuery,
    speaking,
    voiceParaIdx,
  ]);

  const jumpToPage = (targetPage?: number) => {
    if (!targetPage) return;
    userNavigatedRef.current = true;
    if (showOriginalPdf && pdfDoc) {
      const clamped = Math.min(Math.max(1, targetPage), pdfDoc.numPages);
      setPdfPage(clamped);
      if (isPdfScroll) window.requestAnimationFrame(() => scrollPdfVerticalToPage(clamped, true));
    } else if (isPaginatedReflow) {
      setReflowPage(Math.min(Math.max(0, targetPage - 1), reflowTotalPages - 1));
    }
    setRailOpen(false);
    setActivePanel('none');
  };

  const goToStart = () => {
    userNavigatedRef.current = true;
    if (showOriginalPdf && pdfDoc) {
      setPdfPage(1);
      if (pdfScrollRef.current) pdfScrollRef.current.scrollTop = 0;
      if (pdfVScrollRef.current) pdfVScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (isPaginatedReflow) {
      setReflowPage(0);
    } else if (stageRef.current) {
      stageRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      setScrollPct(0);
    }
    setHudVisible(false);
    notify('Returned to start');
  };

  const jumpToPageBookmark = (bm: PageBookmark) => {
    userNavigatedRef.current = true;
    if (showOriginalPdf && pdfDoc && bm.pageNumber) {
      const clamped = Math.min(Math.max(1, bm.pageNumber), pdfDoc.numPages);
      setPdfPage(clamped);
      if (isPdfScroll) window.requestAnimationFrame(() => scrollPdfVerticalToPage(clamped, true));
    } else if (isPaginatedReflow) {
      if (typeof bm.blockIndex === 'number' && reflowContentRef.current && reflowStride > 0) {
        const el = reflowContentRef.current.querySelector(`[data-block-idx="${bm.blockIndex}"]`) as HTMLElement | null;
        if (el) {
          setReflowPage(Math.max(0, Math.min(reflowTotalPages - 1, Math.floor(el.offsetLeft / reflowStride))));
          setRailOpen(false);
          setActivePanel('none');
          return;
        }
      }
      if (bm.pageNumber) {
        setReflowPage(Math.min(Math.max(0, bm.pageNumber - 1), reflowTotalPages - 1));
      } else if (typeof bm.scrollRatio === 'number') {
        setReflowPage(Math.round(bm.scrollRatio * Math.max(0, reflowTotalPages - 1)));
      }
    } else if (stageRef.current) {
      const el =
        typeof bm.blockIndex === 'number'
          ? (stageRef.current.querySelector(`[data-block-idx="${bm.blockIndex}"]`) as HTMLElement | null)
          : null;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (typeof bm.scrollRatio === 'number') {
        stageRef.current.scrollTo({
          top: Math.round(bm.scrollRatio * Math.max(0, stageRef.current.scrollHeight - stageRef.current.clientHeight)),
          behavior: 'smooth',
        });
      }
    }
    setRailOpen(false);
    setActivePanel('none');
  };

  const jumpToHighlight = (h: HighlightItem) => {
    userNavigatedRef.current = true;
    if (showOriginalPdf && h.pageNumber) {
      jumpToPage(h.pageNumber);
      return;
    }
    if (typeof h.paragraphIndex === 'number' && h.paragraphIndex >= 0) {
      jumpToReflowBlock(h.paragraphIndex);
      return;
    }
    if (h.pageNumber) jumpToPage(h.pageNumber);
  };

  const pageBookmarks = item.pageBookmarks || [];
  const currentSpotBookmark = useMemo(() => {
    if (showOriginalPdf || isPaginatedReflow) {
      return pageBookmarks.find((b) => b.pageNumber === currentLogicalPage) || null;
    }
    return pageBookmarks.find((b) => typeof b.scrollRatio === 'number' && Math.abs(b.scrollRatio * 100 - scrollPct) < 5) || null;
  }, [pageBookmarks, showOriginalPdf, isPaginatedReflow, currentLogicalPage, scrollPct]);

  const handleToggleIntraBookmark = () => {
    if (currentSpotBookmark) {
      onDeletePageBookmark(currentSpotBookmark.id);
      notify('Removed spot bookmark');
      return;
    }
    const spot = detectCurrentSpot();
    const label = showOriginalPdf
      ? `Page ${pdfPage}`
      : isPaginatedReflow
      ? `Page ${currentLogicalPage}${spot.snippet ? ` · ${spot.snippet.slice(0, 34)}` : ''}`
      : spot.snippet
      ? `${spot.snippet.slice(0, 42)}`
      : `${scrollPct}% into article`;
    onAddPageBookmark({
      label,
      snippet: spot.snippet,
      pageNumber: showOriginalPdf || isPaginatedReflow ? currentLogicalPage : undefined,
      blockIndex: spot.blockIndex,
      scrollRatio: spot.scrollRatio,
    });
    notify(`Bookmarked spot (${showOriginalPdf || isPaginatedReflow ? `Page ${currentLogicalPage}` : `${scrollPct}%`})`);
  };

  const showGoToTop = showOriginalPdf
    ? pdfPage > 1
    : isPaginatedReflow
    ? reflowPage > 0
    : scrollPct >= 8;

  return (
    <div className={`reader-shell theme-${prefs.theme} ${isPaginatedReflow || showOriginalPdf ? 'locked-viewport' : ''} ${sketchMode ? 'sketch-active' : ''} ${isPdfFullScreen ? 'pdf-fullscreen' : ''}`}>
      <button className={`corner-back-btn ${hudVisible ? 'hud-active' : ''}`} onClick={onBack} title="Back" aria-label="Back">←</button>

      {/* Top-Tap / Center-Tap Quiet Top HUD */}
      {hudVisible && (
        <div className="reader-hud-top single-row-hud" onClick={(e) => e.stopPropagation()}>
          <div className="hud-left">
            <button className="hud-btn" onClick={onBack} title="Back to Library" aria-label="Back">←</button>
            {teamVaultName && <span className="type-pill" title={`Team Vault: ${teamVaultName}`}>👥</span>}
            <span className="hud-title">{item.title}</span>
          </div>
          <div className="hud-right">
            <button
              className="hud-btn"
              onClick={() => {
                setHudVisible(false);
                setActivePanel('none');
                onOpenGlobalSearch();
              }}
              title="Search Document, Folder or Entire Library (Voice & Semantic)"
              aria-label="Search"
            >
              ⌕
            </button>
            <button
              className={`hud-btn ${activePanel === 'toc' ? 'hud-btn-active' : ''}`}
              onClick={() => {
                setHudVisible(false);
                setRailOpen(true);
                setActivePanel(activePanel === 'toc' ? 'none' : 'toc');
              }}
              title="Contents & Bookmarks"
              aria-label="Table of Contents"
            >
              📑
            </button>
            <button
              className={`hud-btn ${currentSpotBookmark ? 'hud-btn-active' : ''}`}
              onClick={handleToggleIntraBookmark}
              title={currentSpotBookmark ? 'Remove bookmark at this spot' : 'Bookmark this exact spot'}
              aria-label="Bookmark spot"
            >
              {currentSpotBookmark ? '★' : '🔖'}
            </button>
            <button
              className={`hud-btn ${activePanel === 'aa' ? 'hud-btn-active' : ''}`}
              onClick={() => {
                setHudVisible(false);
                setRailOpen(true);
                setActivePanel(activePanel === 'aa' ? 'none' : 'aa');
              }}
              title="Display, Theme, Scroll/Curl & PDF View"
              aria-label="Display Settings"
            >
              Aa
            </button>
            <button
              className={`hud-btn ${activePanel === 'actions' ? 'hud-btn-active' : ''}`}
              onClick={() => {
                setHudVisible(false);
                setRailOpen(true);
                setActivePanel(activePanel === 'actions' ? 'none' : 'actions');
              }}
              title="Document Actions (Notes, Highlights, Format, Tags, Share, Export)"
              aria-label="More actions"
            >
              ⋯
            </button>
          </div>
        </div>
      )}

      {/* Main Reader Stage */}
      <div
        ref={stageRef}
        className={`reader-stage ${showOriginalPdf ? 'pdf-stage' : isPaginatedReflow ? 'paginated-stage' : 'scroll-stage'}`}
        onScroll={handleStageScroll}
        onClick={handleStageClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {showOriginalPdf ? (
          pdfDoc ? (
            isPdfScroll ? (
              <div
                ref={pdfVScrollRef}
                className="pdf-vertical-scroll-stack"
                onScroll={handlePdfVerticalScroll}
              >
                {Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1).map((pNum) => {
                  const shouldRender = Math.abs(pNum - pdfPage) <= 1;
                  const slotW = Math.max(220, isPdfFullScreen ? stageDims.w : stageDims.w - 20);
                  const estSlotH = Math.max(260, Math.round(slotW * pdfPageAspect * Math.max(1, pdfZoom)));
                  return (
                    <div
                      key={`vscroll-${item.id}-p-${pNum}`}
                      data-pdf-slot={pNum}
                      className="pdf-scroll-slot"
                      style={{ minHeight: shouldRender ? undefined : `${estSlotH}px` }}
                    >
                      {shouldRender ? (
                        <PdfPageCanvas
                          pdfDoc={pdfDoc}
                          pageNumber={pNum}
                          maxWidth={slotW}
                          maxHeight={pdfMaxH}
                          fitMode={prefs.pdfFitMode}
                          autoCrop={prefs.pdfAutoCrop}
                          zoomScale={pdfZoom}
                          theme={prefs.theme}
                          brightness={prefs.brightness}
                          sketchMode={sketchMode}
                          markupTool={markupTool}
                          markupColor={activeMarkupColor}
                          markupWidthPx={activeMarkupWidthPx}
                          markerStraight={markerStraight}
                          pageSketches={item.sketches.filter((s) => (s.pageNumber || 1) === pNum)}
                          onAddSketchStroke={onAddSketchStroke}
                          onEraseSketch={onEraseSketch}
                          onAutoActivateSketch={() => {
                            setSketchMode(true);
                            setActivePanel('none');
                            setRailOpen(false);
                            setHudVisible(false);
                          }}
                          highlights={item.highlights}
                          onTapHighlight={(h) => {
                            setSelectionState(null);
                            setEditingHighlightId(h.id);
                          }}
                          highlightQuery={inDocQuery}
                        />
                      ) : (
                        <div className="pdf-scroll-placeholder">Page {pNum}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
            <div className="curl-host">
              {/* Target PDF page: sits underneath on 'next', or curls back over from left on 'prev' */}
              {curl.active && targetCurlPdfPages.length > 0 && (
                <div
                  className={curl.dir === 'prev' ? 'curl-mask-box' : 'curl-under-sheet'}
                  style={curl.dir === 'prev' ? { transform: `translate3d(${shiftPct.toFixed(3)}%, 0, 0)` } : undefined}
                >
                  <div
                    className={curl.dir === 'prev' ? 'curl-counter-content' : 'curl-sheet-fill'}
                    style={curl.dir === 'prev' ? { transform: `translate3d(${(-shiftPct).toFixed(3)}%, 0, 0)` } : undefined}
                  >
                    <div className={`pdf-scroll-container ${prefs.pdfFitMode === 'fit-width' || pdfZoom > 1.05 ? 'pannable' : 'centered'}`}>
                      <div className={`pdf-spread-wrap ${targetCurlPdfPages.length === 2 ? 'duplex' : 'single'}`}>
                        {targetCurlPdfPages.map((pNum) => (
                          <PdfPageCanvas
                            key={`curl-${item.id}-p-${pNum}`}
                            pdfDoc={pdfDoc}
                            pageNumber={pNum}
                            maxWidth={pdfMaxW}
                            maxHeight={pdfMaxH}
                            fitMode={prefs.pdfFitMode}
                            autoCrop={prefs.pdfAutoCrop}
                            zoomScale={1.0}
                            theme={prefs.theme}
                            brightness={prefs.brightness}
                            sketchMode={false}
                            pageSketches={item.sketches.filter((s) => (s.pageNumber || 1) === pNum)}
                            highlights={item.highlights}
                            highlightQuery={inDocQuery}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Permanent Active PDF layer (never unmounts on turn; peels cleanly on 'next', stays underneath on 'prev') */}
              <div
                className={curl.active ? (curl.dir === 'next' ? 'curl-mask-box' : 'curl-under-sheet') : 'curl-idle-layer'}
                style={curl.active && curl.dir === 'next' ? { transform: `translate3d(${shiftPct.toFixed(3)}%, 0, 0)` } : undefined}
              >
                <div
                  ref={pdfScrollRef}
                  className={`pdf-scroll-container ${prefs.pdfFitMode === 'fit-width' || pdfZoom > 1.05 ? 'pannable' : 'centered'} ${
                    curl.active && curl.dir === 'next' ? 'curl-counter-content' : ''
                  }`}
                  style={curl.active && curl.dir === 'next' ? { transform: `translate3d(${(-shiftPct).toFixed(3)}%, 0, 0)` } : undefined}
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
                        markupTool={markupTool}
                        markupColor={activeMarkupColor}
                        markupWidthPx={activeMarkupWidthPx}
                        markerStraight={markerStraight}
                        pageSketches={item.sketches.filter((s) => (s.pageNumber || 1) === pNum)}
                        onAddSketchStroke={onAddSketchStroke}
                        onEraseSketch={onEraseSketch}
                        onAutoActivateSketch={() => {
                          setSketchMode(true);
                          setActivePanel('none');
                          setRailOpen(false);
                          setHudVisible(false);
                        }}
                        highlights={item.highlights}
                        onTapHighlight={(h) => {
                          setSelectionState(null);
                          setEditingHighlightId(h.id);
                        }}
                        highlightQuery={inDocQuery}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* Single Unified GPU-Locked Paper Curl Cylinder + Cast Shadow */}
              {curl.active && (
                <div
                  className="curl-fold-overlay"
                  style={{
                    transform: `translate3d(${shiftPct.toFixed(3)}%, 0, 0)`,
                    opacity: Number(curlAlpha.toFixed(3)),
                  }}
                >
                  <div className="curl-paper-back" style={{ width: `${curlBackW.toFixed(3)}%` }} />
                  <div className="curl-cast-shadow" style={{ width: `${castShadowW.toFixed(3)}%` }} />
                </div>
              )}
            </div>
            )
          ) : (
            <div className="pdf-loading">Rendering original document pages…</div>
          )
        ) : isPaginatedReflow ? (
          <div className="curl-host centered-curl">
            {/* Under-sheet (only mounted during active curl; rock-steady beneath turning page) */}
            {curl.active && (
              <div className="curl-under-sheet curl-center-flex">
                <div
                  className="paginated-clip"
                  style={{ width: `${reflowViewportW}px`, height: `${paginatedH}px` }}
                >
                  <div
                    className="paginated-columns"
                    style={{
                      ...paperStyle,
                      height: '100%',
                      columnWidth: `${reflowColW}px`,
                      columnGap: `${reflowColGap}px`,
                      transform: `translate3d(-${(curl.dir === 'next' ? Math.min(reflowTotalPages - 1, reflowPage + 1) : reflowPage) * reflowStride}px, 0, 0)`,
                    }}
                  >
                    {blocksMarkup}
                  </div>
                </div>
              </div>
            )}

            {/* Turning sheet (persistent GPU layer — zero teardown flash, zero double refresh!) */}
            <div
              className={`curl-mask-box ${curl.active ? '' : 'is-idle'}`}
              style={{
                transform: curl.active
                  ? `translate3d(${shiftPct.toFixed(3)}%, 0, 0)`
                  : 'translate3d(0%, 0, 0)',
              }}
            >
              <div
                className="curl-counter-content curl-center-flex"
                style={{
                  transform: curl.active
                    ? `translate3d(${(-shiftPct).toFixed(3)}%, 0, 0)`
                    : 'translate3d(0%, 0, 0)',
                }}
              >
                <div
                  className="paginated-clip"
                  style={{ width: `${reflowViewportW}px`, height: `${paginatedH}px` }}
                  onPointerDownCapture={(e) => {
                    if (e.pointerType === 'pen' && !sketchMode) handleReflowPointerDown(e);
                  }}
                  onPointerMove={(e) => {
                    if (drawingRef.current) handleReflowPointerMove(e);
                  }}
                  onPointerUp={() => {
                    if (drawingRef.current) handleReflowPointerUp();
                  }}
                  onPointerCancel={() => {
                    if (drawingRef.current) handleReflowPointerUp();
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
                      transform: `translate3d(-${(curl.active && curl.dir === 'prev' ? Math.max(0, reflowPage - 1) : reflowPage) * reflowStride}px, 0, 0)`,
                    }}
                  >
                    {blocksMarkup}
                  </div>

                  {/* Page-anchored Ink Overlay for Paginated Reflow (stays mounted; hidden during curl) */}
                  <svg
                    ref={svgRef}
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className={`sketch-overlay ${sketchMode && !curl.active ? 'drawing' : ''}`}
                    style={curl.active ? { visibility: 'hidden' } : undefined}
                    onPointerDown={handleReflowPointerDown}
                    onPointerMove={handleReflowPointerMove}
                    onPointerUp={handleReflowPointerUp}
                    onPointerCancel={handleReflowPointerUp}
                    onTouchStart={(e) => {
                      if (sketchMode) {
                        e.preventDefault();
                        e.stopPropagation();
                      }
                    }}
                  >
                    {[...pageSketches, ...(liveStroke ? [liveStroke] : [])].map((st) => {
                      const isHl = st.tool === 'highlighter';
                      const swPx = resolveStrokePixelWidth(st);
                      const d = buildSmoothSvgPath(st.points);
                      if (!d) return null;
                      return (
                        <path
                          key={st.id}
                          d={d}
                          fill="none"
                          stroke={st.color}
                          strokeWidth={swPx}
                          vectorEffect="non-scaling-stroke"
                          strokeOpacity={st.opacity ?? (isHl ? (prefs.theme === 'dark' ? 0.38 : 0.34) : 0.96)}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          style={isHl ? { mixBlendMode: prefs.theme === 'dark' ? 'screen' : 'multiply' } : undefined}
                        />
                      );
                    })}
                  </svg>
                </div>
              </div>
            </div>

            {/* Single Unified GPU-Locked Paper Curl Cylinder + Cast Shadow */}
            {curl.active && (
              <div
                className="curl-fold-overlay"
                style={{
                  transform: `translate3d(${shiftPct.toFixed(3)}%, 0, 0)`,
                  opacity: Number(curlAlpha.toFixed(3)),
                }}
              >
                <div className="curl-paper-back" style={{ width: `${curlBackW.toFixed(3)}%` }} />
                <div className="curl-cast-shadow" style={{ width: `${castShadowW.toFixed(3)}%` }} />
              </div>
            )}
          </div>
        ) : (
          <div
            className="reader-scroll-inner"
            style={{ paddingInline: `${padX}px`, position: 'relative' }}
            onPointerDownCapture={(e) => {
              if (e.pointerType === 'pen' && !sketchMode) handleReflowPointerDown(e);
            }}
            onPointerMove={(e) => {
              if (drawingRef.current) handleReflowPointerMove(e);
            }}
            onPointerUp={() => {
              if (drawingRef.current) handleReflowPointerUp();
            }}
            onPointerCancel={() => {
              if (drawingRef.current) handleReflowPointerUp();
            }}
          >
            <div className={`reader-flow ${useTwoCol ? 'two-col' : 'one-col'}`} style={paperStyle}>
              {item.kind === 'video' && (
                <div className="media-stage">
                  {localMediaUrl ? (
                    <video src={localMediaUrl} controls className="media-video" />
                  ) : ytEmbed ? (
                    <iframe src={ytEmbed} title={item.title} className="media-iframe" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen />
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
                          if (f) { await onAttachOfflineVideo(f); notify('Offline video attached'); }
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
                <div className="media-stage"><img src={localMediaUrl || item.coverDataUrl} alt={item.title} className="media-image" /></div>
              )}

              {item.kind === 'package' && item.packageFiles && (
                <div className="package-box" onClick={(e) => e.stopPropagation()}>
                  <div className="section-kicker">REVIEW PACK CONTENTS ({item.packageFiles.length} FILES · TAP ANY FILE TO PREVIEW)</div>
                  {item.packageFiles.map((f) => (
                    <button
                      key={f.name}
                      type="button"
                      className="pkg-file-row clickable-pkg-row"
                      onClick={() => setZipInspectEntry(f.name)}
                    >
                      <span style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.name}</span>
                      <span className="mono-chip">{f.kind} · {f.size} ↗</span>
                    </button>
                  ))}
                </div>
              )}

              {blocksMarkup}
            </div>

            {/* Document-Anchored Ink Overlay for Scroll Mode (scrolls WITH your paragraphs!) */}
            <svg
              ref={svgRef}
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className={`sketch-overlay ${sketchMode ? 'drawing' : ''}`}
              onPointerDown={handleReflowPointerDown}
              onPointerMove={handleReflowPointerMove}
              onPointerUp={handleReflowPointerUp}
              onPointerCancel={handleReflowPointerUp}
              onTouchStart={(e) => {
                if (sketchMode) {
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
            >
              {[...pageSketches, ...(liveStroke ? [liveStroke] : [])].map((st) => {
                const isHl = st.tool === 'highlighter';
                const swPx = resolveStrokePixelWidth(st);
                const d = buildSmoothSvgPath(st.points);
                if (!d) return null;
                return (
                  <path
                    key={st.id}
                    d={d}
                    fill="none"
                    stroke={st.color}
                    strokeWidth={swPx}
                    vectorEffect="non-scaling-stroke"
                    strokeOpacity={st.opacity ?? (isHl ? (prefs.theme === 'dark' ? 0.38 : 0.34) : 0.96)}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    style={isHl ? { mixBlendMode: prefs.theme === 'dark' ? 'screen' : 'multiply' } : undefined}
                  />
                );
              })}
            </svg>
          </div>
        )}
      </div>

      {/* Bottom Safe-Area Telemetry / Scrubber (overlay-only in Full-Screen PDF!) */}
      {(!isPdfFullScreen || hudVisible) && (
        <footer className={`reader-telemetry-bar ${hudVisible ? 'hud-scrubber' : ''} ${isPdfFullScreen ? 'fullscreen-overlay-footer' : ''}`}>
          {hudVisible && (curlEnabled || isPdfScroll) && totalPagesDisplay > 1 ? (
            <div className="scrubber-wrap" onClick={(e) => e.stopPropagation()}>
              {showGoToTop && (
                <button className="hud-btn" onClick={goToStart} title="Return to Page 1">⤒</button>
              )}
              <button className="hud-btn" onClick={() => triggerCurlTurn('prev')}>‹</button>
              <input
                type="range"
                min={1}
                max={totalPagesDisplay}
                value={currentLogicalPage}
                onChange={(e) => {
                  userNavigatedRef.current = true;
                  const v = Number(e.target.value);
                  if (showOriginalPdf) {
                    setPdfPage(v);
                    if (isPdfScroll) window.requestAnimationFrame(() => scrollPdfVerticalToPage(v, false));
                  } else setReflowPage(Math.max(0, v - 1));
                }}
                className="page-scrubber"
              />
              <button className="hud-btn" onClick={() => triggerCurlTurn('next')}>›</button>
              <span className="scrubber-label">{pageLabel}</span>
            </div>
          ) : (
            <>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                <span>
                  {(curlEnabled || isPdfScroll) ? pageLabel : `${item.paragraphs.length} passages`}
                  {showOriginalPdf && pdfZoom > 1.05 ? ` · ${Math.round(pdfZoom * 100)}%` : ''}
                </span>
                {showGoToTop && (
                  <button
                    type="button"
                    className="telemetry-top-btn"
                    onClick={(e) => { e.stopPropagation(); goToStart(); }}
                    title="Jump back to start"
                  >
                    ⤒ Top
                  </button>
                )}
              </span>
              <span>{sketchMode ? '✎ ANNOTATING · ' : ''}{(curlEnabled || isPdfScroll) ? pctDisplay : scrollPct}%</span>
            </>
          )}
        </footer>
      )}

      {/* STEP 1: Unified Clean Selection Bar (Single Row — Zero Selection Drop on Tap!) */}
      {selectionState && !editingHighlight && (
        <div
          className="selection-popup"
          onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
          onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="sel-row">
            <button
              className="sel-btn accent"
              onClick={() => {
                let firstId = '';
                if (!showOriginalPdf && selectionState.segments && selectionState.segments.length > 0) {
                  selectionState.segments.forEach((seg, sIdx) => {
                    const id = onAddHighlight(
                      seg.pIdx,
                      seg.text,
                      'amber',
                      'highlight',
                      undefined,
                      selectionState.pageNum || currentLogicalPage
                    );
                    if (sIdx === 0) firstId = id;
                  });
                } else {
                  firstId = onAddHighlight(
                    selectionState.pIdx,
                    selectionState.text,
                    'amber',
                    'highlight',
                    undefined,
                    selectionState.pageNum || currentLogicalPage,
                    selectionState.rects
                  );
                }
                setSelectionState(null);
                try { window.getSelection()?.removeAllRanges(); } catch {}
                if (firstId) setEditingHighlightId(firstId);
              }}
            >
              🖍 Highlight
            </button>
            <button
              className="sel-btn"
              onClick={() => {
                const note = window.prompt('Attach note to selected passage:');
                if (note !== null) {
                  onAddHighlight(
                    selectionState.pIdx,
                    selectionState.text,
                    'amber',
                    'highlight',
                    note.trim() || undefined,
                    selectionState.pageNum || currentLogicalPage,
                    selectionState.rects
                  );
                  setSelectionState(null);
                  try { window.getSelection()?.removeAllRanges(); } catch {}
                  notify('Highlight & note saved');
                }
              }}
            >
              🗒 Note
            </button>
            <button
              className="sel-btn"
              onClick={() => {
                navigator.clipboard?.writeText(`“${selectionState.text}” — ${item.title}`);
                setSelectionState(null);
                try { window.getSelection()?.removeAllRanges(); } catch {}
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
                try { window.getSelection()?.removeAllRanges(); } catch {}
                setInfoCard({ title: `Lookup · ${term}`, body: 'Looking up…' });
                try {
                  const ans = await koshLookupTerm(term, ctx, catalog, koshPrefs, koshSession);
                  setInfoCard({ title: `Lookup · ${term}`, body: ans });
                } catch (err) {
                  setInfoCard({ title: `Lookup · ${term}`, body: err instanceof Error ? err.message : 'Unlock AI Keys to use AI lookup.' });
                }
              }}
            >
              Lookup
            </button>
            <button
              className="sel-btn"
              onClick={async () => {
                const text = selectionState.text;
                const target = prefs.voiceLang === 'hi' ? 'hi' : 'en';
                setSelectionState(null);
                try { window.getSelection()?.removeAllRanges(); } catch {}
                setInfoCard({ title: `Translate (${target.toUpperCase()})`, body: 'Translating…' });
                try {
                  const ans = await koshTranslatePassage(text, target, catalog, koshPrefs, koshSession);
                  setInfoCard({ title: `Translate (${target.toUpperCase()})`, body: ans });
                } catch (err) {
                  setInfoCard({ title: 'Translate', body: err instanceof Error ? err.message : 'Unlock AI Keys to translate.' });
                }
              }}
            >
              Translate
            </button>
            <button
              className="sel-btn"
              onClick={() => {
                const q = selectionState.text.slice(0, 48);
                setInDocQuery(q);
                onOpenGlobalSearch(q);
                setSelectionState(null);
                try { window.getSelection()?.removeAllRanges(); } catch {}
              }}
            >
              Search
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
        </div>
      )}

      {/* STEP 2 & 3: Highlight Style Box (Color, Highlight/Underline Toggle, Edit Note, Delete!) */}
      {editingHighlight && (
        <div className="selection-popup" onClick={(e) => e.stopPropagation()}>
          <div className="sel-row">
            {HL_COLORS.map((c) => (
              <button
                key={c.key}
                className={`color-dot ${editingHighlight.color === c.key ? 'selected-dot' : ''}`}
                style={{ background: c.hex }}
                title={c.label}
                onClick={() => onUpdateHighlight(editingHighlight.id, { color: c.key })}
              />
            ))}
            <span className="dock-sep" />
            <button
              className={`sel-btn ${(editingHighlight.style || 'highlight') === 'highlight' ? 'accent' : ''}`}
              onClick={() => onUpdateHighlight(editingHighlight.id, { style: 'highlight' })}
            >
              Highlight
            </button>
            <button
              className={`sel-btn ${editingHighlight.style === 'underline' ? 'accent' : ''}`}
              onClick={() => onUpdateHighlight(editingHighlight.id, { style: 'underline' })}
            >
              Underline
            </button>
          </div>
          <div className="sel-row secondary">
            <button
              className="sel-btn"
              onClick={() => {
                const nextNote = window.prompt('Edit margin note:', editingHighlight.note || '');
                if (nextNote !== null) {
                  onUpdateHighlight(editingHighlight.id, { note: nextNote.trim() || undefined });
                  notify('Note updated');
                }
              }}
            >
              🗒 {editingHighlight.note ? 'Edit Note' : '+ Note'}
            </button>
            {teamVaultName && (!editingHighlight.authorEmail || editingHighlight.authorEmail.toLowerCase() === (currentUserEmail || '').toLowerCase()) && (
              <button
                type="button"
                className="sel-btn"
                onClick={() => {
                  onUpdateHighlight(editingHighlight.id, { isPrivate: !editingHighlight.isPrivate });
                  notify(editingHighlight.isPrivate ? 'Shared highlight with team' : 'Marked highlight private');
                }}
              >
                {editingHighlight.isPrivate ? '🔒 Private' : '👥 Team'}
              </button>
            )}
            <button
              className="sel-btn danger-sel"
              onClick={() => {
                onDeleteHighlight(editingHighlight.id);
                setEditingHighlightId(null);
                notify('Highlight deleted');
              }}
            >
              🗑 Delete
            </button>
            <button
              className="sel-btn"
              onClick={() => setEditingHighlightId(null)}
            >
              ✓ Done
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

      {/* Labeled `⋯` Document Actions Sheet (Single Home for All Study, Organize & Output Actions!) */}
      {railOpen && activePanel === 'actions' && (
        <div className="aa-popover actions-sheet-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <div>
              <strong>Document Actions</strong>
              <div className="row-meta" style={{ color: '#c8c2b8' }}>
                {item.materialType}{teamVaultName ? ` · 👥 ${teamVaultName}` : ''}
              </div>
            </div>
            <button className="text-btn" style={{ color: '#faf8f3' }} onClick={() => { setRailOpen(false); setActivePanel('none'); }}>✕</button>
          </div>

          <div className="actions-group">
            <div className="actions-kicker">STUDY &amp; REVIEW</div>
            <button
              type="button"
              className={`action-sheet-row ${sketchMode ? 'active' : ''}`}
              onClick={() => {
                setRailOpen(false);
                setActivePanel('none');
                setHudVisible(false);
                setSketchMode((v) => !v);
              }}
            >
              <span>✎ {sketchMode ? 'Finish On-Page Ink' : 'Annotate Page (Pen & Marker)'}</span>
              <span className="row-meta" style={{ color: '#c8c2b8' }}>Ink</span>
            </button>
            <button type="button" className="action-sheet-row" onClick={() => setActivePanel('notes')}>
              <span>🗒 Notes, Sketchpad &amp; Voice Notes</span>
              <span className="row-meta" style={{ color: '#c8c2b8' }}>
                {(item.notes?.length || 0) + (item.shrutiNotes?.length || 0) + (item.sketchNotes?.length || 0)}
              </span>
            </button>
            <button
              type="button"
              className="action-sheet-row"
              onClick={() => {
                setRailOpen(false);
                setActivePanel('none');
                setHighlightsModalOpen(true);
              }}
            >
              <span>🖍 Highlights Review</span>
              <span className="row-meta" style={{ color: '#c8c2b8' }}>{item.highlights.length}</span>
            </button>
            <button type="button" className="action-sheet-row" onClick={() => setActivePanel('voice')}>
              <span>🎧 Read Aloud {speaking ? '(Playing)' : ''}</span>
              <span className="row-meta" style={{ color: '#c8c2b8' }}>Voice</span>
            </button>
            <button
              type="button"
              className="action-sheet-row"
              onClick={() => {
                setRailOpen(false);
                setActivePanel('none');
                onOpenSummary();
              }}
            >
              <span>📋 Summary</span>
              <span className="row-meta" style={{ color: '#c8c2b8' }}>{item.summary ? 'Saved' : 'AI'}</span>
            </button>
          </div>

          <div className="actions-group">
            <div className="actions-kicker">EDIT &amp; ORGANIZE</div>
            {!showOriginalPdf && !isMediaOnly && (
              <button
                type="button"
                className="action-sheet-row"
                onClick={() => {
                  setRailOpen(false);
                  setActivePanel('none');
                  onOpenFormatter();
                }}
              >
                <span>▤ Format &amp; Editor</span>
                <span className="row-meta" style={{ color: '#c8c2b8' }}>Clean</span>
              </button>
            )}
            <button type="button" className="action-sheet-row" onClick={() => setActivePanel('tags')}>
              <span>🏷 Shelves &amp; Tags</span>
              <span className="row-meta" style={{ color: '#c8c2b8' }}>{item.tags.length}</span>
            </button>
            {isLikelyScannedPdf && onCreateOcrArticle && (
              <button
                type="button"
                className="action-sheet-row"
                disabled={pdfOcrBusy}
                onClick={() => {
                  setRailOpen(false);
                  setActivePanel('none');
                  handleConvertCurrentPdfViaOcr();
                }}
              >
                <span>✦ {pdfOcrBusy ? 'Converting via OCR…' : 'Convert Scanned PDF via OCR'}</span>
                <span className="row-meta" style={{ color: '#c8c2b8' }}>Text</span>
              </button>
            )}
          </div>

          <div className="actions-group">
            <div className="actions-kicker">OUTPUT</div>
            <button
              type="button"
              className="action-sheet-row"
              onClick={() => {
                setRailOpen(false);
                setActivePanel('none');
                onOpenShare();
              }}
            >
              <span>↗ Share Material</span>
              <span className="row-meta" style={{ color: '#c8c2b8' }}>OS Share</span>
            </button>
            <button
              type="button"
              className="action-sheet-row"
              onClick={() => {
                setRailOpen(false);
                setActivePanel('none');
                onOpenExport();
              }}
            >
              <span>📦 Export / Send to Mandala</span>
              <span className="row-meta" style={{ color: '#c8c2b8' }}>PDF / MD</span>
            </button>
          </div>
        </div>
      )}

      {/* Aa 10-Font Editorial Reading Suite, PDF Fit/Auto-Crop & Lighting Popover */}
      {railOpen && activePanel === 'aa' && (
        <div className="aa-popover aa-wide-popover" onClick={(e) => e.stopPropagation()}>
          <div className="aa-scope-bar">
            <span className={`aa-scope-tag ${hasCustomPrefs ? 'custom' : ''}`}>
              {hasCustomPrefs ? '✦ Custom for this material' : 'App Default'}
            </span>
            <div className="aa-scope-actions">
              <button
                type="button"
                className="aa-scope-btn"
                onClick={() => {
                  onSaveAsDefaultPrefs();
                  notify('Saved as default for new & untouched materials');
                }}
                title="Save current settings as the default for new & untouched materials"
              >
                Set Default
              </button>
              <button
                type="button"
                className="aa-scope-btn"
                onClick={() => {
                  onApplyPrefsToAll();
                  notify('Applied settings to all articles & queued Drive push');
                }}
                title="Make this the App Default and clear older per-article overrides everywhere"
              >
                Apply All
              </button>
              {hasCustomPrefs && (
                <button
                  type="button"
                  className="aa-scope-btn"
                  onClick={() => {
                    onResetMaterialPrefs();
                    setSessionPdfMode('original');
                    notify('Reset to App Default');
                  }}
                >
                  Reset
                </button>
              )}
            </div>
          </div>
          {isPdfMaterial && (
            <>
              <div className="stepper-row" style={{ marginBottom: 8 }}>
                {(['original', 'reflow'] as PdfViewMode[]).map((m) => (
                  <button key={m} className={sessionPdfMode === m ? 'active' : ''} onClick={() => { setSessionPdfMode(m); onUpdatePrefs({ pdfViewMode: m }); }}>
                    {m === 'original' ? 'Original Page' : 'Clean Reflow'}
                  </button>
                ))}
              </div>
              {showOriginalPdf && (
                <>
                  <div className="stepper-row" style={{ marginBottom: 8 }}>
                    {(['fit-width', 'fit-page'] as PdfFitMode[]).map((fm) => (
                      <button key={fm} className={prefs.pdfFitMode === fm ? 'active' : ''} onClick={() => { setPdfZoom(1.0); onUpdatePrefs({ pdfFitMode: fm }); }}>
                        {fm === 'fit-width' ? 'Fit Width' : 'Fit Page'}
                      </button>
                    ))}
                  </div>
                  <div className="stepper-row" style={{ marginBottom: 8 }}>
                    {(['paginated', 'scroll'] as ReadingFlowMode[]).map((fl) => (
                      <button key={fl} className={prefs.readingFlow === fl ? 'active' : ''} onClick={() => onUpdatePrefs({ readingFlow: fl })}>
                        {fl === 'paginated' ? 'Page Curl' : 'Vertical Scroll'}
                      </button>
                    ))}
                  </div>
                  <div className="stepper-row" style={{ marginBottom: 10 }}>
                    <button className={prefs.pdfAutoCrop ? 'active' : ''} onClick={() => onUpdatePrefs({ pdfAutoCrop: !prefs.pdfAutoCrop })}>
                      {prefs.pdfAutoCrop ? '✓ Auto-Crop' : 'Auto-Crop'}
                    </button>
                    <button className={prefs.pdfFullScreen ? 'active' : ''} onClick={() => onUpdatePrefs({ pdfFullScreen: !prefs.pdfFullScreen })}>
                      {prefs.pdfFullScreen ? '✓ Full Screen' : '⛶ Full Screen'}
                    </button>
                    {pdfZoom > 1.05 && <button onClick={() => setPdfZoom(1.0)}>Reset {Math.round(pdfZoom * 100)}%</button>}
                  </div>
                </>
              )}
            </>
          )}

          <div className="aa-tabs">
            <button className={aaTab === 'text' ? 'active' : ''} onClick={() => setAaTab('text')}>Fonts &amp; Layout</button>
            <button className={aaTab === 'lighting' ? 'active' : ''} onClick={() => setAaTab('lighting')}>Lighting</button>
          </div>

          {aaTab === 'text' ? (
            <div className="aa-body">
              <div className="font-group-label">SERIF BOOK FONTS</div>
              <div className="font-grid-10">
                {SERIF_FONTS.map((f) => (
                  <button
                    key={f.key}
                    className={`font-tile ${prefs.fontFamily === f.key ? 'active' : ''}`}
                    style={{ fontFamily: `'${f.key}', Georgia, serif` }}
                    onClick={() => handleTypoPrefChange({ fontFamily: f.key })}
                  >
                    <span className="font-tile-aa">Aa</span>
                    <small>{f.short}</small>
                  </button>
                ))}
              </div>

              <div className="font-group-label" style={{ marginTop: 4 }}>MODERN &amp; LOW-FATIGUE SANS</div>
              <div className="font-grid-10">
                {SANS_FONTS.map((f) => (
                  <button
                    key={f.key}
                    className={`font-tile ${prefs.fontFamily === f.key ? 'active' : ''}`}
                    style={{ fontFamily: `'${f.key}', system-ui, sans-serif` }}
                    onClick={() => handleTypoPrefChange({ fontFamily: f.key })}
                  >
                    <span className="font-tile-aa">Aa</span>
                    <small>{f.short}</small>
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
              {!showOriginalPdf && (
                <div className="stepper-row">
                  <button
                    onClick={() => handleTypoPrefChange({ marginScale: Math.max(0.2, Number(((prefs.marginScale ?? 1.0) - 0.2).toFixed(2))) })}
                    title="Narrower margins (wider text)"
                  >
                    ⇥−
                  </button>
                  <span>Margins {Math.round((prefs.marginScale ?? 1.0) * 100)}%</span>
                  <button
                    onClick={() => handleTypoPrefChange({ marginScale: Math.min(2.0, Number(((prefs.marginScale ?? 1.0) + 0.2).toFixed(2))) })}
                    title="Wider margins (narrower column)"
                  >
                    ⇤+
                  </button>
                </div>
              )}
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
              <div className="stepper-row">
                {(['paginated', 'scroll'] as ReadingFlowMode[]).map((fl) => (
                  <button key={fl} className={prefs.readingFlow === fl ? 'active' : ''} onClick={() => onUpdatePrefs({ readingFlow: fl })}>
                    {fl === 'paginated' ? 'Page Curl' : 'Scroll'}
                  </button>
                ))}
              </div>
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

            {/* Table of Contents / Outline Drawer (PDF Outline + Article/EPUB Headings) */}
      {railOpen && activePanel === 'toc' && (
        <div className="aa-popover notes-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Contents &amp; Bookmarks</strong>
            <button
              type="button"
              className="dock-mini"
              onClick={handleToggleIntraBookmark}
            >
              {currentSpotBookmark ? '🔖 Saved' : '+ Mark Spot'}
            </button>
          </div>
          {pageBookmarks.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <div className="font-group-label" style={{ marginBottom: 4 }}>SAVED SPOTS ({pageBookmarks.length})</div>
              <div className="toc-list" style={{ maxHeight: 160 }}>
                {pageBookmarks.map((bm) => (
                  <div key={bm.id} className="toc-bm-row">
                    <button
                      type="button"
                      className="toc-row"
                      style={{ flex: 1 }}
                      onClick={() => jumpToPageBookmark(bm)}
                    >
                      <span className="toc-title">🔖 {bm.label}</span>
                      <span className="toc-page">
                        {bm.pageNumber ? `p.${bm.pageNumber}` : typeof bm.scrollRatio === 'number' ? `${Math.round(bm.scrollRatio * 100)}%` : '↗'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="text-btn"
                      style={{ color: '#f87171', padding: '0 4px' }}
                      onClick={() => onDeletePageBookmark(bm.id)}
                      aria-label="Delete spot bookmark"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="font-group-label" style={{ marginBottom: 4 }}>
            {showOriginalPdf ? `PDF OUTLINE (${pdfOutline.length})` : `SECTIONS (${reflowHeadings.length})`}
          </div>
          {showOriginalPdf ? (
            pdfOutline.length === 0 ? (
              <p className="modal-desc no-select" style={{ color: '#c8c2b8' }}>
                This PDF has no embedded bookmark outline. Use the bottom page scrubber (center-tap) or ⌕ Search to jump quickly.
              </p>
            ) : (
              <div className="toc-list">
                {pdfOutline.map((entry, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className={`toc-row level-${entry.level} ${entry.pageNumber === pdfPage ? 'active' : ''}`}
                    onClick={() => jumpToPage(entry.pageNumber)}
                  >
                    <span className="toc-title">{entry.title}</span>
                    <span className="toc-page">p.{entry.pageNumber}</span>
                  </button>
                ))}
              </div>
            )
          ) : reflowHeadings.length === 0 ? (
            <p className="modal-desc no-select" style={{ color: '#c8c2b8' }}>
              No section headings detected yet. Tap ▤ Format to structure headings automatically.
            </p>
          ) : (
            <div className="toc-list">
              {reflowHeadings.map((h, idx) => (
                <button
                  key={idx}
                  type="button"
                  className={`toc-row level-${h.level}`}
                  onClick={() => jumpToReflowBlock(h.blockIdx)}
                >
                  <span className="toc-title">{h.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Notes, Dedicated Handwritten Sketchpad, Shruti Voice & Deletable Highlights Popover */}
      {railOpen && activePanel === 'notes' && (
        <div className="aa-popover notes-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Notes &amp; Sketches</strong>
            <button
              type="button"
              className="pill"
              onClick={() => {
                setSketchMode(true);
                setActivePanel('none');
                setRailOpen(false);
              }}
            >
              ✎ Annotate Page
            </button>
          </div>

          <div className="notes-tab-bar five-tabs">
            <button className={notesTab === 'notes' ? 'active' : ''} onClick={() => setNotesTab('notes')}>
              Typed ({(item.notes || []).length})
            </button>
            <button className={notesTab === 'sketchpad' ? 'active' : ''} onClick={() => setNotesTab('sketchpad')}>
              Sketch ({(item.sketchNotes || []).length})
            </button>
            <button className={notesTab === 'shruti' ? 'active' : ''} onClick={() => setNotesTab('shruti')}>
              🎙 ({(item.shrutiNotes || []).length})
            </button>
            <button className={notesTab === 'highlights' ? 'active' : ''} onClick={() => setNotesTab('highlights')}>
              HL ({item.highlights.length})
            </button>
            <button className={notesTab === 'ink' ? 'active' : ''} onClick={() => setNotesTab('ink')}>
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
                placeholder={`Type a note for ${noteAttachPage ? `Page ${currentLogicalPage}` : 'this material'}…`}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                  <label className="checkbox-row" style={{ fontSize: 11.5, color: '#d8d2c6' }}>
                    <input type="checkbox" checked={noteAttachPage} onChange={(e) => setNoteAttachPage(e.target.checked)} />
                    <span>Page {currentLogicalPage}</span>
                  </label>
                  {teamVaultName && (
                    <label className="checkbox-row" style={{ fontSize: 11.5, color: '#d8d2c6' }}>
                      <input type="checkbox" checked={noteIsPrivate} onChange={(e) => setNoteIsPrivate(e.target.checked)} />
                      <span>{noteIsPrivate ? '🔒 Private' : '👥 Shared'}</span>
                    </label>
                  )}
                </div>
                <button
                  type="button"
                  className="primary-btn"
                  style={{ padding: '6px 12px', fontSize: 12 }}
                  disabled={!noteDraft.trim()}
                  onClick={() => {
                    onAddNote(noteDraft.trim(), noteAttachPage ? currentLogicalPage : undefined, teamVaultName ? noteIsPrivate : false);
                    setNoteDraft('');
                    notify(teamVaultName && noteIsPrivate ? 'Private note saved' : 'Typed note saved');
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
                        <button
                          type="button"
                          className="text-btn"
                          style={{ color: '#e8b84b', padding: 0, fontSize: 11 }}
                          onClick={() => jumpToPage(n.pageNumber)}
                        >
                          {n.pageNumber ? `Page ${n.pageNumber} ↗` : 'Material Note'}{n.isPrivate ? ' · 🔒 Private' : n.authorName ? ` · 👤 ${n.authorName}` : ''}
                        </button>
                        <button type="button" className="text-btn" style={{ color: '#c8c2b8' }} onClick={() => onDeleteNote(n.id)}>✕</button>
                      </div>
                      <div className="note-comment" style={{ color: '#faf8f3' }}>{n.text}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {notesTab === 'sketchpad' && (
            <div className="aa-body">
              <SketchpadCanvas
                currentPage={currentLogicalPage}
                onSaveSketchNote={(dataUrl, pageNum, title) => {
                  onAddSketchNote(dataUrl, pageNum, title);
                  notify('Handwritten sketch saved');
                }}
              />
              {(item.sketchNotes || []).length > 0 && (
                <div className="sketch-gallery">
                  {(item.sketchNotes || []).map((sk) => (
                    <div key={sk.id} className="sketch-thumb-card">
                      <img
                        src={sk.dataUrl}
                        alt={sk.title || 'Sketch'}
                        className="sketch-thumb-img"
                        onClick={() => setPreviewSketchUrl(sk.dataUrl)}
                      />
                      <div className="sketch-thumb-foot">
                        <span onClick={() => jumpToPage(sk.pageNumber)}>
                          {sk.title || (sk.pageNumber ? `Page ${sk.pageNumber}` : 'Sketch')}
                        </span>
                        <button type="button" className="text-btn" style={{ color: '#f87171' }} onClick={() => onDeleteSketchNote(sk.id)}>✕</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

                    {notesTab === 'shruti' && (
            <ShrutiRecorder
              currentPage={currentLogicalPage}
              koshPrefs={koshPrefs}
              koshSession={koshSession}
              notes={item.shrutiNotes || []}
              onSaveShrutiNote={(note) => {
                onAddShrutiNote(note);
                notify('Shruti voice reflection saved');
              }}
              onDeleteShrutiNote={onDeleteShrutiNote}
              onJumpToPage={jumpToPage}
            />
          )}

          {notesTab === 'highlights' && (
            <div className="aa-body">
              <button
                type="button"
                className="pill active"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => {
                  setRailOpen(false);
                  setActivePanel('none');
                  setHighlightsModalOpen(true);
                }}
              >
                🖍 Open Highlights Review Window ({item.highlights.length}) ↗
              </button>
            {item.highlights.length === 0 ? (
              <p className="modal-desc no-select" style={{ color: '#c8c2b8' }}>
                Select any text and tap 🖍 Highlight, or tap any existing highlight on the page to edit or delete it.
              </p>
            ) : (
              <div className="notes-list">
                {item.highlights.map((h) => (
                  <div key={h.id} className="note-item">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <button
                        type="button"
                        className="text-btn"
                        style={{ color: '#e8b84b', padding: 0, fontSize: 11 }}
                        onClick={() => jumpToPage(h.pageNumber)}
                      >
                        <span className={`mini-hl-dot dot-${h.color}`} />{' '}
                        {h.pageNumber ? `Page ${h.pageNumber} ↗` : 'Jump'} · {h.style === 'underline' ? 'Underline' : 'Highlight'}{h.isPrivate ? ' · 🔒 Private' : h.authorName ? ` · 👤 ${h.authorName}` : ''}
                      </button>
                      <button
                        type="button"
                        className="text-btn"
                        style={{ color: '#f87171', fontSize: 11.5 }}
                        onClick={() => {
                          onDeleteHighlight(h.id);
                          notify('Highlight deleted');
                        }}
                      >
                        🗑 Delete
                      </button>
                    </div>
                    <div className="note-quote">“{h.quote}”</div>
                    {h.note && <div className="note-comment">{h.note}</div>}
                  </div>
                ))}
              </div>
            )}
            </div>
          )}

          {notesTab === 'ink' && (
            <div className="aa-body">
              <p className="modal-desc no-select" style={{ color: '#c8c2b8', margin: 0 }}>
                {pageSketches.length} on-page annotation stroke(s) anchored to Page {currentLogicalPage}.
              </p>
              <div className="stepper-row">
                <button onClick={() => onUndoSketch(currentLogicalPage)} disabled={pageSketches.length === 0}>↶ Undo</button>
                <button onClick={() => onClearSketches(currentLogicalPage)} disabled={pageSketches.length === 0}>Clear Page</button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Fullscreen Preview for Saved Handwritten Sketch */}
            {/* Fullscreen Tap-to-Zoom Lightbox for Clipped Diagrams & Charts */}
      {previewDiagram && (
        <div className="modal-backdrop" onClick={() => setPreviewDiagram(null)}>
          <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Diagram &amp; Figure Viewer</h2>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="pill" onClick={() => setDiagramZoomed((z) => !z)}>
                  {diagramZoomed ? '100% Fit' : '180% Zoom'}
                </button>
                <button className="icon-btn" onClick={() => setPreviewDiagram(null)}>✕</button>
              </div>
            </div>
            <div className="diagram-lightbox-scroll">
              <img
                src={previewDiagram.src}
                alt={previewDiagram.caption || 'Diagram'}
                className={`diagram-lightbox-img ${diagramZoomed ? 'zoomed' : ''}`}
                onClick={() => setDiagramZoomed((z) => !z)}
              />
            </div>
            {previewDiagram.caption && (
              <p className="modal-desc" style={{ marginTop: 10, marginBottom: 0 }}>{previewDiagram.caption}</p>
            )}
          </div>
        </div>
      )}

            {zipInspectEntry && (
        <ZipInspectorModal
          itemId={item.id}
          entryName={zipInspectEntry}
          onClose={() => setZipInspectEntry(null)}
          onExtractToLibrary={onExtractZipFile}
        />
      )}

      {previewSketchUrl && (
        <div className="modal-backdrop" onClick={() => setPreviewSketchUrl(null)}>
          <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Handwritten Sketch Note</h2>
              <button className="icon-btn" onClick={() => setPreviewSketchUrl(null)}>✕</button>
            </div>
            <img src={previewSketchUrl} alt="Saved sketch" style={{ width: '100%', borderRadius: 10, border: '1px solid var(--border)' }} />
          </div>
        </div>
      )}

      {railOpen && activePanel === 'voice' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Multilingual Voice</strong>
            {speaking && voiceParaIdx >= 0 && (
              <span className="row-meta" style={{ color: '#e8b84b' }}>
                ¶ {voiceParaIdx + 1}/{Math.max(1, item.paragraphs.length)}
              </span>
            )}
          </div>
          <div className="aa-body">
            <div className="stepper-row">
              <button
                className={(prefs.voiceEngine || 'device') === 'device' ? 'active' : ''}
                onClick={() => { stopVoiceRead(); onUpdatePrefs({ voiceEngine: 'device' }); }}
              >
                Device Voice
              </button>
              <button
                className={prefs.voiceEngine === 'kosh' ? 'active' : ''}
                onClick={() => { stopVoiceRead(); onUpdatePrefs({ voiceEngine: 'kosh' }); }}
                title="Uses your configured AI Voice provider & model in AI Routing"
              >
                ✦ AI Voice
              </button>
            </div>

            {prefs.voiceEngine === 'kosh' && (
              <div className="voice-kosh-meta">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span className="row-meta" style={{ color: ttsKeyReady ? '#86efac' : '#f87171', fontSize: 11 }}>
                    {ttsIsLocal
                      ? 'Mapped: Device Voice ($0)'
                      : `${ttsProviderId} · ${ttsModelId}${ttsKeyReady ? '' : ' (Key Locked)'}`}
                  </span>
                  <button
                    type="button"
                    className="text-btn"
                    style={{ color: '#e8b84b', fontSize: 11, padding: 0 }}
                    onClick={() => { setActivePanel('none'); onOpenKosh(); }}
                  >
                    Switch ↗
                  </button>
                </div>

                {ttsVoiceOptions.length > 0 && (
                  <select
                    className="voice-speaker-select"
                    value={ttsVoiceOptions.some((v) => v.id === (prefs.voiceSpeaker || '')) ? (prefs.voiceSpeaker || '') : ttsVoiceOptions[0].id}
                    onChange={(e) => {
                      onUpdatePrefs({ voiceSpeaker: e.target.value });
                      voicePrefetchRef.current = null;
                    }}
                  >
                    {ttsVoiceOptions.map((v) => (
                      <option key={v.id || 'auto'} value={v.id}>{v.label}</option>
                    ))}
                  </select>
                )}
              </div>
            )}

            <div className="stepper-row">
              <button disabled={!speaking || voiceParaIdx <= 0} onClick={() => speakFromIndex(Math.max(0, voiceParaIdx - 1))}>⏮</button>
              <button className="active" onClick={toggleVoicePause} disabled={voiceLoading}>
                {voiceLoading ? 'Loading…' : !speaking ? '▶ Play' : voicePaused ? '▶ Resume' : '⏸ Pause'}
              </button>
              <button disabled={!speaking} onClick={() => speakFromIndex(voiceParaIdx + 1)}>⏭</button>
              {speaking && <button onClick={stopVoiceRead}>■</button>}
            </div>

            <div className="stepper-row">
              {(['source', 'en', 'hi'] as const).map((lang) => (
                <button
                  key={lang}
                  className={prefs.voiceLang === lang ? 'active' : ''}
                  onClick={() => {
                    onUpdatePrefs({ voiceLang: lang });
                    voicePrefetchRef.current = null;
                  }}
                >
                  {lang === 'source' ? 'Source' : lang === 'en' ? 'English' : 'Hindi'}
                </button>
              ))}
            </div>

            <label className="slider-label">
              <span>Pace ({prefs.voiceRate.toFixed(2).replace(/0$/, '')}x) · live</span>
              <input
                type="range"
                min={0.7}
                max={2.0}
                step={0.05}
                value={prefs.voiceRate}
                onChange={(e) => onUpdatePrefs({ voiceRate: Number(e.target.value) })}
              />
            </label>
            <div className="stepper-row">
              {[1.0, 1.25, 1.5, 1.75].map((sp) => (
                <button
                  key={sp}
                  className={Math.abs(prefs.voiceRate - sp) < 0.03 ? 'active' : ''}
                  onClick={() => onUpdatePrefs({ voiceRate: sp })}
                >
                  {sp}x
                </button>
              ))}
            </div>
            {voiceActiveModelLabel && (
              <div className="row-meta" style={{ fontSize: 10.5, color: '#c8c2b8' }}>
                Playing via {voiceActiveModelLabel}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Smart In-Document Tag Picker (Existing Library Shelves + Explicit + New Tag to Prevent Typos!) */}
      {railOpen && activePanel === 'tags' && (
        <div className="aa-popover aa-wide-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <div>
              <strong>Shelves &amp; Tags</strong>
              <div className="row-meta" style={{ color: '#c8c2b8' }}>
                Tap existing library shelves below or add a new tag
              </div>
            </div>
            <button className="text-btn" style={{ color: '#faf8f3' }} onClick={() => { setRailOpen(false); setActivePanel('none'); }}>✕</button>
          </div>
          <div className="aa-body">
            {existingShelves.length > 5 && (
              <input
                type="search"
                className="search-input"
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                placeholder="Filter existing library shelves…"
              />
            )}

            <div className="tag-picker-chips">
              {Array.from(new Set([...existingShelves, ...item.tags]))
                .filter((sh) => !tagFilter.trim() || sh.toLowerCase().includes(tagFilter.trim().toLowerCase()))
                .sort((a, b) => a.localeCompare(b))
                .map((shelfName) => {
                  const isAssigned = item.tags.some((t) => t.toLowerCase() === shelfName.toLowerCase());
                  return (
                    <button
                      key={shelfName}
                      type="button"
                      className={`tag-picker-chip ${isAssigned ? 'active' : ''}`}
                      onClick={() => {
                        const next = isAssigned
                          ? item.tags.filter((t) => t.toLowerCase() !== shelfName.toLowerCase())
                          : [...item.tags, shelfName];
                        onUpdateTags(next);
                        notify(isAssigned ? `Removed "${shelfName}"` : `Added to "${shelfName}"`);
                      }}
                    >
                      {isAssigned ? '✓ ' : '+ '}{shelfName}
                    </button>
                  );
                })}
            </div>

            <form
              className="input-inline"
              style={{ marginTop: 4 }}
              onSubmit={(e) => {
                e.preventDefault();
                const clean = newTagInput.trim();
                if (!clean) return;
                const canonical =
                  existingShelves.find((s) => s.toLowerCase() === clean.toLowerCase()) || clean;
                if (!item.tags.some((t) => t.toLowerCase() === canonical.toLowerCase())) {
                  onUpdateTags([...item.tags, canonical]);
                  notify(canonical !== clean ? `Matched existing shelf "${canonical}"` : `Created & added "${canonical}"`);
                } else {
                  notify(`Already in "${canonical}"`);
                }
                setNewTagInput('');
              }}
            >
              <input
                className="search-input"
                value={newTagInput}
                onChange={(e) => setNewTagInput(e.target.value)}
                placeholder="+ Create new shelf / tag…"
              />
              <button type="submit" className="primary-btn" disabled={!newTagInput.trim()}>
                + New Tag
              </button>
            </form>

            <div className="tag-picker-actions">
              <button type="button" className="pill" onClick={onToggleBookmark}>
                {item.bookmarked ? '★ Starred' : '☆ Star'}
              </button>
              <button
                type="button"
                className="pill active"
                onClick={() => { setRailOpen(false); setActivePanel('none'); onOpenEditMaterial(); }}
              >
                ✎ Edit Details &amp; Cover
              </button>
              <button
                type="button"
                className="pill"
                disabled={aiBusy}
                onClick={async () => { setAiBusy(true); await onAutoTag(); setAiBusy(false); }}
              >
                {aiBusy ? 'Running AI…' : '✦ AI Auto-Tag'}
              </button>
              <button
                type="button"
                className="pill"
                disabled={aiBusy}
                onClick={async () => { setAiBusy(true); await onGenerateSvgCover(); setAiBusy(false); }}
              >
                {aiBusy ? 'Designing…' : '✦ AI SVG Cover'}
              </button>
              <button type="button" className="pill" onClick={() => { setRailOpen(false); setActivePanel('none'); onOpenKosh(); }}>
                🔑 AI Keys
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating On-Page Annotation Dock (Distinct Text Pen + Translucent Highlighter + Adjustable Tip Width) */}
      {sketchMode && (
        <div className="markup-dock" onClick={(e) => e.stopPropagation()}>
          <div className="markup-row">
            <button
              type="button"
              className={`dock-btn ${markupTool === 'pen' ? 'active' : ''}`}
              onClick={() => setMarkupTool('pen')}
              title="Fine ink pen for margin marks (?, X, underlines, circling)"
            >
              ✎ Pen
            </button>
            <button
              type="button"
              className={`dock-btn ${markupTool === 'highlighter' ? 'active' : ''}`}
              onClick={() => setMarkupTool('highlighter')}
              title="Translucent marker for highlighting text & diagrams"
            >
              🖍 Highlight
            </button>
            <button
              type="button"
              className={`dock-btn ${markupTool === 'eraser' ? 'active' : ''}`}
              onClick={() => setMarkupTool('eraser')}
              title="Touch any stroke to erase"
            >
              ⌫ Erase
            </button>
            {markupTool === 'highlighter' && (
              <button
                type="button"
                className={`dock-mini ${markerStraight ? 'active' : ''}`}
                onClick={() => setMarkerStraight((v) => !v)}
                title="Snap highlighter strokes to crisp straight lines"
              >
                📏 Line
              </button>
            )}
            {markupTool !== 'eraser' && (
              <>
                <span className="dock-sep" />
                <div className="dock-width-ctrl" title="Adjust tip width">
                  <span
                    className="dock-tip-preview"
                    style={{
                      width: `${Math.max(4, Math.min(20, markupTool === 'highlighter' ? markerWidthPx * 0.72 : penWidthPx * 2.4))}px`,
                      height: `${Math.max(4, Math.min(20, markupTool === 'highlighter' ? markerWidthPx * 0.72 : penWidthPx * 2.4))}px`,
                      background: activeMarkupColor,
                      opacity: markupTool === 'highlighter' ? 0.55 : 0.96,
                    }}
                  />
                  <input
                    type="range"
                    className="dock-width-slider"
                    min={markupTool === 'highlighter' ? 8 : 1}
                    max={markupTool === 'highlighter' ? 28 : 6}
                    step={markupTool === 'highlighter' ? 2 : 0.5}
                    value={activeMarkupWidthPx}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (markupTool === 'highlighter') setMarkerWidthPx(val);
                      else setPenWidthPx(val);
                    }}
                    aria-label={markupTool === 'highlighter' ? 'Highlighter tip width' : 'Pen tip width'}
                  />
                  <span className="dock-width-val">{activeMarkupWidthPx}px</span>
                </div>
              </>
            )}
          </div>
          <div className="markup-row">
            {(markupTool === 'highlighter'
              ? [
                  { hex: '#E8B84B', name: 'Amber Highlight' },
                  { hex: '#74B566', name: 'Sage Highlight' },
                  { hex: '#6BA3D6', name: 'Sky Highlight' },
                  { hex: '#E67E8A', name: 'Rose Highlight' },
                  { hex: '#E07A5F', name: 'Terracotta Highlight' },
                ]
              : [
                  { hex: '#D8522B', name: 'Terracotta Pen' },
                  { hex: '#1C1E21', name: 'Charcoal Ink' },
                  { hex: '#3B5998', name: 'Indigo Pen' },
                  { hex: '#2E6B3E', name: 'Sage Pen' },
                  { hex: '#B83232', name: 'Crimson Pen' },
                ]
            ).map((c) => (
              <button
                key={c.hex}
                type="button"
                className={`color-dot ${activeMarkupColor === c.hex && markupTool !== 'eraser' ? 'selected-dot' : ''}`}
                style={{ background: c.hex }}
                title={c.name}
                onClick={() => {
                  if (markupTool === 'highlighter') {
                    setMarkerColor(c.hex);
                  } else {
                    setPenColor(c.hex);
                    if (markupTool === 'eraser') setMarkupTool('pen');
                  }
                }}
              />
            ))}
            <span className="dock-sep" />
            <button type="button" className="dock-mini" onClick={() => onUndoSketch(currentLogicalPage)} disabled={pageSketches.length === 0}>↶ Undo</button>
            <button type="button" className="dock-mini" onClick={() => onClearSketches(currentLogicalPage)} disabled={pageSketches.length === 0}>Clear</button>
            <button type="button" className="dock-btn done-btn" onClick={() => setSketchMode(false)}>✓ Done</button>
          </div>
        </div>
      )}

      {staleAlert && (
        <div className="reader-stale-pill" onClick={(e) => e.stopPropagation()} role="alert">
          <span>
            ⚠ Drive updated on another device ({staleAlert.newerItemCount > 0 ? `${staleAlert.newerItemCount} newer` : 'settings updated'})
          </span>
          <button type="button" className="stale-sync-btn" onClick={() => onSyncNewerOnly?.()}>
            ↻ Sync Newer
          </button>
          <button type="button" className="reader-stale-close" onClick={() => onDismissStale?.()} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}
      {highlightsModalOpen && (
        <HighlightsModal
          item={item}
          onClose={() => setHighlightsModalOpen(false)}
          onJumpToHighlight={jumpToHighlight}
          onUpdateHighlight={(id, patch) => onUpdateHighlight(id, patch)}
          onDeleteHighlight={(id) => {
            onDeleteHighlight(id);
            notify('Highlight deleted');
          }}
          onSavePlainNote={(noteTitle, body) => {
            onCreatePlainNoteFromHighlights(noteTitle, body);
            notify(`Saved "${noteTitle}" to Library`);
          }}
        />
      )}

      {remoteResumeBanner && (
        <div className="reader-stale-pill" onClick={(e) => e.stopPropagation()} role="status">
          <span>
            ↻ Synced from {remoteResumeBanner.device || 'another device'} ({remoteResumeBanner.progress}%)
          </span>
          <button
            type="button"
            className="stale-sync-btn"
            onClick={() => {
              jumpToPageBookmark({
                id: 'remote-resume',
                label: 'Resume',
                pageNumber: remoteResumeBanner.page,
                blockIndex: remoteResumeBanner.blockIndex,
                scrollRatio: remoteResumeBanner.scrollRatio,
                createdAt: '',
              });
              setRemoteResumeBanner(null);
            }}
          >
            Jump There
          </button>
          <button
            type="button"
            className="reader-stale-close"
            onClick={() => setRemoteResumeBanner(null)}
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      {toast && <div className="toast-pill">{toast}</div>}
    </div>
  );
};
