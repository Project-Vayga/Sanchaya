import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  KoshCatalog,
  KoshPrefs,
  KoshRuntimeSession,
  SanchayaItem,
  TeamVaultConnection,
} from '../types/sanchaya';
import {
  getSemanticIndexStats,
  indexItemsForSemanticSearch,
  runHybridSemanticSearch,
  runOfflineBooleanSearch,
  type SearchContentFilter,
  type SearchHit,
  type SearchScope,
} from '../lib/searchEngine';
import { koshAskLibrary, koshTranscribeShrutiAudio } from '../lib/koshRouter';

export interface SearchJumpTarget {
  itemId: string;
  pageNumber?: number;
  blockIndex?: number;
  quote?: string;
}

interface SearchModalProps {
  items: SanchayaItem[];
  teamVaults: TeamVaultConnection[];
  activeDocument?: SanchayaItem | null;
  activeFolderTag?: string | null;
  initialScope?: SearchScope;
  initialQuery?: string;
  catalog: KoshCatalog;
  koshPrefs: KoshPrefs;
  koshSession: KoshRuntimeSession;
  onJumpToResult: (target: SearchJumpTarget) => void;
  onOpenAiKeys: () => void;
  onClose: () => void;
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const SOURCE_LABELS: Record<SearchHit['sourceKind'], string> = {
  highlight: '🖍 Highlight',
  note: '🗒 Note',
  voice: '🎙 Voice Note',
  summary: '📋 Summary',
  meta: '📄 Title / Tag',
  passage: '¶ Passage',
};

export const SearchModal: React.FC<SearchModalProps> = ({
  items,
  teamVaults,
  activeDocument = null,
  activeFolderTag = null,
  initialScope,
  initialQuery = '',
  catalog,
  koshPrefs,
  koshSession,
  onJumpToResult,
  onOpenAiKeys,
  onClose,
}) => {
  const defaultScope: SearchScope =
    initialScope || (activeDocument ? 'document' : activeFolderTag ? 'folder' : 'library');

  const [scope, setScope] = useState<SearchScope>(defaultScope);
  const [contentFilter, setContentFilter] = useState<SearchContentFilter>('all');
  const [mode, setMode] = useState<'passages' | 'ask'>('passages');
  const [query, setQuery] = useState(initialQuery);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [usedSemantic, setUsedSemantic] = useState(false);
  const [searching, setSearching] = useState(false);
  const [semanticNote, setSemanticNote] = useState<string | null>(null);

  const [askAnswer, setAskAnswer] = useState<string | null>(null);
  const [askModel, setAskModel] = useState<string>('');
  const [askCitations, setAskCitations] = useState<SearchHit[]>([]);
  const [askBusy, setAskBusy] = useState(false);

  const [indexStats, setIndexStats] = useState<{ indexedCount: number; totalCount: number; chunkCount: number }>({
    indexedCount: 0,
    totalCount: items.length,
    chunkCount: 0,
  });
  const [indexing, setIndexing] = useState(false);
  const [indexStatus, setIndexStatus] = useState<string | null>(null);
  const indexAbortRef = useRef<AbortController | null>(null);

  const [listening, setListening] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);
  const speechRecRef = useRef<BrowserSpeechRecognition | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const effectiveFolderTag = activeFolderTag || activeDocument?.tags?.[0] || null;

  const scopedItems = useMemo(() => {
    if (scope === 'document' && activeDocument) return [activeDocument];
    if (scope === 'folder' && effectiveFolderTag) {
      return items.filter((it) => (it.tags || []).includes(effectiveFolderTag));
    }
    return items;
  }, [scope, activeDocument, effectiveFolderTag, items]);

  const teamVaultMap = useMemo(() => new Map(teamVaults.map((tv) => [tv.id, tv.name])), [teamVaults]);

  useEffect(() => {
    window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => {
      indexAbortRef.current?.abort();
      try { speechRecRef.current?.stop(); } catch { /* ignore */ }
      try { mediaRecorderRef.current?.stop(); } catch { /* ignore */ }
    };
  }, []);

  useEffect(() => {
    let active = true;
    getSemanticIndexStats(items).then((st) => {
      if (active) setIndexStats({ indexedCount: st.indexedCount, totalCount: st.totalCount, chunkCount: st.chunkCount });
    });
    return () => { active = false; };
  }, [items]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      setUsedSemantic(false);
      setSemanticNote(null);
      return;
    }

    const instant = runOfflineBooleanSearch(trimmed, scopedItems, contentFilter, 32);
    setHits(instant);
    setUsedSemantic(false);

