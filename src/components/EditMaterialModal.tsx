import React, { useRef, useState } from 'react';
import type {
  CoverMode,
  KoshCatalog,
  KoshPrefs,
  KoshRuntimeSession,
  SanchayaItem,
} from '../types/sanchaya';
import { compressImageDataUrl, resolveActiveCover } from '../lib/coverGenerator';
import { fetchImageAsOfflineDataUrl } from '../lib/nativeBridge';
import { koshAutoTagAndDescribe } from '../lib/koshRouter';

interface EditMaterialModalProps {
  item: SanchayaItem;
  existingShelves: string[];
  catalog: KoshCatalog;
  koshPrefs: KoshPrefs;
  koshSession: KoshRuntimeSession;
  onClose: () => void;
  onSaveMaterial: (patch: {
    title: string;
    author: string;
    description: string;
    tags: string[];
  }) => void;
  onSetCoverMode: (mode: CoverMode) => void;
  onSetCustomCover: (dataUrl: string) => Promise<void>;
  onRestoreOriginalCover: () => Promise<void>;
  onGenerateSvgCover: () => Promise<void>;
  onGenerateRasterCover: () => Promise<void>;
  onOpenKosh: () => void;
}

export const EditMaterialModal: React.FC<EditMaterialModalProps> = ({
  item,
  existingShelves,
  catalog,
  koshPrefs,
  koshSession,
  onClose,
  onSaveMaterial,
  onSetCoverMode,
  onSetCustomCover,
  onRestoreOriginalCover,
  onGenerateSvgCover,
  onGenerateRasterCover,
  onOpenKosh,
}) => {
  const [title, setTitle] = useState(item.title);
  const [author, setAuthor] = useState(item.author);
  const [description, setDescription] = useState(item.description);
  const [tags, setTags] = useState<string[]>(item.tags);
  const [newTagInput, setNewTagInput] = useState('');
  const [suggestedTags, setSuggestedTags] = useState<string[]>([]);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [urlBoxOpen, setUrlBoxOpen] = useState(false);
  const [coverUrlInput, setCoverUrlInput] = useState('');
  const coverUploadRef = useRef<HTMLInputElement | null>(null);

  const koshUnlocked = koshSession.accessMode !== 'locked' && Object.keys(koshSession.keys).length > 0;
  const resolved = resolveActiveCover(item);

  const addTag = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    if (!tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setTags((prev) => [...prev, clean]);
    }
  };

  const removeTag = (tagToRemove: string) => {
    setTags((prev) => prev.filter((t) => t !== tagToRemove));
  };

  const toggleShelfTag = (shelfTag: string) => {
    if (tags.includes(shelfTag)) removeTag(shelfTag);
    else addTag(shelfTag);
  };

  const handleSuggestTags = async () => {
    if (!koshUnlocked) {
      onOpenKosh();
      return;
    }
    setBusyMsg('Asking Yantra Kosh for topic tags & summary…');
    setStatusMsg(null);
    try {
      const noteText = (item.notes || []).map((n) => n.text).join('\n');
      const excerpt = [
        `Type: ${item.materialType}`,
        `Author/Source: ${author}`,
        noteText ? `My Notes: ${noteText}` : '',
        item.paragraphs.slice(0, 8).join('\n'),
      ]
        .filter(Boolean)
        .join('\n');

      const res = await koshAutoTagAndDescribe(
        title,
        excerpt,
        existingShelves,
        catalog,
        koshPrefs,
        koshSession
      );
      setSuggestedTags(res.tags);
      if (res.description) setDescription(res.description);
      setStatusMsg({
        ok: true,
        text:
          res.tags.length > 0
            ? 'Tap any suggested chip below to add it to this material.'
            : 'Updated description. Add custom Shelf tags below.',
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Tag suggestion failed.' });
    }
    setBusyMsg(null);
  };

  const runCoverAction = async (label: string, fn: () => Promise<void>) => {
    setBusyMsg(label);
    setStatusMsg(null);
    try {
      await fn();
      setStatusMsg({ ok: true, text: 'Cover updated cleanly (original cover kept safe).' });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Cover update failed.' });
    }
    setBusyMsg(null);
  };

  const handleUploadCustomCoverFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await runCoverAction('Compressing custom cover image…', async () => {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read selected image.'));
        reader.readAsDataURL(file);
      });
      const compressed = await compressImageDataUrl(dataUrl, 640);
      await onSetCustomCover(compressed);
    });
  };

  const handleApplyCoverUrl = async () => {
    const clean = coverUrlInput.trim();
    if (!clean || !/^https?:\/\//i.test(clean)) {
      setStatusMsg({ ok: false, text: 'Enter a valid http(s) image URL.' });
      return;
    }
    await runCoverAction('Fetching & caching cover image…', async () => {
      const cached = await fetchImageAsOfflineDataUrl(clean, 640);
      await onSetCustomCover(cached || clean);
      setCoverUrlInput('');
      setUrlBoxOpen(false);
    });
  };

  const canRestoreOriginal =
    Boolean(item.nativeCoverDataUrl) ||
    (item.materialType === 'PDF' && Boolean(item.hasLocalBlob)) ||
    item.materialType === 'YT';

  return (
    <div className="modal-backdrop" onClick={() => { if (!busyMsg) onClose(); }}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Edit Material, Shelves &amp; Cover</h2>
            <div className="row-meta">
              <span className="type-pill">{item.materialType}</span>{' '}
              {item.kind === 'video' ? 'Always visible in Videos shelf + any topic shelves below' : 'Appears on every Shelf checked below'}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={Boolean(busyMsg)}>✕</button>
        </div>

        <div className="export-grid">
          {/* Left Column: Metadata & Editable Shelves/Tags */}
          <div className="form-stack">
            <label>
              <span>Material Title</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              <span>Author / Channel / Source</span>
              <input value={author} onChange={(e) => setAuthor(e.target.value)} />
            </label>
            <label>
              <span>Cover Description (1–2 lines explaining what this material is)</span>
              <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={160} />
            </label>

            <div className="kosh-box form-stack">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="section-kicker">ASSIGNED SHELVES / TAGS ({tags.length})</span>
                <button
                  type="button"
                  className="pill"
                  disabled={Boolean(busyMsg)}
                  onClick={handleSuggestTags}
                >
                  ✦ Suggest via Kosh
                </button>
              </div>

              {tags.length === 0 ? (
                <div className="row-meta">
                  {item.kind === 'video'
                    ? 'In default Videos shelf (add topic tags below to cross-file).'
                    : 'Currently in Unsorted shelf. Add or check a Shelf below.'}
                </div>
              ) : (
                <div className="tag-cloud" style={{ margin: '2px 0' }}>
                  {tags.map((t) => (
                    <span key={t} className="editable-tag-chip">
                      {t}
                      <button type="button" onClick={() => removeTag(t)} aria-label={`Remove ${t}`}>×</button>
                    </span>
                  ))}
                </div>
              )}

              {suggestedTags.length > 0 && (
                <div style={{ marginTop: 4 }}>
                  <div className="row-meta" style={{ marginBottom: 4 }}>Kosh suggestions (tap to accept):</div>
                  <div className="tag-cloud" style={{ margin: 0 }}>
                    {suggestedTags.map((st) => (
                      <button
                        key={st}
                        type="button"
                        className={`pill ${tags.includes(st) ? 'active' : ''}`}
                        onClick={() => {
                          addTag(st);
                          setSuggestedTags((prev) => prev.filter((x) => x !== st));
                        }}
                      >
                        + {st}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="input-inline" style={{ marginTop: 6 }}>
                <input
                  value={newTagInput}
                  onChange={(e) => setNewTagInput(e.target.value)}
                  placeholder="Add new Shelf tag (e.g., AI Strategy)…"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addTag(newTagInput);
                      setNewTagInput('');
                    }
                  }}
                />
                <button
                  type="button"
                  className="pill active"
                  onClick={() => {
                    addTag(newTagInput);
                    setNewTagInput('');
                  }}
                >
                  + Add
                </button>
              </div>

              {existingShelves.length > 0 && (
                <div style={{ marginTop: 6 }}>
                  <div className="row-meta" style={{ marginBottom: 4 }}>Existing Library Shelves:</div>
                  <div className="tag-cloud" style={{ margin: 0 }}>
                    {existingShelves.map((sh) => {
                      const on = tags.includes(sh);
                      return (
                        <button
                          key={sh}
                          type="button"
                          className={`pill ${on ? 'active' : ''}`}
                          onClick={() => toggleShelfTag(sh)}
                        >
                          {on ? '✓ ' : '+ '}{sh}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Non-Destructive 3-Tier Cover Studio */}
          <div className="form-stack">
            <div className="kosh-box form-stack">
              <div className="section-kicker">NON-DESTRUCTIVE COVER STUDIO</div>
              <div className="cover-studio-preview">
                <img src={resolved.src} alt={title} className="cover-studio-img" />
                <span className="card-type-badge">{resolved.effectiveMode.toUpperCase()}</span>
              </div>
              <p className="modal-desc" style={{ margin: 0 }}>
                Original covers (PDF Page 1, EPUB, YouTube) are never deleted when trying AI covers. Switch modes or restore anytime:
              </p>

              <div className="cover-action-grid">
                {canRestoreOriginal && (
                  <button
                    type="button"
                    className={`pill ${resolved.effectiveMode === 'native' ? 'active' : ''}`}
                    disabled={Boolean(busyMsg)}
                    onClick={() => runCoverAction('Restoring original cover…', onRestoreOriginalCover)}
                  >
                    ↺ Original Cover
                  </button>
                )}
                <button
                  type="button"
                  className={`pill ${resolved.effectiveMode === 'ai-svg' ? 'active' : ''}`}
                  disabled={Boolean(busyMsg)}
                  onClick={() => {
                    if (!koshUnlocked) { onOpenKosh(); return; }
                    runCoverAction('Designing $0 AI SVG editorial cover…', onGenerateSvgCover);
                  }}
                >
                  ✦ Free AI SVG Cover
                </button>
                <button
                  type="button"
                  className={`pill ${resolved.effectiveMode === 'ai-raster' ? 'active' : ''}`}
                  disabled={Boolean(busyMsg)}
                  onClick={() => {
                    if (!koshUnlocked) { onOpenKosh(); return; }
                    runCoverAction('Generating paid raster cover…', onGenerateRasterCover);
                  }}
                >
                  🖼 AI Raster (Paid)
                </button>
                <input
                  ref={coverUploadRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={handleUploadCustomCoverFile}
                />
                <button
                  type="button"
                  className={`pill ${resolved.effectiveMode === 'custom' ? 'active' : ''}`}
                  disabled={Boolean(busyMsg)}
                  onClick={() => coverUploadRef.current?.click()}
                >
                  📁 Upload Image
                </button>
                <button
                  type="button"
                  className={`pill ${urlBoxOpen ? 'active' : ''}`}
                  disabled={Boolean(busyMsg)}
                  onClick={() => setUrlBoxOpen((v) => !v)}
                >
                  🔗 Image URL
                </button>
                <button
                  type="button"
                  className={`pill ${resolved.effectiveMode === 'procedural' ? 'active' : ''}`}
                  disabled={Boolean(busyMsg)}
                  onClick={() => onSetCoverMode('procedural')}
                >
                  ◎ Minimal Motif
                </button>
              </div>
              {urlBoxOpen && (
                <div className="cover-url-row">
                  <input
                    type="url"
                    value={coverUrlInput}
                    onChange={(e) => setCoverUrlInput(e.target.value)}
                    placeholder="https://example.com/cover.jpg"
                    disabled={Boolean(busyMsg)}
                  />
                  <button
                    type="button"
                    className="pill active"
                    disabled={Boolean(busyMsg) || !coverUrlInput.trim()}
                    onClick={handleApplyCoverUrl}
                  >
                    Apply
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {busyMsg && <p className="modal-desc" style={{ marginTop: 10 }}>↻ {busyMsg}</p>}
        {statusMsg && !busyMsg && (
          <p className="modal-desc" style={{ color: statusMsg.ok ? '#2f855a' : '#b91c1c', marginTop: 10 }}>
            {statusMsg.ok ? '✓ ' : '✕ '}
            {statusMsg.text}
          </p>
        )}

        <div className="modal-foot">
          <button type="button" className="pill" onClick={onClose} disabled={Boolean(busyMsg)}>Cancel</button>
          <button
            type="button"
            className="primary-btn"
            disabled={Boolean(busyMsg)}
            onClick={() => {
              onSaveMaterial({
                title: title.trim() || item.title,
                author: author.trim() || item.author,
                description: description.trim() || item.description,
                tags,
              });
              onClose();
            }}
          >
            Save Changes
          </button>
        </div>
      </div>
    </div>
  );
};
