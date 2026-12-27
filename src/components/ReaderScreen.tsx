import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  FontFamilyKey,
  HighlightColor,
  PageLayoutMode,
  PaperTheme,
  ReaderPrefs,
  SanchayaItem,
  SketchStroke,
} from '../types/sanchaya';
import { loadFileBlob } from '../lib/storage';

interface ReaderScreenProps {
  item: SanchayaItem;
  prefs: ReaderPrefs;
  isWideSpread: boolean;
  onUpdatePrefs: (patch: Partial<ReaderPrefs>) => void;
  onBack: () => void;
  onToggleBookmark: () => void;
  onAddHighlight: (paragraphIndex: number, quote: string, color: HighlightColor, note?: string) => void;
  onAddSketchStroke: (stroke: SketchStroke) => void;
  onClearSketches: () => void;
  onGraftToMandala: (quote: string) => void;
}

const HL_COLORS: Array<{ key: HighlightColor; hex: string }> = [
  { key: 'amber', hex: '#E8B84B' },
  { key: 'sage', hex: '#88A47C' },
  { key: 'indigo', hex: '#6C84B8' },
  { key: 'terracotta', hex: '#D8522B' },
];

function extractYouTubeEmbed(url?: string): string | null {
  if (!url) return null;
  const match = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([A-Za-z0-9_-]{11})/);
  return match ? `https://www.youtube.com/embed/${match[1]}` : null;
}

