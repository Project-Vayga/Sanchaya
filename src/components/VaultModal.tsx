import React, { useRef, useState } from 'react';
import type { CloudProvider, VaultConfig } from '../types/sanchaya';
import { DEFAULT_DRIVE_FOLDER_NAME, PROVIDER_DEFAULTS } from '../lib/vaultSync';

interface VaultModalProps {
  config: VaultConfig;
  itemCount: number;
  bookmarkCount: number;
  cloudOnlyCount: number;
  googleConnected: boolean;
  googleEmail: string;
  syncing: boolean;
  syncStatusText: string | null;
  onClose: () => void;
  onConnectAndSyncGoogle: (folderName: string) => Promise<void>;
  onSyncNow: () => Promise<void>;
  onDownloadAllCloudFiles: () => Promise<void>;
  onDisconnectGoogle: () => void;
  onSaveVaultConfig: (provider: CloudProvider, folderName?: string) => void;
  onExportBackup: () => void;
  onImportBackup: (file: File) => Promise<void>;
}

export const VaultModal: React.FC<VaultModalProps> = ({
  config,
  itemCount,
  bookmarkCount,
  cloudOnlyCount,
  googleConnected,
  googleEmail,
  syncing,
  syncStatusText,
  onClose,
  onConnectAndSyncGoogle,
  onSyncNow,
  onDownloadAllCloudFiles,
  onDisconnectGoogle,
  onSaveVaultConfig,
  onExportBackup,
  onImportBackup,
}) => {
  const [selected, setSelected] = useState<CloudProvider>(config.provider);
  const [folderName, setFolderName] = useState(config.driveFolderName || DEFAULT_DRIVE_FOLDER_NAME);
  const [localMsg, setLocalMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const backupFileRef = useRef<HTMLInputElement | null>(null);

  const cleanFolder = folderName.replace(/[\\/]+/g, '').trim() || DEFAULT_DRIVE_FOLDER_NAME;

  const handlePrimaryAction = async () => {
    setLocalMsg(null);
    if (selected === 'google') {
      try {
        await onConnectAndSyncGoogle(cleanFolder);
        setLocalMsg({ ok: true, text: `Synced with My Drive/${cleanFolder}/ cleanly.` });
      } catch (err) {
        setLocalMsg({ ok: false, text: err instanceof Error ? err.message : 'Google Drive sync failed.' });
      }
      return;
    }
    if (selected === 'local') {
      onSaveVaultConfig('local', cleanFolder);
      setLocalMsg({ ok: true, text: 'Switched to Local-Only offline mode.' });
      return;
    }
    setLocalMsg({
      ok: false,
      text: `${PROVIDER_DEFAULTS[selected].label} is planned for the native Capacitor build. Use Google Drive for live browser & PWA sync today.`,
    });
  };

  return (
    <div className="modal-backdrop" onClick={() => { if (!syncing) onClose(); }}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Cloud Library Sync &amp; Vault Storage</h2>
            <div className="row-meta">
              {itemCount} material{itemCount === 1 ? '' : 's'} · {bookmarkCount} bookmark{bookmarkCount === 1 ? '' : 's'}
              {cloudOnlyCount > 0 ? ` · ${cloudOnlyCount} in cloud (on-demand)` : ' · All downloaded offline'}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={syncing}>✕</button>
        </div>

        {/* Provider Cards */}
        <div className="provider-grid">
          {(['google', 'local', 'microsoft', 'apple'] as CloudProvider[]).map((p) => (
            <button
              key={p}
              type="button"
              className={`provider-card ${selected === p ? 'active' : ''} ${!PROVIDER_DEFAULTS[p].live ? 'planned-card' : ''}`}
              onClick={() => setSelected(p)}
            >
              <strong>{PROVIDER_DEFAULTS[p].label}</strong>
              <small>{PROVIDER_DEFAULTS[p].note}</small>
            </button>
          ))}
        </div>

        {/* Live Google Drive Sync Panel */}
        {selected === 'google' && (
          <div className="kosh-box form-stack" style={{ marginTop: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="section-kicker">GOOGLE DRIVE · TOP-LEVEL SIBLING FOLDER</span>
              <span className={`mono-chip ${googleConnected ? 'chip-ok' : ''}`}>
                {googleConnected ? `✓ ${googleEmail || 'SIGNED IN'}` : 'SIGN-IN NEEDED'}
              </span>
            </div>

            <label className="form-stack">
              <span>Top-Level Folder Name in Google Drive (sibling to YantraVault &amp; YantraKosh)</span>
              <div className="input-inline">
                <span className="drive-prefix-pill">My Drive /</span>
                <input
                  value={folderName}
                  onChange={(e) => setFolderName(e.target.value)}
                  placeholder="Sanchaya"
                  disabled={syncing}
                />
                <span className="drive-prefix-pill">/</span>
              </div>
            </label>

            <p className="modal-desc" style={{ margin: 0 }}>
              <strong>How cross-device sync works:</strong> Clipped articles, Bookmarks, Shelves, highlights, notes, sketches &amp; summaries sync immediately via <code>sanchaya-library.json</code>. Heavy PDFs/EPUBs/videos upload once into <code>files/</code> and download on-demand when tapped on your other devices.
            </p>

            <div className="inline-wrap" style={{ marginTop: 4 }}>
              <button type="button" className="primary-btn" onClick={handlePrimaryAction} disabled={syncing}>
                {syncing
                  ? syncStatusText || 'Syncing…'
                  : googleConnected && config.provider === 'google'
                  ? `↻ Sync Now (My Drive/${cleanFolder}/)`
                  : `Sign in & Sync to My Drive/${cleanFolder}/`}
              </button>

              {config.provider === 'google' && googleConnected && (
                <button
                  type="button"
                  className="pill"
                  disabled={syncing}
                  onClick={async () => {
                    setLocalMsg(null);
                    try {
                      await onSyncNow();
                      setLocalMsg({ ok: true, text: 'Pull & push completed.' });
                    } catch (err) {
                      setLocalMsg({ ok: false, text: err instanceof Error ? err.message : 'Sync failed.' });
                    }
                  }}
                >
                  ↻ Quick Pull/Push
                </button>
              )}

              {cloudOnlyCount > 0 && (
                <button
                  type="button"
                  className="pill active"
                  disabled={syncing}
                  onClick={async () => {
                    setLocalMsg(null);
                    try {
                      await onDownloadAllCloudFiles();
                      setLocalMsg({ ok: true, text: 'All cloud files downloaded for offline reading.' });
                    } catch (err) {
                      setLocalMsg({ ok: false, text: err instanceof Error ? err.message : 'Download failed.' });
                    }
                  }}
                >
                  ↓ Download All Offline ({cloudOnlyCount})
                </button>
              )}

              {(googleConnected || config.provider === 'google') && (
                <button
                  type="button"
                  className="text-btn"
                  disabled={syncing}
                  onClick={() => {
                    onDisconnectGoogle();
                    setSelected('local');
                    setLocalMsg({ ok: true, text: 'Disconnected Google Drive sync (your local library remains intact).' });
                  }}
                >
                  Disconnect
                </button>
              )}
            </div>
          </div>
        )}

        {selected === 'local' && (
          <div className="kosh-box" style={{ marginTop: 14 }}>
            <div className="section-kicker">LOCAL OFFLINE STORAGE</div>
            <p className="modal-desc" style={{ margin: '6px 0 10px' }}>
              Everything stays strictly inside this browser’s IndexedDB storage. Switch to Google Drive above anytime to read across Pixel Fold, iPad, iPhone, and MacBook.
            </p>
            {config.provider !== 'local' && (
              <button type="button" className="primary-btn" onClick={handlePrimaryAction}>
                Switch to Local-Only Mode
              </button>
            )}
          </div>
        )}

        {/* Offline Backup Export / Import Fallback */}
        <div className="kosh-box" style={{ marginTop: 12 }}>
          <div className="section-kicker">PORTABLE BACKUP FILE (.SANCHAYA-BACKUP.JSON)</div>
          <div className="inline-wrap" style={{ marginTop: 8 }}>
            <button type="button" className="pill" onClick={onExportBackup} disabled={syncing}>
              ↓ Export Backup File
            </button>
            <input
              ref={backupFileRef}
              type="file"
              accept=".json"
              style={{ display: 'none' }}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (!f) return;
                try {
                  await onImportBackup(f);
                  setLocalMsg({ ok: true, text: `Merged backup from ${f.name} cleanly.` });
                } catch (err) {
                  setLocalMsg({ ok: false, text: err instanceof Error ? err.message : 'Invalid backup file.' });
                }
              }}
            />
            <button type="button" className="pill" onClick={() => backupFileRef.current?.click()} disabled={syncing}>
              ↑ Import / Merge Backup
            </button>
          </div>
        </div>

        {(syncStatusText || localMsg) && (
          <p
            className="modal-desc"
            style={{
              marginTop: 12,
              marginBottom: 0,
              color: localMsg ? (localMsg.ok ? '#2f855a' : '#b91c1c') : 'var(--ink-muted)',
            }}
          >
            {syncing ? `↻ ${syncStatusText}` : localMsg ? `${localMsg.ok ? '✓ ' : '✕ '}${localMsg.text}` : ''}
          </p>
        )}

        <div className="modal-foot">
          <span className="row-meta">
            {config.lastSyncedAt
              ? `Last synced: ${new Date(config.lastSyncedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}`
              : 'Not synced to cloud yet'}
          </span>
          <button type="button" className="pill" onClick={onClose} disabled={syncing}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