    if (mode !== 'passages') return;
    if (koshSession.accessMode === 'locked' || indexStats.indexedCount === 0) return;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      const res = await runHybridSemanticSearch(
        trimmed,
        scopedItems,
        contentFilter,
        catalog,
        koshPrefs,
        koshSession,
        { allowSemantic: true, limit: 32 }
      );
      if (!cancelled) {
        setHits(res.hits);
        setUsedSemantic(res.usedSemantic);
        setSemanticNote(res.semanticNote || null);
        setSearching(false);
      }
    }, 420);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, scopedItems, contentFilter, mode, koshSession.accessMode, indexStats.indexedCount]);

  const handleRunAskLibrary = async (customQuery?: string) => {
    const q = (customQuery ?? query).trim();
    if (!q) return;
    if (koshSession.accessMode === 'locked') {
      setSemanticNote('Unlock AI Keys to use Cognitive "Ask My Library" synthesis.');
      return;
    }
    setAskBusy(true);
    setAskAnswer(null);
    setSemanticNote(null);
    try {
      const searchRes = await runHybridSemanticSearch(
        q,
        scopedItems,
        contentFilter,
        catalog,
        koshPrefs,
        koshSession,
        { allowSemantic: true, limit: 10 }
      );
      const topPassages = searchRes.hits.slice(0, 8);
      setAskCitations(topPassages);
      setHits(searchRes.hits);
      setUsedSemantic(searchRes.usedSemantic);

      if (topPassages.length === 0) {
        setAskAnswer(
          indexStats.indexedCount === 0
            ? 'No exact keyword matches found yet. Tap "Index Library" above so Sanchaya can search conceptually across your library even when exact words differ.'
            : 'No matching passages found in this scope. Try widening scope to "Entire Library".'
        );
        setAskBusy(false);
        return;
      }

      const synth = await koshAskLibrary(
        q,
        topPassages.map((p, idx) => ({
          refNum: idx + 1,
          itemTitle: p.itemTitle,
          sourceKind: SOURCE_LABELS[p.sourceKind],
          pageNumber: p.pageNumber,
          text: p.fullText,
        })),
        catalog,
        koshPrefs,
        koshSession
      );
      setAskAnswer(synth.answer);
      setAskModel(synth.usedModel);
    } catch (err) {
      setSemanticNote(err instanceof Error ? err.message : 'Cognitive search failed.');
    }
    setAskBusy(false);
  };

  const handleIndexLibrary = async () => {
    if (koshSession.accessMode === 'locked') {
      onOpenAiKeys();
      return;
    }
    indexAbortRef.current?.abort();
    const ctrl = new AbortController();
    indexAbortRef.current = ctrl;
    setIndexing(true);
    setIndexStatus('Preparing semantic index…');
    try {
      const res = await indexItemsForSemanticSearch(items, catalog, koshPrefs, koshSession, {
        signal: ctrl.signal,
        onProgress: (m) => setIndexStatus(m),
      });
      const st = await getSemanticIndexStats(items);
      setIndexStats({ indexedCount: st.indexedCount, totalCount: st.totalCount, chunkCount: st.chunkCount });
      setIndexStatus(
        res.indexedNow > 0
          ? `Indexed ${res.indexedNow} material${res.indexedNow === 1 ? '' : 's'} (${st.indexedCount}/${st.totalCount} ready, ${st.chunkCount} passages).`
          : `All ${st.indexedCount} materials are already indexed and up to date.`
      );
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setIndexStatus(err instanceof Error ? err.message : 'Indexing failed.');
      }
    }
    setIndexing(false);
  };

  const handleToggleVoiceSearch = async () => {
    if (listening) {
      try { speechRecRef.current?.stop(); } catch { /* ignore */ }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      setListening(false);
      return;
    }

    setVoiceStatus(null);
    const SpeechRecCtor = (window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    }).SpeechRecognition || (window as unknown as {
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    }).webkitSpeechRecognition;

    if (SpeechRecCtor) {
      try {
        const rec = new SpeechRecCtor();
        rec.lang = 'en-IN';
        rec.interimResults = true;
        rec.maxAlternatives = 1;
        speechRecRef.current = rec;
        let finalText = '';
        rec.onresult = (ev) => {
          let combined = '';
          for (let i = 0; i < ev.results.length; i++) {
            combined += ev.results[i][0]?.transcript || '';
          }
          finalText = combined.trim();
          if (finalText) setQuery(finalText);
        };
        rec.onerror = (ev) => {
          setListening(false);
          setVoiceStatus(ev.error === 'not-allowed' ? 'Microphone permission denied.' : 'Voice capture ended.');
        };
        rec.onend = () => {
          setListening(false);
          if (finalText && mode === 'ask') {
            handleRunAskLibrary(finalText);
          }
        };
        setListening(true);
        setVoiceStatus('Listening… speak your search query');
        rec.start();
        return;
      } catch {
        setListening(false);
      }
    }

    if (koshSession.accessMode === 'locked') {
      setVoiceStatus('Browser voice dictation unavailable here. Unlock AI Keys to use AI voice search.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      audioChunksRef.current = [];
      mediaRecorderRef.current = mr;
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setListening(false);
        const blob = new Blob(audioChunksRef.current, { type: mr.mimeType || 'audio/webm' });
        if (blob.size < 400) return;
        setVoiceStatus('Transcribing voice query…');
        try {
          const sttRes = await koshTranscribeShrutiAudio(blob, koshPrefs, koshSession);
          const transcript = typeof sttRes === 'string' ? sttRes : (sttRes?.transcript || '');
          if (transcript.trim()) {
            setQuery(transcript.trim());
            setVoiceStatus(null);
            if (mode === 'ask') handleRunAskLibrary(transcript.trim());
          } else {
            setVoiceStatus('Could not hear speech clearly.');
          }
        } catch (err) {
          setVoiceStatus(err instanceof Error ? err.message : 'Voice transcription failed.');
        }
      };
      setListening(true);
      setVoiceStatus('Recording voice query… tap 🎙 again to search');
      mr.start();
    } catch {
      setVoiceStatus('Microphone unavailable in this browser.');
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet wide-sheet search-modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Search &amp; Recall</h2>
            <div className="row-meta">
              {scopedItems.length} material{scopedItems.length === 1 ? '' : 's'} in scope
              {indexStats.indexedCount > 0 ? ` · ${indexStats.indexedCount}/${indexStats.totalCount} semantically indexed` : ' · Offline Boolean ready'}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className="search-controls-row">
          <div className="pill-row">
            {activeDocument && (
              <button type="button" className={`pill ${scope === 'document' ? 'active' : ''}`} onClick={() => setScope('document')}>
                📄 This Document
              </button>
            )}
            {effectiveFolderTag && (
              <button type="button" className={`pill ${scope === 'folder' ? 'active' : ''}`} onClick={() => setScope('folder')}>
                📁 {effectiveFolderTag}
              </button>
            )}
            <button type="button" className={`pill ${scope === 'library' ? 'active' : ''}`} onClick={() => setScope('library')}>
              📚 Entire Library
            </button>
          </div>

          <div className="stepper-row dark-on-light" style={{ minWidth: 230 }}>
            <button type="button" className={mode === 'passages' ? 'active' : ''} onClick={() => setMode('passages')}>
              🔍 Find Passages
            </button>
            <button type="button" className={mode === 'ask' ? 'active' : ''} onClick={() => setMode('ask')}>
              ✦ Ask Library
            </button>
          </div>
        </div>

        <form
          className="search-modal-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (mode === 'ask') handleRunAskLibrary();
          }}
        >
          <input
            ref={inputRef}
            type="search"
            className="search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === 'ask'
                ? 'Ask a question across your library (e.g. "What counterarguments to DLC did I highlight?")…'
                : 'Search concepts, quotes, or Boolean ("liquid cooling" OR DLC) AND cost -crypto…'
            }
          />
          <button
            type="button"
            className={`pill ${listening ? 'active' : ''}`}
            onClick={handleToggleVoiceSearch}
            title={listening ? 'Stop listening' : 'Speak search query (English / Hindi)'}
          >
            {listening ? '⏹ Stop' : '🎙'}
          </button>
          {mode === 'ask' && (
            <button type="submit" className="primary-btn" disabled={askBusy || !query.trim()}>
              {askBusy ? 'Thinking…' : 'Ask'}
            </button>
          )}
        </form>

        <div className="search-sub-row">
          <div className="pill-row">
            {([
              ['all', 'All Text'],
              ['highlights', '🖍 Highlights'],
              ['notes', '🗒 Notes & Voice'],
              ['summary', '📋 Summaries'],
            ] as Array<[SearchContentFilter, string]>).map(([k, lbl]) => (
              <button key={k} type="button" className={`pill ${contentFilter === k ? 'active' : ''}`} onClick={() => setContentFilter(k)}>
                {lbl}
              </button>
            ))}
          </div>

          <div className="inline-wrap">
            {indexing ? (
              <button type="button" className="text-btn" onClick={() => indexAbortRef.current?.abort()}>
                ✕ Stop Indexing
              </button>
            ) : (
              <button
                type="button"
                className="text-btn"
                onClick={handleIndexLibrary}
                title="Build local 768-dim semantic vectors in browser storage for conceptual recall"
              >
                {koshSession.accessMode === 'locked'
                  ? '🔑 Unlock AI for Semantic Search'
                  : indexStats.indexedCount < indexStats.totalCount
                  ? `✦ Index Library (${indexStats.indexedCount}/${indexStats.totalCount})`
                  : `✓ Semantic Ready (${indexStats.indexedCount})`}
              </button>
            )}
          </div>
        </div>

        {(voiceStatus || indexStatus || semanticNote) && (
          <div className="formatter-status-banner kind-info" style={{ marginTop: 8 }}>
            <span>{voiceStatus || indexStatus || semanticNote}</span>
          </div>
        )}

        {mode === 'ask' && (askBusy || askAnswer) && (
          <div className="kosh-box ask-answer-card" style={{ marginTop: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span className="section-kicker">✦ COGNITIVE SYNTHESIS</span>
              {askModel && <span className="mono-chip">{askModel}</span>}
            </div>
            {askBusy ? (
              <p className="modal-desc" style={{ margin: 0 }}>Searching your passages &amp; synthesizing grounded answer…</p>
            ) : (
              <>
                <div className="ask-answer-prose">{askAnswer}</div>
                {askCitations.length > 0 && (
                  <div className="ask-citations-wrap">
                    <div className="section-kicker" style={{ marginTop: 10, marginBottom: 6 }}>CLICKABLE SOURCES (TAP TO JUMP)</div>
                    <div className="search-hits-list">
                      {askCitations.map((c, idx) => (
                        <button
                          key={c.id}
                          type="button"
                          className="search-hit-card"
                          onClick={() => {
                            onJumpToResult({ itemId: c.itemId, pageNumber: c.pageNumber, blockIndex: c.blockIndex, quote: c.snippet });
                            onClose();
                          }}
                        >
                          <div className="search-hit-head">
                            <strong>[{idx + 1}] {c.itemTitle}</strong>
                            <span className="mono-chip">
                              {SOURCE_LABELS[c.sourceKind]}
                              {c.pageNumber ? ` · p.${c.pageNumber}` : ''}
                            </span>
                          </div>
                          <div className="search-hit-snippet">{c.snippet}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {mode === 'passages' && (
          <div className="search-results-area">
            {!query.trim() ? (
              <div className="kosh-box" style={{ marginTop: 12 }}>
                <div className="section-kicker">SEARCH TIPS</div>
                <p className="modal-desc" style={{ margin: '4px 0 0' }}>
                  • <strong>Boolean (100% Offline):</strong> <code>("liquid cooling" OR DLC) AND power -crypto</code><br />
                  • <strong>Voice Search:</strong> Tap <strong>🎙</strong> and ask naturally in English or Hindi codemix.<br />
                  • <strong>Semantic Recall:</strong> Index once locally to find ideas even when you forget the exact words, or switch to <strong>✦ Ask Library</strong>.
                </p>
              </div>
            ) : hits.length === 0 && !searching ? (
              <div className="kosh-box" style={{ marginTop: 12, textAlign: 'center' }}>
                <p className="modal-desc" style={{ margin: 0 }}>
                  No matches in this scope for <strong>“{query}”</strong>.
                  {scope !== 'library' ? ' Try switching to Entire Library.' : ''}
                </p>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '10px 0 6px' }}>
                  <span className="section-kicker">
                    {hits.length} MATCH{hits.length === 1 ? '' : 'ES'} {usedSemantic ? '· HYBRID SEMANTIC' : '· BOOLEAN / KEYWORD'}
                  </span>
                  {searching && <span className="row-meta">Refining with semantic recall…</span>}
                </div>
                <div className="search-hits-list">
                  {hits.map((h) => {
                    const teamName = h.vaultId ? teamVaultMap.get(h.vaultId) : undefined;
                    return (
                      <button
                        key={h.id}
                        type="button"
                        className="search-hit-card"
                        onClick={() => {
                          onJumpToResult({ itemId: h.itemId, pageNumber: h.pageNumber, blockIndex: h.blockIndex, quote: h.snippet });
                          onClose();
                        }}
                      >
                        <div className="search-hit-head">
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <span className="type-pill">{h.materialType}</span>
                            <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.itemTitle}</strong>
                            {teamName && <span className="mono-chip">👥 {teamName}</span>}
                          </span>
                          <span className="mono-chip">
                            {SOURCE_LABELS[h.sourceKind]}
                            {h.pageNumber ? ` · p.${h.pageNumber}` : ''}
                            {h.matchReason === 'semantic' ? ' · ✦' : h.matchReason === 'hybrid' ? ' · ✦✓' : ''}
                          </span>
                        </div>
                        <div className="search-hit-snippet">{h.snippet}</div>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        <div className="modal-foot">
          <span className="row-meta">
            Supports AND / OR / NOT / "phrases" · Tap any result to jump straight to that spot
          </span>
          <button type="button" className="pill" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};
