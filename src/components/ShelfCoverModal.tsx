import React, { useEffect, useRef, useState } from 'react';
import {
  SHELF_EMBLEMS,
  compressImageDataUrl,
  generateIndependentShelfCoverUri,
  matchShelfEmblemId,
} from '../lib/coverGenerator';
import { fetchImageAsOfflineDataUrl } from '../lib/nativeBridge';
import {
  searchShelfCoverPhotos,
  trackUnsplashDownload,
  type ShelfPhotoResult,
} from '../lib/photoSearch';

interface ShelfCoverModalProps {
  shelfName: string;
  currentEmblemId?: string;
  hasCustomPhoto: boolean;
  unsplashKey?: string;
  onOpenKosh: () => void;
  onClose: () => void;
  onSelectEmblem: (emblemId: string) => void;
  onSelectPhotoDataUrl: (
    dataUrl: string,
    source: 'photo-search' | 'upload',
    credit?: { name?: string; url?: string }
  ) => void;
  onResetToAutoEmblem: () => void;
}

export const ShelfCoverModal: React.FC<ShelfCoverModalProps> = ({
  shelfName,
  currentEmblemId,
  hasCustomPhoto,
  unsplashKey,
  onOpenKosh,
  onClose,
  onSelectEmblem,
  onSelectPhotoDataUrl,
  onResetToAutoEmblem,
}) => {
  const [tab, setTab] = useState<'photo' | 'emblem' | 'upload'>('photo');
  const [query, setQuery] = useState(shelfName);
  const [results, setResults] = useState<ShelfPhotoResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [imageUrlInput, setImageUrlInput] = useState('');
  const [statusMsg, setStatusMsg] = useState<{ kind: 'info' | 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const hasUnsplash = Boolean(unsplashKey?.trim());
  const activeEmblemId = currentEmblemId || matchShelfEmblemId(shelfName, 'custom');

  const runPhotoSearch = async (q: string) => {
    const clean = q.trim();
    if (!clean) return;
    setSearching(true);
    setStatusMsg({
      kind: 'info',
      text: hasUnsplash
        ? `Searching Unsplash for "${clean}"…`
        : `Searching Openverse & Wikimedia for "${clean}"…`,
    });
    try {
      const resp = await searchShelfCoverPhotos(clean, unsplashKey);
      setResults(resp.results);
      if (resp.results.length === 0) {
        setStatusMsg({
          kind: 'info',
          text: resp.notice || `No photos found for "${clean}". Try a broader visual keyword (e.g. "circuit", "architecture", "globe").`,
        });
      } else if (resp.notice) {
        setStatusMsg({ kind: 'info', text: resp.notice });
      } else {
        setStatusMsg(null);
      }
    } catch {
      setStatusMsg({ kind: 'err', text: 'Photo search could not connect right now. Pick a Subject Emblem or upload an image.' });
    }
    setSearching(false);
  };

  useEffect(() => {
    runPhotoSearch(shelfName);
  }, [shelfName, unsplashKey]);

  const handlePickPhoto = async (photo: ShelfPhotoResult) => {
    if (applyingId) return;
    setApplyingId(photo.id);
    if (photo.source === 'Unsplash') {
      setStatusMsg({ kind: 'info', text: `Applying Unsplash photo by ${photo.creditName || 'photographer'}…` });
      // Per Unsplash API guidelines: hotlink photo.urls.regular directly & ping download_location!
      await trackUnsplashDownload(photo.downloadLocation, unsplashKey);
      onSelectPhotoDataUrl(photo.fullUrl, 'photo-search', {
        name: photo.creditName,
        url: photo.creditUrl,
      });
      setApplyingId(null);
      onClose();
      return;
    }

    setStatusMsg({ kind: 'info', text: `Caching cover photo from ${photo.source}…` });
    try {
      const cached = await fetchImageAsOfflineDataUrl(photo.thumbUrl, 640);
      onSelectPhotoDataUrl(cached || photo.thumbUrl, 'photo-search');
      onClose();
    } catch {
      onSelectPhotoDataUrl(photo.thumbUrl, 'photo-search');
      onClose();
    }
    setApplyingId(null);
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setApplyingId('upload');
    setStatusMsg({ kind: 'info', text: 'Compressing shelf image…' });
    try {
      const rawUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read file.'));
        reader.readAsDataURL(f);
      });
      const compressed = await compressImageDataUrl(rawUrl, 600);
      onSelectPhotoDataUrl(compressed, 'upload');
      onClose();
    } catch (err) {
      setStatusMsg({ kind: 'err', text: err instanceof Error ? err.message : 'Upload failed.' });
    }
    setApplyingId(null);
  };

  const handleApplyUrl = async () => {
    const clean = imageUrlInput.trim();
    if (!clean || !/^https?:\/\//i.test(clean)) {
      setStatusMsg({ kind: 'err', text: 'Enter a valid http(s) image URL.' });
      return;
    }
    setApplyingId('url');
    setStatusMsg({ kind: 'info', text: 'Fetching & caching shelf image URL…' });
    try {
      const cached = await fetchImageAsOfflineDataUrl(clean, 600);
      onSelectPhotoDataUrl(cached || clean, 'upload');
      onClose();
    } catch {
      onSelectPhotoDataUrl(clean, 'upload');
      onClose();
    }
    setApplyingId(null);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Shelf Cover · {shelfName}</h2>
            <div className="row-meta">
              {hasUnsplash
                ? '✦ Unsplash Connected · Editorial photography, emblems, or custom upload'
                : 'Add your Unsplash Access Key in Account & AI Keys for studio photography'}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>

        <div className="shelf-pills" style={{ paddingBottom: 10 }}>
          <button type="button" className={`pill ${tab === 'photo' ? 'active' : ''}`} onClick={() => setTab('photo')}>
            🔍 {hasUnsplash ? 'Unsplash Photos' : 'Search Photos'}
          </button>
          <button type="button" className={`pill ${tab === 'emblem' ? 'active' : ''}`} onClick={() => setTab('emblem')}>
            ✦ Subject Emblems
          </button>
          <button type="button" className={`pill ${tab === 'upload' ? 'active' : ''}`} onClick={() => setTab('upload')}>
            📁 Upload / URL
          </button>
        </div>

        {tab === 'photo' && (
          <div className="form-stack">
            {!hasUnsplash && (
              <div className="formatter-status-banner kind-info" style={{ marginTop: 0 }}>
                <span>Add your Unsplash Access Key in Account & AI Keys → AI Keys to unlock studio-grade Unsplash search.</span>
                <button
                  type="button"
                  className="pill active"
                  style={{ flexShrink: 0 }}
                  onClick={() => {
                    onClose();
                    onOpenKosh();
                  }}
                >
                  🔑 Open AI Keys
                </button>
              </div>
            )}

            <form
              className="input-inline"
              onSubmit={(e) => {
                e.preventDefault();
                runPhotoSearch(query);
              }}
            >
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search keyword (e.g., microchip, architecture, globe, security)…"
                disabled={searching || Boolean(applyingId)}
              />
              <button type="submit" className="primary-btn" disabled={searching || !query.trim()}>
                {searching ? 'Searching…' : 'Search'}
              </button>
            </form>

            {results.length > 0 && (
              <div className="photo-search-grid">
                {results.map((ph) => (
                  <button
                    key={ph.id}
                    type="button"
                    className={`photo-pick-tile ${applyingId === ph.id ? 'busy' : ''}`}
                    disabled={Boolean(applyingId)}
                    onClick={() => handlePickPhoto(ph)}
                    title={`${ph.title} (${ph.credit})`}
                  >
                    <img src={ph.thumbUrl} alt={ph.title} loading="lazy" />
                    <span className="photo-source-tag">
                      {ph.source === 'Unsplash' && ph.creditName ? ph.creditName : ph.source}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'emblem' && (
          <div className="emblem-picker-grid">
            {SHELF_EMBLEMS.map((emb) => {
              const previewUri = generateIndependentShelfCoverUri(shelfName, 'custom', emb.id);
              const isSelected = !hasCustomPhoto && activeEmblemId === emb.id;
              return (
                <button
                  key={emb.id}
                  type="button"
                  className={`emblem-pick-tile ${isSelected ? 'active' : ''}`}
                  onClick={() => {
                    onSelectEmblem(emb.id);
                    onClose();
                  }}
                >
                  <img src={previewUri} alt={emb.label} />
                  <span>{emb.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {tab === 'upload' && (
          <div className="form-stack">
            <div className="kosh-box form-stack">
              <div className="section-kicker">UPLOAD FROM DEVICE GALLERY / FILES</div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={handleUploadFile}
              />
              <button
                type="button"
                className="primary-btn"
                disabled={Boolean(applyingId)}
                onClick={() => fileInputRef.current?.click()}
              >
                📁 Choose Image from Device
              </button>
            </div>

            <div className="kosh-box form-stack">
              <div className="section-kicker">OR PASTE IMAGE URL</div>
              <div className="input-inline">
                <input
                  type="url"
                  value={imageUrlInput}
                  onChange={(e) => setImageUrlInput(e.target.value)}
                  placeholder="https://example.com/shelf-cover.jpg"
                  disabled={Boolean(applyingId)}
                />
                <button
                  type="button"
                  className="pill active"
                  disabled={Boolean(applyingId) || !imageUrlInput.trim()}
                  onClick={handleApplyUrl}
                >
                  Apply URL
                </button>
              </div>
            </div>
          </div>
        )}

        {statusMsg && (
          <div className={`formatter-status-banner kind-${statusMsg.kind}`} style={{ marginTop: 10 }}>
            <span>{statusMsg.text}</span>
          </div>
        )}

        <div className="modal-foot">
          <button
            type="button"
            className="text-btn"
            onClick={() => {
              onResetToAutoEmblem();
              onClose();
            }}
          >
            ↺ Reset to Editorial Cover
          </button>
          <button type="button" className="pill" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};
