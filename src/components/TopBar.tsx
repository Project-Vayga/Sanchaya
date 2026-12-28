import React from 'react';
import { BrandMark } from './BrandMark';
import type { CloudProvider, KoshAccessMode, ViewMode } from '../types/sanchaya';
import type { StaleCloudReport } from '../lib/driveSync';

interface TopBarProps {
  title: string;
  subtitle?: string;
  showBack?: boolean;
  onBack?: () => void;
  onOpenAbout?: () => void;
  searchOpen: boolean;
  searchQuery: string;
  searchPlaceholder: string;
  onToggleSearch: () => void;
  onSearchChange: (v: string) => void;
  viewMode?: ViewMode;
  onToggleViewMode?: () => void;
  onOpenTags?: () => void;
  onCycleSort?: () => void;
  sortLabel?: string;
  onOpenImport?: () => void;
  onOpenExport?: () => void;
  onOpenBookmarks?: () => void;
  bookmarkCount: number;
  inBookmarks?: boolean;
  koshAccessMode: KoshAccessMode;
  koshKeyCount: number;
  onOpenKosh: () => void;
  provider: CloudProvider;
  onOpenVault: () => void;
  syncing: boolean;
  syncLabel?: string;
  onSyncNow: () => void;
  staleAlert?: StaleCloudReport | null;
  onSyncNewerOnly?: () => void;
  onDismissStale?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  title,
  subtitle,
  showBack,
  onBack,
  onOpenAbout,
  searchOpen,
  searchQuery,
  searchPlaceholder,
  onToggleSearch,
  onSearchChange,
  viewMode,
  onToggleViewMode,
  onOpenTags,
  onCycleSort,
  sortLabel,
  onOpenImport,
  onOpenExport,
  onOpenBookmarks,
  bookmarkCount,
  inBookmarks,
  koshAccessMode,
  koshKeyCount,
  onOpenKosh,
  provider,
  onOpenVault,
  syncing,
  syncLabel,
  onSyncNow,
  staleAlert,
  onSyncNewerOnly,
  onDismissStale,
}) => {
  return (
    <header className="topbar-wrap">
      <div className="topbar">
        <div className="topbar-left">
          {showBack ? (
            <>
              <button className="icon-btn" onClick={onBack} aria-label="Back" title="Back">←</button>
              <div className="topbar-title-group">
                <h1 className="topbar-title">{title}</h1>
                {subtitle && <span className="topbar-sub">{subtitle}</span>}
              </div>
            </>
          ) : (
            <button
              type="button"
              className="brand-home-btn"
              onClick={onOpenAbout}
              title="About Sanchaya, User Manual &amp; Tips"
              aria-label="About Sanchaya"
            >
              <span className="brand-inline"><BrandMark size={28} /></span>
              <div className="topbar-title-group">
                <h1 className="topbar-title brand-wordmark">{title}</h1>
                {subtitle && (
                  <span className="topbar-sub brand-tagline">
                    {subtitle} <span className="about-info-dot" aria-hidden="true">ⓘ</span>
                  </span>
                )}
              </div>
            </button>
          )}
        </div>

        <div className="topbar-actions">
          <button className={`icon-btn ${searchOpen ? 'active' : ''}`} onClick={onToggleSearch} title="Search" aria-label="Search">⌕</button>
          {onToggleViewMode && viewMode && (
            <button className="icon-btn" onClick={onToggleViewMode} title={`Switch to ${viewMode === 'grid' ? 'List' : 'Grid'} view`} aria-label="Toggle View">
              {viewMode === 'grid' ? '☰' : '⊞'}
            </button>
          )}
          {onOpenBookmarks && (
            <button
              className={`icon-btn icon-badge-btn ${inBookmarks ? 'active' : ''}`}
              onClick={onOpenBookmarks}
              title={`Bookmarks Library (${bookmarkCount})`}
              aria-label="Bookmarks Library"
            >
              🔖
              {bookmarkCount > 0 && <span className="mini-count">{bookmarkCount}</span>}
            </button>
          )}
          {onOpenTags && (
            <button className="icon-btn" onClick={onOpenTags} title="Manage Shelves & Tags" aria-label="Shelves">🏷</button>
          )}
          {onCycleSort && (
            <button className="icon-btn" onClick={onCycleSort} title={`Sort: ${sortLabel}`} aria-label="Sort">⇅</button>
          )}
          {onOpenExport && (
            <button className="icon-btn" onClick={onOpenExport} title="Export (PDF / EPUB / DOCX / Mandala)" aria-label="Export">↗</button>
          )}
          <button
            className={`icon-btn icon-badge-btn ${koshAccessMode !== 'locked' ? 'key-ready' : ''}`}
            onClick={onOpenKosh}
            title={
              koshAccessMode === 'owned'
                ? `Yantra Kosh Unlocked (${koshKeyCount} keys)`
                : koshAccessMode === 'shared'
                ? `Yantra Kosh Shared Access (${koshKeyCount} keys)`
                : 'Yantra Kosh (Unlock Vault or Redeem Invite)'
            }
            aria-label="Yantra Kosh"
          >
            🔑
            {koshKeyCount > 0 && <span className="mini-count ok">{koshKeyCount}</span>}
          </button>
          {onOpenImport && (
            <button className="icon-btn accent-btn" onClick={onOpenImport} title="Add Material or Bookmark" aria-label="Import">+</button>
          )}
          <button
            className="vault-dot-btn"
            onClick={onOpenVault}
            title={provider === 'local' ? 'Local Vault (Tap to connect G/M/A)' : `Connected: ${provider}`}
            aria-label="Vault settings"
          >
            <span className={`status-dot ${provider === 'local' ? 'local' : 'cloud'}`} />
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="search-strip">
          <input
            type="search"
            className="search-input"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={searchPlaceholder}
            autoFocus
          />
          {searchQuery && <button className="text-btn" onClick={() => onSearchChange('')}>Clear</button>}
        </div>
      )}

      <div className="sync-bar" onClick={onSyncNow} role="button" tabIndex={0}>
        <span>{syncing ? (syncLabel || '↻ Syncing with Google Drive…') : (syncLabel || (provider === 'google' ? '↻ Tap to sync with Google Drive' : '☁ Tap to set up Google Drive sync'))}</span>
        <span className="mono-chip">
          {koshAccessMode === 'shared'
            ? 'KOSH SHARED'
            : koshAccessMode === 'owned'
            ? 'KOSH UNLOCKED'
            : provider === 'local'
            ? 'LOCAL ONLY'
            : `${provider.toUpperCase()} SYNC`}
        </span>
      </div>
      {staleAlert && (
        <div className="stale-cloud-banner" role="alert">
          <div className="stale-cloud-copy">
            <strong>⚠ Newer updates on Google Drive</strong>
            <span>
              Another device updated{' '}
              {staleAlert.newerItemCount > 0
                ? `${staleAlert.newerItemCount} material${staleAlert.newerItemCount === 1 ? '' : 's'}${
                    staleAlert.newerItemTitles.length > 0
                      ? ` (${staleAlert.newerItemTitles.map((t) => `"${t.slice(0, 26)}${t.length > 26 ? '…' : ''}"`).join(', ')})`
                      : ''
                  }`
                : staleAlert.newerBookmarkCount > 0
                ? `${staleAlert.newerBookmarkCount} bookmark${staleAlert.newerBookmarkCount === 1 ? '' : 's'}`
                : 'reader defaults'}
              . Pull only newer items without overwriting your edits?
            </span>
          </div>
          <div className="stale-cloud-actions">
            <button
              type="button"
              className="stale-sync-btn"
              disabled={syncing}
              onClick={() => onSyncNewerOnly?.()}
            >
              {syncing ? 'Syncing…' : '↻ Sync Newer Only'}
            </button>
            <button
              type="button"
              className="text-btn"
              onClick={() => onDismissStale?.()}
              aria-label="Dismiss staleness warning"
            >
              Later
            </button>
          </div>
        </div>
      )}
    </header>
  );
};
