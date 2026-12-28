import React, { useState } from 'react';
import type { CloudProvider, VaultConfig } from '../types/sanchaya';
import { PROVIDER_DEFAULTS } from '../lib/vaultSync';

interface VaultModalProps {
  config: VaultConfig;
  itemCount: number;
  bookmarkCount: number;
  onClose: () => void;
  onSaveVaultConfig: (provider: CloudProvider, customPath?: string) => void;
}

export const VaultModal: React.FC<VaultModalProps> = ({
  config,
  itemCount,
  bookmarkCount,
  onClose,
  onSaveVaultConfig,
}) => {
  const [selected, setSelected] = useState<CloudProvider>(config.provider);
  const [customPath, setCustomPath] = useState(config.vaultPath);

  const handleSelectProvider = (p: CloudProvider) => {
    setSelected(p);
    setCustomPath(PROVIDER_DEFAULTS[p].defaultPath);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Vault Storage &amp; G / M / A Sync</h2>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>
        <p className="modal-desc">
          Local-first by default ({itemCount} material{itemCount === 1 ? '' : 's'} &amp; {bookmarkCount} bookmark{bookmarkCount === 1 ? '' : 's'} stored on device). Connect Google, Microsoft, or Apple when you want cross-device sync.
        </p>

        <div className="provider-grid">
          {(['local', 'google', 'microsoft', 'apple'] as CloudProvider[]).map((p) => (
            <button key={p} className={`provider-card ${selected === p ? 'active' : ''}`} onClick={() => handleSelectProvider(p)}>
              <strong>{PROVIDER_DEFAULTS[p].label}</strong>
              <small>{PROVIDER_DEFAULTS[p].note}</small>
            </button>
          ))}
        </div>

        <label className="form-stack" style={{ marginTop: 14 }}>
          <span>Vault Location / Relocate Path</span>
          <input value={customPath} onChange={(e) => setCustomPath(e.target.value)} />
        </label>

        <div className="modal-foot">
          <span className="row-meta">
            {config.lastSyncedAt ? `Last synced: ${new Date(config.lastSyncedAt).toLocaleTimeString()}` : 'Offline local mode'}
          </span>
          <button
            className="primary-btn"
            onClick={() => {
              onSaveVaultConfig(selected, customPath);
              onClose();
            }}
          >
            {selected === config.provider ? 'Update Vault Path' : 'Connect & Relocate Vault'}
          </button>
        </div>
      </div>
    </div>
  );
};
