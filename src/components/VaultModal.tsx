import React, { useRef, useState } from 'react';
import type { CloudProvider, VaultConfig } from '../types/sanchaya';
import { DEFAULT_DRIVE_FOLDER_NAME } from '../lib/vaultSync';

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
  const [selected, setSelected] = useState<'google' | 'local'>(config.provider === 'local' ? 'local' : 'google');
  const [folderName, setFolderName] = useState(config.driveFolderName || DEFAULT_DRIVE_FOLDER_NAME);
  const [localMsg, setLocalMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const backupFileRef = useRef<HTMLInputElement | null>(null);

  const cleanFolder = folderName.replace(/[\\/]+/g, '').trim() || DEFAULT_DRIVE_FOLDER_NAME;

  const handlePrimaryAction = async () => {
    setLocalMsg(null);
    if (selected === 'google') {
      try {
        await onConnectAndSyncGoogle(cleanFolder);
        setLocalMsg({ ok: true, text: `Connected & synced with My Drive/${cleanFolder}/ cleanly.` });
      } catch (err) {
        setLocalMsg({ ok: false, text: err instanceof Error ? err.message : 'Google Drive sync failed.' });
      }
      return;
    }
    onSaveVaultConfig('local', cleanFolder);
    setLocalMsg({ ok: true, text: 'Switched to Local-Only offline mode.' });
  };

  return (
    <div className="modal-backdrop" onClick={() => { if (!syncing) onClose(); }}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Library Sync &amp; Storage</h2>
            <div className="row-meta">
              {itemCount} material{itemCount === 1 ? '' : 's'} · {bookmarkCount} bookmark{bookmarkCount === 1 ? '' : 's'}
              {cloudOnlyCount > 0 ? ` · ${cloudOnlyCount} in cloud (on-demand)` : ' · All downloaded offline'}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={syncing}>✕</button>
        </div>

        <div className="provider-grid">
          <button
            type="button"
            className={`provider-card ${selected === 'google' ? 'active' : ''}`}
            onClick={() => setSelected('google')}
          >
            <strong>Google Drive (Live Sync)</strong>
            <small>Private My Drive/Sanchaya/ folder (drive.file only)</small>
          </button>
          <button
            type="button"
            className={`provider-card ${selected === 'local' ? 'active' : ''}`}
            onClick={() => setSelected('local')}
          >
            <strong>Local Only (No Sign-In)</strong>
            <small>Stored offline on this device only</small>
          </button>
        </div>

        {selected === 'google' ? (
          <div className="kosh-box form-stack" style={{ marginTop: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span className="section-kicker">MY DRIVE / {cleanFolder.toUpperCase()}</span>
              <span className={`mono-chip ${googleConnected ? 'chip-ok' : ''}`}>
                {googleConnected ? `✓ ${googleEmail || 'CONNECTED'}` : 'SIGN-IN NEEDED'}
              </span>
            </div>

            <label>
              <span>App Folder Name (created automatically on first sign-in)</span>
              <div className="input-inline">
                <input
                  value={folderName}
                  onChange={(e) => setFolderName(e.target.value)}
                  placeholder="Sanchaya"
                  disabled={syncing}
                />
              </div>
            </label>

            <div className="inline-wrap">
              <button type="button" className="primary-btn" onClick={handlePrimaryAction} disabled={syncing}>
                {syncing
                  ? 'Syncing…'
                  : googleConnected && config.provider === 'google'
                  ? '↻ Sync Now'
                  : 'Sign in with Google & Sync'}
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
                  ↻ Pull Newer
                </button>
              )}

              {config.provider === 'google' && googleConnected && cloudOnlyCount > 0 && (
                <button
                  type="button"
                  className="pill"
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
                    setLocalMsg({ ok: true, text: 'Disconnected Google Drive (your local library remains intact).' });
                  }}
                >
                  Disconnect
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="kosh-box form-stack" style={{ marginTop: 12 }}>
            <div className="section-kicker">ON-DEVICE OFFLINE STORAGE</div>
            <p className="modal-desc" style={{ margin: 0 }}>
              Everything stays strictly inside this device’s IndexedDB storage. Switch to Google Drive above anytime to sync across Pixel Fold and iPad.
            </p>
            {config.provider !== 'local' && (
              <button type="button" className="primary-btn" onClick={handlePrimaryAction}>
                Use Local Only
              </button>
            )}
          </div>
        )}

        <div className="kosh-box" style={{ marginTop: 12 }}>
          <div className="section-kicker">PORTABLE BACKUP (.SANCHAYA-BACKUP.JSON)</div>
          <div className="inline-wrap" style={{ marginTop: 8 }}>
            <button type="button" className="pill" onClick={onExportBackup} disabled={syncing}>
              ↓ Export Backup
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

        <p className="row-meta" style={{ marginTop: 10, marginBottom: 0 }}>
          Microsoft OneDrive &amp; Apple iCloud sync are deferred for a future release.
        </p>

        {(syncStatusText || localMsg) && (
          <div
            className={`formatter-status-banner ${localMsg ? (localMsg.ok ? 'kind-ok' : 'kind-err') : 'kind-info'}`}
            style={{ marginTop: 10 }}
          >
            <span>{syncing ? `↻ ${syncStatusText}` : localMsg ? `${localMsg.ok ? '✓ ' : '✕ '}${localMsg.text}` : ''}</span>
          </div>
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