export const ReaderScreen: React.FC<ReaderScreenProps> = ({
  item,
  prefs,
  isWideSpread,
  onUpdatePrefs,
  onBack,
  onToggleBookmark,
  onAddHighlight,
  onAddSketchStroke,
  onClearSketches,
  onGraftToMandala,
}) => {
  const [railOpen, setRailOpen] = useState(false);
  const [activePanel, setActivePanel] = useState<'none' | 'aa' | 'notes' | 'voice' | 'search'>('none');
  const [aaTab, setAaTab] = useState<'text' | 'lighting'>('text');
  const [sketchMode, setSketchMode] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [inDocQuery, setInDocQuery] = useState('');
  const [selectionState, setSelectionState] = useState<{ text: string; pIdx: number } | null>(null);
  const [lookupWord, setLookupWord] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [localMediaUrl, setLocalMediaUrl] = useState<string | null>(null);

  const drawingRef = useRef<SketchStroke | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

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

  const useTwoCol =
    item.kind !== 'video' &&
    item.kind !== 'image' &&
    (prefs.layout === '2-page' || (prefs.layout === 'auto' && isWideSpread));

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2200);
  };

  const handleTextMouseUp = (pIdx: number) => {
    if (sketchMode) return;
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length > 1) {
      setSelectionState({ text: sel, pIdx });
    } else {
      setSelectionState(null);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'pen' && !sketchMode) setSketchMode(true);
    if (!sketchMode && e.pointerType !== 'pen') return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    drawingRef.current = {
      id: `sk-${Date.now()}`,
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

  const matchCount = useMemo(() => {
    if (!inDocQuery.trim()) return 0;
    const re = new RegExp(inDocQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    return item.paragraphs.reduce((acc, p) => acc + (p.match(re)?.length || 0), 0);
  }, [item.paragraphs, inDocQuery]);

  const ytEmbed = extractYouTubeEmbed(item.videoUrl);

  const paperStyle: React.CSSProperties = {
    fontFamily: `'${prefs.fontFamily}', Georgia, serif`,
    fontSize: `${(17 * prefs.fontSizePct) / 100}px`,
    lineHeight: prefs.lineHeight,
    textAlign: prefs.justify ? 'justify' : 'left',
    filter: `brightness(${prefs.brightness}%)`,
  };

  return (
    <div className={`reader-shell theme-${prefs.theme}`}>
      <button
        className={`bookmark-ribbon ${item.bookmarked ? 'active' : ''}`}
        onClick={onToggleBookmark}
        title="Toggle Bookmark"
        aria-label="Toggle Bookmark"
      >
        {item.bookmarked ? '🔖' : '▯'}
      </button>

      <div
        className="reader-canvas"
        style={{ paddingInline: `${Math.max(20, 44 * prefs.marginScale)}px` }}
        onClick={() => {
          if (railOpen) {
            setRailOpen(false);
            setActivePanel('none');
          }
        }}
      >
        <div className={`reader-flow ${useTwoCol ? 'two-col' : 'one-col'}`} style={paperStyle}>
          <header className="doc-header">
            <div className="doc-kicker">{item.tags.join(' · ')}</div>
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

          {item.paragraphs.map((p, idx) => {
            const hl = item.highlights.find((h) => h.paragraphIndex === idx);
            const hasSearchHit = inDocQuery.trim() && p.toLowerCase().includes(inDocQuery.toLowerCase());
            return (
              <p
                key={idx}
                className={`doc-p ${hl ? `hl-${hl.color}` : ''} ${hasSearchHit ? 'search-hit-p' : ''}`}
                onMouseUp={() => handleTextMouseUp(idx)}
                onTouchEnd={() => handleTextMouseUp(idx)}
              >
                {p}
              </p>
            );
          })}
        </div>

        <svg
          ref={svgRef}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className={`sketch-overlay ${sketchMode ? 'drawing' : ''}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
        >
          {item.sketches.map((st) => (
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

      <footer className="reader-telemetry">
        <span>{item.paragraphs.length} passage{item.paragraphs.length === 1 ? '' : 's'}</span>
        <span>{item.progress}%</span>
      </footer>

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
                  onAddHighlight(selectionState.pIdx, selectionState.text, c.key);
                  setSelectionState(null);
                  notify('Highlighted to vault');
                }}
              />
            ))}
            <button
              className="sel-btn"
              onClick={() => {
                const note = window.prompt('Add margin note:');
                onAddHighlight(selectionState.pIdx, selectionState.text, 'amber', note || undefined);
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
              onClick={() => {
                setLookupWord(selectionState.text.split(/\s+/)[0]);
                setSelectionState(null);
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
              onClick={() => {
                notify(`Translation layer ready (${prefs.voiceLang.toUpperCase()})`);
                setSelectionState(null);
              }}
            >
              Translate
            </button>
          </div>
        </div>
      )}

      {lookupWord && (
        <div className="lookup-card">
          <div className="modal-head">
            <strong>{lookupWord}</strong>
            <button className="icon-btn" onClick={() => setLookupWord(null)}>✕</button>
          </div>
          <p className="modal-desc">
            Local dictionary &amp; contextual explain hook (connects natively to iOS UIReferenceLibraryViewController / Yantra Kosh).
          </p>
        </div>
      )}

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
            title="Neural Voice & Shruti"
          >
            🎧
          </button>
          <button
            className={`rail-btn ${activePanel === 'search' ? 'active' : ''}`}
            onClick={() => setActivePanel(activePanel === 'search' ? 'none' : 'search')}
            title="Search in item"
          >
            ⌕
          </button>
          <button
            className="rail-btn"
            onClick={() => {
              navigator.clipboard?.writeText(item.title);
              notify('Share title copied');
            }}
            title="Share"
          >
            ↗
          </button>
        </aside>
      )}

      {railOpen && activePanel === 'aa' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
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
                    onClick={() => onUpdatePrefs({ fontFamily: f })}
                  >
                    <span>A</span>
                    <small>{f.split(' ')[0]}</small>
                  </button>
                ))}
              </div>
              <div className="stepper-row">
                <button onClick={() => onUpdatePrefs({ fontSizePct: Math.max(85, prefs.fontSizePct - 10) })}>t</button>
                <span>{prefs.fontSizePct}%</span>
                <button onClick={() => onUpdatePrefs({ fontSizePct: Math.min(180, prefs.fontSizePct + 10) })}>T</button>
              </div>
              <div className="stepper-row">
                <button onClick={() => onUpdatePrefs({ lineHeight: Math.max(1.3, Number((prefs.lineHeight - 0.1).toFixed(2))) })}>≡−</button>
                <span>Line {prefs.lineHeight.toFixed(1)}</span>
                <button onClick={() => onUpdatePrefs({ lineHeight: Math.min(2.2, Number((prefs.lineHeight + 0.1).toFixed(2))) })}>≡+</button>
              </div>
              <div className="stepper-row">
                <button onClick={() => onUpdatePrefs({ justify: true })} className={prefs.justify ? 'active' : ''}>Justify</button>
                <button onClick={() => onUpdatePrefs({ justify: false })} className={!prefs.justify ? 'active' : ''}>Left</button>
              </div>
              <div className="stepper-row">
                {(['auto', '2-page', '1-page'] as PageLayoutMode[]).map((m) => (
                  <button key={m} className={prefs.layout === m ? 'active' : ''} onClick={() => onUpdatePrefs({ layout: m })}>
                    {m === 'auto' ? 'Auto' : m === '2-page' ? '2 Pages' : '1 Page'}
                  </button>
                ))}
              </div>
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
                    {t}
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

      {railOpen && activePanel === 'notes' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Highlights &amp; Sketches</strong>
            {item.sketches.length > 0 && (
              <button className="text-btn" onClick={onClearSketches}>Clear Ink</button>
            )}
          </div>
          {item.highlights.length === 0 ? (
            <p className="modal-desc">Select any passage on the page to highlight, add a margin note, or graft to Mandala.</p>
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

      {railOpen && activePanel === 'search' && (
        <div className="aa-popover" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <strong>Search In This Item</strong>
          </div>
          <input
            type="search"
            className="search-input"
            value={inDocQuery}
            onChange={(e) => setInDocQuery(e.target.value)}
            placeholder="Find words in document…"
            autoFocus
          />
          <p className="modal-desc">
            {inDocQuery.trim() ? `${matchCount} match(es) highlighted on canvas.` : 'Type to locate passages.'}
          </p>
        </div>
      )}

      {toast && <div className="toast-pill">{toast}</div>}
    </div>
  );
};
