import React, { useState } from 'react';
import { BrandMark } from './BrandMark';
import { isNativeAndroid } from '../lib/nativeBridge';
import type { CloudProvider, KoshAccessMode } from '../types/sanchaya';

interface AboutModalProps {
  version: string;
  postureLabel: string;
  itemCount: number;
  bookmarkCount: number;
  shelfCount: number;
  provider: CloudProvider;
  googleEmail?: string;
  lastSyncedAt: string | null;
  koshAccessMode: KoshAccessMode;
  koshKeyCount: number;
  onClose: () => void;
}

export const AboutModal: React.FC<AboutModalProps> = ({
  version,
  postureLabel,
  itemCount,
  bookmarkCount,
  shelfCount,
  provider,
  googleEmail,
  lastSyncedAt,
  koshAccessMode,
  koshKeyCount,
  onClose,
}) => {
  const [tab, setTab] = useState<'about' | 'manual' | 'gestures'>('about');
  const [refreshingPwa, setRefreshingPwa] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null);
  const isAndroidApk = isNativeAndroid();
  const runtimeLabel = isAndroidApk ? 'Android Native APK (Capacitor)' : 'Cross-Platform Web PWA';

  const handleForcePwaRefresh = async () => {
    if (refreshingPwa) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setRefreshMsg('Offline — connect to the internet first so your offline copy stays intact.');
      return;
    }
    setRefreshingPwa(true);
    setRefreshMsg('Checking server & pulling latest build…');
    try {
      // Verify live server reachability BEFORE clearing any cached app shell!
      const probeUrl = `${window.location.origin}${window.location.pathname}?refresh_probe=${Date.now()}`;
      const probe = await fetch(probeUrl, { cache: 'no-store' });
      if (!probe.ok) {
        throw new Error(`Server returned ${probe.status}`);
      }

      // Clear app-shell Cache Storage buckets (never touches IndexedDB library or Kosh keys!)
      if ('caches' in window) {
        const keys = await window.caches.keys();
        await Promise.all(
          keys
            .filter((k) => k.startsWith('sanchaya-shell'))
            .map((k) => window.caches.delete(k))
        );
      }

      // Unregister active Service Worker so iOS/iPadOS Home Screen PWA drops the stale bundle cleanly
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(
          regs.map(async (r) => {
            try { await r.update(); } catch {}
            try { await r.unregister(); } catch {}
          })
        );
      }

      setRefreshMsg('Reloading latest Sanchaya build…');
      const freshUrl = `${window.location.origin}${window.location.pathname}?r=${Date.now()}`;
      window.location.replace(freshUrl);
    } catch {
      setRefreshingPwa(false);
      setRefreshMsg('Could not reach server — offline cache was kept untouched.');
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head" style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <BrandMark size={30} />
            <div>
              <h2 style={{ margin: 0, lineHeight: 1.1 }}>Sanchaya</h2>
              <div className="row-meta" style={{ letterSpacing: '0.06em' }}>
                Curate, Contemplate, Create · v{version}
              </div>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className="pill-row" style={{ marginBottom: 14 }}>
          <button type="button" className={`pill ${tab === 'about' ? 'active' : ''}`} onClick={() => setTab('about')}>
            About
          </button>
          <button type="button" className={`pill ${tab === 'manual' ? 'active' : ''}`} onClick={() => setTab('manual')}>
            User Manual
          </button>
          <button type="button" className={`pill ${tab === 'gestures' ? 'active' : ''}`} onClick={() => setTab('gestures')}>
            Gestures &amp; Tips
          </button>
        </div>

        {tab === 'about' && (
          <div className="about-body">
            <div className="about-card">
              <div className="section-kicker" style={{ color: 'var(--terracotta)', marginBottom: 6 }}>
                VAYGA · PROJECT SUTRA
              </div>
              <p className="modal-desc" style={{ margin: 0, color: 'var(--ink)' }}>
                <strong>Sanchaya</strong> (<em>संचय</em> — mindful gathering) is an offline-first reading room, research vault,
                and knowledge synthesis studio. Built for calm, distraction-free deep reading across Pixel Fold, iPad, and Mac,
                it brings PDFs, EPUBs, web essays, full X threads, YouTube talks, spoken reflections, and sketches into one quiet
                library synced through your own Google Drive.
              </p>
            </div>

            <div className="about-meta-grid">
              <div className="about-stat">
                <span className="section-kicker">RUNTIME</span>
                <div className="about-refresh-row">
                  <strong>{runtimeLabel}</strong>
                  {!isAndroidApk && (
                    <button
                      type="button"
                      className="about-refresh-btn"
                      onClick={handleForcePwaRefresh}
                      disabled={refreshingPwa}
                      title="Clear cached PWA shell and reload the latest build (keeps your local library & keys safe)"
                    >
                      {refreshingPwa ? 'Refreshing…' : '↻ Refresh App'}
                    </button>
                  )}
                </div>
                {!isAndroidApk && refreshMsg && (
                  <div className="row-meta" style={{ marginTop: 4, color: 'var(--terracotta)' }}>
                    {refreshMsg}
                  </div>
                )}
              </div>
              <div className="about-stat">
                <span className="section-kicker">DEVICE POSTURE</span>
                <strong>{postureLabel}</strong>
              </div>
              <div className="about-stat">
                <span className="section-kicker">LIBRARY</span>
                <strong>{itemCount} materials · {shelfCount} shelves · {bookmarkCount} bookmarks</strong>
              </div>
              <div className="about-stat">
                <span className="section-kicker">CLOUD &amp; AI ENGINE</span>
                <strong>
                  {provider === 'google'
                    ? `Google Drive${googleEmail ? ` (${googleEmail})` : ''}`
                    : 'Local-Only Vault'}
                  {' · '}
                  {koshAccessMode === 'locked'
                    ? 'Kosh Locked'
                    : `Kosh ${koshAccessMode === 'owned' ? 'Unlocked' : 'Shared'} (${koshKeyCount} keys)`}
                </strong>
                {lastSyncedAt && (
                  <div className="row-meta" style={{ marginTop: 2 }}>
                    Last synced: {new Date(lastSyncedAt).toLocaleString()}
                  </div>
                )}
              </div>
            </div>

            <p className="row-meta" style={{ marginTop: 12, textAlign: 'center' }}>
              Your library, highlights, sketches, and encrypted Yantra Kosh keys stay 100% under your control—zero vendor lock-in.
            </p>
          </div>
        )}

        {tab === 'manual' && (
          <div className="manual-stack">
            <section className="manual-section">
              <h3>1. Curate — Adding Materials &amp; Full X Threads</h3>
              <ul>
                <li><strong>+ Add Material:</strong> Import local PDFs, EPUBs, DOCX, Markdown, HTML, Images, MP4 videos, or ZIP bundles, or clip any Web article, YouTube talk, or X post URL.</li>
                <li><strong>Full X Threads &amp; Inline Videos:</strong> Sharing any post from an X thread unrolls the full thread with inline diagrams, native videos, tables &amp; quotes; web articles rescue YouTube/Vimeo/Loom embeds, HTML5 videos &amp; verbatim code blocks.</li>
                <li><strong>Built-In Reader Mode &amp; Paywall Capture:</strong> Tap <strong>👁 Reader Preview</strong> to inspect cleaned text, images &amp; videos before importing—or tap <strong>🌐 Open &amp; Capture</strong> on Android APK to sign in and capture live pages cleanly.</li>
                <li><strong>Native Android Share Sheet:</strong> In the Android APK, share any link from X, Chrome, or YouTube directly to <strong>Sanchaya</strong>.</li>
                <li><strong>Bookmarks (🔖):</strong> Save tentative links without cluttering your reading shelves; tap <strong>↓</strong> later to clip them offline into your library.</li>
              </ul>
            </section>

            <section className="manual-section">
              <h3>2. Contemplate — Reading, Aa Settings &amp; Checkpoints</h3>
              <ul>
                <li><strong>Per-Material Aa Controls:</strong> Every setting inside <strong>Aa</strong> (font, size, line spacing, Scroll vs. Page Curl, 1-Page vs. 2-Page, PDF Fit/Auto-Crop, theme, brightness) inherits your App Default first, then saves strictly for the open material. Tap <strong>Set Default</strong> to apply globally or <strong>Reset</strong> to revert.</li>
                <li><strong>Automatic Last-Read Checkpoints:</strong> Sanchaya continuously remembers your exact PDF page, Page Curl position, or Scroll paragraph block and restores it automatically when you reopen—synced across devices.</li>
                <li><strong>PDF Fidelity:</strong> PDFs always open in crisp <strong>Original Page</strong> fidelity with pinch/double-tap zoom, Auto-Crop margins, and embedded Table of Contents (📑); switch to <strong>Clean Reflow</strong> anytime per document.</li>
              </ul>
            </section>

            <section className="manual-section">
              <h3>3. Annotate — Highlights, Sketches &amp; Shruti Voice</h3>
              <ul>
                <li><strong>Exact-Word Highlights &amp; Notes:</strong> Drag to select any passage to highlight or underline in Amber, Sage, Indigo, or Terracotta, attach a margin note, or ask Yantra Kosh for an instant definition or translation.</li>
                <li><strong>Page Ink &amp; Sketchpad:</strong> Use the pen/highlighter directly on PDFs and articles, or open the clean Sketchpad canvas inside Notes to draw freehand diagrams with your stylus.</li>
                <li><strong>Shruti Spoken Reflections (🎙):</strong> Record voice thoughts inside any article or PDF; Sanchaya transcribes them (supporting English + Hindi codemix via Sarvam or OpenAI/Gemini) and includes them in exports.</li>
              </ul>
            </section>

            <section className="manual-section">
              <h3>4. Format, Synthesize &amp; Create (Manthan)</h3>
              <ul>
                <li><strong>Standardised Format Presets (▤):</strong> Pick a reusable Format Preset (<em>Editorial Essay</em>, <em>Technical Brief</em>, <em>Thread Digest</em>, or save your own) so articles format consistently while code blocks, diagrams &amp; videos remain strictly protected.</li>
                <li><strong>Live Manthan AI Synthesis:</strong> Tap <strong>↗ Export → ◎ Mandala → Open Mandala Canvas ↗</strong> to synthesize insights across multiple highlighted materials into Accept / Hold / Reject cards and publish your own creations.</li>
                <li><strong>Exports (↗):</strong> Combine one or more materials (with summaries, highlights, sketches, and Shruti notes) into clean PDF, EPUB, DOCX, or Mandala JSON packages.</li>
              </ul>
            </section>

            <section className="manual-section">
              <h3>5. Yantra Kosh (🔑) &amp; Google Drive Sync (●)</h3>
              <ul>
                <li><strong>Google Drive Live Sync:</strong> Connects to <code>My Drive/Sanchaya/</code> to sync shelves, bookmarks, formatted articles, per-article Aa overrides, highlights, and reading checkpoints. Heavy PDFs/EPUBs upload once and download on demand.</li>
                <li><strong>Yantra Kosh:</strong> Unlock your encrypted <code>.yantra-vault</code> (from Google Drive or local file) or redeem a shared invite to power auto-tagging, summaries, formatting, covers, Shruti transcription, and Manthan synthesis.</li>
              </ul>
            </section>
          </div>
        )}

        {tab === 'gestures' && (
          <div className="manual-stack">
            <section className="manual-section">
              <h3>Reader Touch &amp; Stylus Gestures</h3>
              <ul>
                <li><strong>Tap center of page:</strong> Toggle the top reading HUD (Back, Original/Reflow, Format, TOC, Summary, Aa, Export).</li>
                <li><strong>Tap left/right 20% edge or swipe horizontally:</strong> Turn pages smoothly in Page Curl / PDF mode.</li>
                <li><strong>Double-tap or pinch (Original PDF):</strong> Zoom in and out smoothly; tap <em>Reset %</em> inside <strong>Aa</strong> to snap back to 100%.</li>
                <li><strong>Long-press &amp; drag text:</strong> Open the progressive Highlight / Underline / Note / Lookup / Translate bar.</li>
                <li><strong>Right-edge pill tab:</strong> Open the compact Reading Rail (Aa, TOC, Format, Ink, Notes/Shruti, Search, Voice Narration).</li>
                <li><strong>System Back swipe / button:</strong> Steps cleanly back through modals, reader, shelves, and home without closing the app accidentally.</li>
              </ul>
            </section>

            <section className="manual-section">
              <h3>Cross-Device Best Practices</h3>
              <ul>
                <li><strong>Pixel Fold APK + iPad PWA:</strong> Both share the same <code>My Drive/Sanchaya/</code> folder—tap the top sync bar anytime to pull fresh articles, formatted layouts, and checkpoints immediately.</li>
                <li><strong>Offline Diagrams:</strong> Clipping inside the Android APK caches remote article diagrams offline automatically without browser CORS limits.</li>
                <li><strong>Upgrade Single Tweets to Threads:</strong> Open any previously clipped X post, tap <strong>▤ Format → ↻ Re-clip → ✓ Save Format &amp; Sync</strong> to pull the full thread.</li>
              </ul>
            </section>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
          <button type="button" className="primary-btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};
