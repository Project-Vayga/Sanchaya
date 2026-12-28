import React, { useRef, useState } from 'react';
import type {
  KoshCatalog,
  KoshCatalogModel,
  KoshPrefs,
  KoshProcessId,
  KoshRuntimeSession,
} from '../types/sanchaya';
import { canonicalProviderId, getModelsForProvider } from '../lib/koshCatalog';
import {
  clearAllRememberedPassphrases,
  clearCachedInvite,
  createSharedInvitation,
  decryptYantraEnvelope,
  downloadDriveVaultFile,
  encryptYantraEnvelope,
  extractKeysFromPayload,
  getCachedGoogleAuth,
  listDriveYantraVaults,
  loadLocalEncryptedVault,
  mergeKeysIntoPayload,
  readSharedPassphrase,
  redeemSharedInvitation,
  requestGoogleDriveToken,
  saveLocalEncryptedVault,
  saveVaultToDrive,
  writeSharedPassphrase,
  type DriveVaultFileInfo,
  type YantraVaultEnvelope,
} from '../lib/koshVault';

interface KoshModalProps {
  catalog: KoshCatalog;
  catalogSource: 'live' | 'cache' | 'bundled';
  liveOpenRouterModels: KoshCatalogModel[];
  liveOpenRouterImageModels: KoshCatalogModel[];
  prefs: KoshPrefs;
  session: KoshRuntimeSession;
  onClose: () => void;
  onRefreshCatalog: () => Promise<void>;
  onUpdatePrefs: (next: KoshPrefs) => void;
  onUpdateSession: (next: KoshRuntimeSession) => void;
  onLockVault: () => void;
}

const PROCESS_META: Array<{
  id: KoshProcessId;
  label: string;
  desc: string;
  cap?: 'chat' | 'image_gen' | 'translation';
}> = [
  {
    id: 'tagging',
    label: 'Tagging, Summaries & Free AI SVG Covers',
    desc: 'Runs topic tagging, 1-line blurbs & $0 bespoke SVG editorial covers',
    cap: 'chat',
  },
  {
    id: 'formatting',
    label: 'Clipped Article Formatter',
    desc: 'Cleans web boilerplate & repairs headings/paragraphs',
    cap: 'chat',
  },
  {
    id: 'cover_gen',
    label: 'Paid Raster Cover Art (Manual Only)',
    desc: 'Optional pixel artwork via synchronous /api/v1/images (requires credits)',
    cap: 'image_gen',
  },
  {
    id: 'lookup_translate',
    label: 'Lookup & Translation (EN / HI)',
    desc: 'Contextual term explanation & inline translation',
    cap: 'translation',
  },
  {
    id: 'synthesis',
    label: 'Manthan Synthesis',
    desc: 'Cross-material synthesis & creation cards',
    cap: 'chat',
  },
];

export const KoshModal: React.FC<KoshModalProps> = ({
  catalog,
  catalogSource,
  liveOpenRouterModels,
  liveOpenRouterImageModels,
  prefs,
  session,
  onClose,
  onRefreshCatalog,
  onUpdatePrefs,
  onUpdateSession,
  onLockVault,
}) => {
  const [tab, setTab] = useState<'vault' | 'keys' | 'process' | 'invite'>(
    session.accessMode === 'locked' ? 'vault' : 'process'
  );
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  const [driveToken, setDriveToken] = useState(() => getCachedGoogleAuth()?.accessToken || '');
  const [driveFiles, setDriveFiles] = useState<DriveVaultFileInfo[]>([]);
  const [selectedDriveId, setSelectedDriveId] = useState('');
  const [passphrase, setPassphrase] = useState(() => readSharedPassphrase('default'));
  // Default to 'device' so page refresh stays unlocked seamlessly!
  const [rememberMode, setRememberMode] = useState<'none' | 'session' | 'device'>('device');
  const [showPass, setShowPass] = useState(false);
  const [newVaultName, setNewVaultName] = useState('my-key-vault.yantra-vault');
  const localVaultFileRef = useRef<HTMLInputElement | null>(null);

  const [editProviderId, setEditProviderId] = useState('openrouter');
  const [editApiKey, setEditApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);

  const [inviteLabel, setInviteLabel] = useState('Family / Friend Sanchaya Access');
  const [inviteProviders, setInviteProviders] = useState<string[]>(() => Object.keys(session.keys));
  const [inviteDays, setInviteDays] = useState(30);
  const [invitePass, setInvitePass] = useState('');
  const [generatedCode, setGeneratedCode] = useState('');
  const [redeemCode, setRedeemCode] = useState('');
  const [redeemPass, setRedeemPass] = useState('');
  const inviteFileRef = useRef<HTMLInputElement | null>(null);

  const localSavedVault = loadLocalEncryptedVault();
  const nonLocalProviders = catalog.providers.filter((p) => p.protocol !== 'local');
  const unlockedProviderIds = Object.keys(session.keys).filter((k) => Boolean(session.keys[k]));

  const handleGoogleSignIn = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const cached = getCachedGoogleAuth();
      const token = cached?.accessToken || (await requestGoogleDriveToken(prefs.googleClientId, 'select_account'));
      setDriveToken(token);
      const files = await listDriveYantraVaults(token);
      setDriveFiles(files);
      if (files[0]?.id) setSelectedDriveId(files[0].id);
      setStatus({
        ok: true,
        msg:
          files.length > 0
            ? `Found ${files.length} .yantra-vault file(s) in Google Drive (YantraVault).`
            : 'Signed in to Google Drive. No .yantra-vault found yet — create one below or in Saar.',
      });
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Google sign-in failed.' });
    }
    setBusy(false);
  };

  const handleUnlockDriveVault = async () => {
    if (!driveToken || !selectedDriveId) {
      setStatus({ ok: false, msg: 'Sign in with Google and choose a .yantra-vault file first.' });
      return;
    }
    if (!passphrase.trim()) {
      setStatus({ ok: false, msg: 'Enter your Key Vault passphrase.' });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const chosen = driveFiles.find((f) => f.id === selectedDriveId);
      const vName = chosen?.name || 'my-key-vault.yantra-vault';
      const rawJson = await downloadDriveVaultFile(driveToken, selectedDriveId);
      const payload = await decryptYantraEnvelope(rawJson, passphrase.trim());
      const keys = extractKeysFromPayload(payload);

      // Cache encrypted Drive envelope locally so page refresh stays automatically unlocked!
      const env = (rawJson.ciphertext ? rawJson : rawJson.envelope) as YantraVaultEnvelope | undefined;
      if (env?.ciphertext) {
        saveLocalEncryptedVault(vName, env, { source: 'drive', driveFileId: selectedDriveId });
      }
      writeSharedPassphrase(passphrase.trim(), rememberMode, vName);

      onUpdateSession({
        accessMode: 'owned',
        vaultName: vName,
        vaultSource: 'drive',
        driveFileId: selectedDriveId,
        keys,
        rawPayload: payload,
        passphrase: passphrase.trim(),
      });
      setInviteProviders(Object.keys(keys));
      setStatus({
        ok: true,
        msg: `Unlocked ${vName} (${Object.keys(keys).length} keys) — cached encrypted for instant auto-unlock on refresh.`,
      });
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Incorrect passphrase or invalid .yantra-vault.' });
    }
    setBusy(false);
  };

  const handleUnlockLocalStored = async () => {
    if (!localSavedVault) return;
    if (!passphrase.trim()) {
      setStatus({ ok: false, msg: 'Enter your passphrase to unlock the on-device .yantra-vault.' });
      return;
    }
    setBusy(true);
    try {
      const payload = await decryptYantraEnvelope(
        localSavedVault.envelope as unknown as Record<string, unknown>,
        passphrase.trim()
      );
      const keys = extractKeysFromPayload(payload);
      writeSharedPassphrase(passphrase.trim(), rememberMode, localSavedVault.fileName);
      onUpdateSession({
        accessMode: 'owned',
        vaultName: localSavedVault.fileName,
        vaultSource: localSavedVault.source || 'local',
        driveFileId: localSavedVault.driveFileId,
        keys,
        rawPayload: payload,
        passphrase: passphrase.trim(),
      });
      setInviteProviders(Object.keys(keys));
      setStatus({ ok: true, msg: `Unlocked ${localSavedVault.fileName}: ${Object.keys(keys).length} key(s) active.` });
    } catch {
      setStatus({ ok: false, msg: 'Could not decrypt local vault — check your passphrase.' });
    }
    setBusy(false);
  };

  const handleUploadVaultFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!passphrase.trim()) {
      setStatus({ ok: false, msg: 'Enter the vault passphrase above before loading a .yantra-vault file.' });
      return;
    }
    setBusy(true);
    try {
      const rawJson = JSON.parse(await file.text()) as Record<string, unknown>;
      const payload = await decryptYantraEnvelope(rawJson, passphrase.trim());
      const keys = extractKeysFromPayload(payload);
      const env = (rawJson.ciphertext ? rawJson : rawJson.envelope) as YantraVaultEnvelope | undefined;
      if (env?.ciphertext) {
        saveLocalEncryptedVault(file.name, env, { source: 'local' });
      }
      writeSharedPassphrase(passphrase.trim(), rememberMode, file.name);
      onUpdateSession({
        accessMode: 'owned',
        vaultName: file.name,
        vaultSource: 'local',
        keys,
        rawPayload: payload,
        passphrase: passphrase.trim(),
      });
      setInviteProviders(Object.keys(keys));
      setStatus({ ok: true, msg: `Loaded & unlocked ${file.name} (${Object.keys(keys).length} key(s)).` });
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Invalid .yantra-vault or wrong passphrase.' });
    }
    setBusy(false);
  };

  const handleCreateNewOwnedVault = async () => {
    if (!passphrase.trim() || passphrase.trim().length < 6) {
      setStatus({ ok: false, msg: 'Set a passphrase of at least 6 characters first.' });
      return;
    }
    setBusy(true);
    try {
      const cleanName = newVaultName.trim().endsWith('.yantra-vault')
        ? newVaultName.trim()
        : `${newVaultName.trim() || 'my-key-vault'}.yantra-vault`;
      const payload = mergeKeysIntoPayload(null, session.keys);
      const envelope = await encryptYantraEnvelope(payload, passphrase.trim());
      let driveFileId: string | undefined;
      if (driveToken) {
        driveFileId = await saveVaultToDrive({ accessToken: driveToken, fileName: cleanName, envelope });
      }
      saveLocalEncryptedVault(cleanName, envelope, { source: driveFileId ? 'drive' : 'local', driveFileId });
      writeSharedPassphrase(passphrase.trim(), rememberMode, cleanName);

      onUpdateSession({
        accessMode: 'owned',
        vaultName: cleanName,
        vaultSource: driveFileId ? 'drive' : 'local',
        driveFileId,
        keys: { ...session.keys },
        rawPayload: payload,
        passphrase: passphrase.trim(),
      });
      setStatus({
        ok: true,
        msg: driveFileId
          ? `Created & saved ${cleanName} to Google Drive (YantraVault). Add keys in Tab 2.`
          : `Created encrypted ${cleanName} on this device. Add keys in Tab 2.`,
      });
      setTab('keys');
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Could not create vault.' });
    }
    setBusy(false);
  };

  const persistUpdatedKeys = async (nextKeys: Record<string, string>) => {
    const nextSession: KoshRuntimeSession = {
      ...session,
      accessMode: session.accessMode === 'locked' ? 'owned' : session.accessMode,
      keys: nextKeys,
    };

    if (session.passphrase && session.accessMode === 'owned') {
      const nextPayload = mergeKeysIntoPayload(session.rawPayload, nextKeys);
      const envelope = await encryptYantraEnvelope(nextPayload, session.passphrase);
      const vName = session.vaultName || 'my-key-vault.yantra-vault';
      saveLocalEncryptedVault(vName, envelope, { source: session.vaultSource === 'drive' ? 'drive' : 'local', driveFileId: session.driveFileId });
      if (driveToken && session.vaultSource === 'drive') {
        await saveVaultToDrive({ accessToken: driveToken, fileId: session.driveFileId, fileName: vName, envelope });
      }
      nextSession.rawPayload = nextPayload;
    }

    onUpdateSession(nextSession);
    setInviteProviders(Object.keys(nextKeys));
  };

  const handleSaveProviderKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (session.accessMode === 'shared' || !editApiKey.trim()) return;
    setBusy(true);
    try {
      const canon = canonicalProviderId(editProviderId);
      const nextKeys = { ...session.keys, [canon]: editApiKey.trim() };
      await persistUpdatedKeys(nextKeys);
      setEditApiKey('');
      setStatus({
        ok: true,
        msg: `Saved ${canon} key${session.passphrase ? ' (encrypted into .yantra-vault)' : ' (session only — create/unlock vault in Tab 1 to persist across reloads)'}.`,
      });
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Could not save key.' });
    }
    setBusy(false);
  };

  const handleDownloadVaultFile = async () => {
    if (!session.passphrase || session.accessMode !== 'owned') {
      setStatus({ ok: false, msg: 'Unlock or create an Owned .yantra-vault with a passphrase first.' });
      return;
    }
    const payload = mergeKeysIntoPayload(session.rawPayload, session.keys);
    const envelope = await encryptYantraEnvelope(payload, session.passphrase);
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = session.vaultName || 'my-key-vault.yantra-vault';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  };

  const handleCreateInvite = async () => {
    if (!invitePass.trim() || invitePass.trim().length < 4) {
      setStatus({ ok: false, msg: 'Enter a share passphrase (min 4 chars) to encrypt the invitation.' });
      return;
    }
    setBusy(true);
    try {
      const { compactCode } = await createSharedInvitation({
        label: inviteLabel,
        selectedProviders: inviteProviders,
        keys: session.keys,
        sharePassphrase: invitePass.trim(),
        expiresInDays: inviteDays > 0 ? inviteDays : undefined,
      });
      setGeneratedCode(compactCode);
      setStatus({ ok: true, msg: `Encrypted invitation created for ${inviteProviders.length} provider(s). Share code and passphrase separately.` });
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Could not create invitation.' });
    }
    setBusy(false);
  };

  const handleRedeemInvite = async () => {
    if (!redeemCode.trim() || !redeemPass.trim()) {
      setStatus({ ok: false, msg: 'Paste the invitation code (or load a .yantra-invite file) and enter its passphrase.' });
      return;
    }
    setBusy(true);
    try {
      const sharedSession = await redeemSharedInvitation(redeemCode, redeemPass.trim(), rememberMode);
      onUpdateSession(sharedSession);
      setRedeemCode('');
      setRedeemPass('');
      setStatus({
        ok: true,
        msg: `Shared access active: ${sharedSession.vaultName} (${Object.keys(sharedSession.keys).length} provider(s) ready, stays active on reload).`,
      });
      setTab('process');
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Could not decrypt invitation.' });
    }
    setBusy(false);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ minWidth: 0 }}>
            <h2>Yantra Kosh · Registry &amp; Key Vault</h2>
            <div className="row-meta">
              Catalog v{catalog.schemaVersion} ({catalogSource}) · {catalog.providers.length} providers ·{' '}
              {session.accessMode === 'owned'
                ? `Owned Vault (${session.vaultName || 'Session'})`
                : session.accessMode === 'shared'
                ? `Shared Invite (${session.vaultName})`
                : 'Vault Locked'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            {session.accessMode !== 'locked' && (
              <button
                className="pill"
                onClick={() => {
                  clearAllRememberedPassphrases();
                  clearCachedInvite();
                  onLockVault();
                  setStatus({ ok: true, msg: 'Vault locked and remembered passphrases cleared.' });
                }}
              >
                🔒 Lock
              </button>
            )}
            <button className="icon-btn" onClick={onClose}>✕</button>
          </div>
        </div>

        <div className="shelf-pills" style={{ paddingBottom: 10 }}>
          <button className={`pill ${tab === 'vault' ? 'active' : ''}`} onClick={() => setTab('vault')}>1. Access &amp; Vault</button>
          <button className={`pill ${tab === 'keys' ? 'active' : ''}`} onClick={() => setTab('keys')}>2. Provider Keys ({unlockedProviderIds.length})</button>
          <button className={`pill ${tab === 'process' ? 'active' : ''}`} onClick={() => setTab('process')}>3. Process Routing</button>
          <button className={`pill ${tab === 'invite' ? 'active' : ''}`} onClick={() => setTab('invite')}>4. Share / Redeem</button>
        </div>

        {tab === 'vault' && (
          <div className="form-stack">
            <div className="kosh-box">
              <div className="section-kicker">SHARED PASSPHRASE (AUTO-UNLOCKS ON REFRESH WHEN REMEMBERED)</div>
              <div className="input-inline" style={{ marginTop: 6 }}>
                <input
                  type={showPass ? 'text' : 'password'}
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Enter .yantra-vault passphrase…"
                />
                <button type="button" className="pill" onClick={() => setShowPass((v) => !v)}>{showPass ? 'Hide' : 'Show'}</button>
              </div>
              <div className="stepper-row dark-on-light" style={{ marginTop: 8 }}>
                {(['device', 'session', 'none'] as const).map((m) => (
                  <button key={m} type="button" className={rememberMode === m ? 'active' : ''} onClick={() => setRememberMode(m)}>
                    {m === 'device' ? 'Remember Device' : m === 'session' ? 'Remember Tab' : 'Ask Each Time'}
                  </button>
                ))}
              </div>
            </div>

            <div className="kosh-box">
              <div className="section-kicker">CLOUD .YANTRA-VAULT (GOOGLE DRIVE › YANTRAVAULT)</div>
              <div className="inline-wrap" style={{ marginTop: 8 }}>
                <button type="button" className="primary-btn" onClick={handleGoogleSignIn} disabled={busy}>
                  {driveToken ? '↻ Refresh Drive Vaults' : 'Sign in with Google Drive'}
                </button>
                {driveFiles.length > 0 && (
                  <>
                    <select value={selectedDriveId} onChange={(e) => setSelectedDriveId(e.target.value)} style={{ flex: 1, minWidth: 160 }}>
                      {driveFiles.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                    <button type="button" className="pill active" onClick={handleUnlockDriveVault} disabled={busy}>Unlock Cloud Vault</button>
                  </>
                )}
              </div>
            </div>

            <div className="kosh-box">
              <div className="section-kicker">ON-DEVICE .YANTRA-VAULT</div>
              <div className="inline-wrap" style={{ marginTop: 8 }}>
                {localSavedVault && (
                  <button type="button" className="primary-btn" onClick={handleUnlockLocalStored} disabled={busy}>
                    Unlock {localSavedVault.fileName}
                  </button>
                )}
                <input ref={localVaultFileRef} type="file" accept=".yantra-vault,.json" style={{ display: 'none' }} onChange={handleUploadVaultFile} />
                <button type="button" className="pill" onClick={() => localVaultFileRef.current?.click()} disabled={busy}>Load .yantra-vault File</button>
                {session.accessMode === 'owned' && (
                  <button type="button" className="pill" onClick={handleDownloadVaultFile}>↓ Export .yantra-vault</button>
                )}
              </div>
              <div className="input-inline" style={{ marginTop: 10 }}>
                <input value={newVaultName} onChange={(e) => setNewVaultName(e.target.value)} placeholder="my-key-vault.yantra-vault" />
                <button type="button" className="pill" onClick={handleCreateNewOwnedVault} disabled={busy}>+ Create New Vault</button>
              </div>
            </div>
          </div>
        )}

        {tab === 'keys' && (
          <div className="form-stack">
            {session.accessMode === 'shared' ? (
              <div className="kosh-box">
                <div className="section-kicker">SHARED ACCESS ACTIVE · {session.vaultName.toUpperCase()}</div>
                <p className="modal-desc">
                  Using keys shared via an encrypted Yantra Kosh invitation. Raw keys remain hidden and non-exportable:
                </p>
                <div className="tag-cloud">
                  {unlockedProviderIds.map((pid) => <span key={pid} className="pill active">✓ {pid}</span>)}
                </div>
              </div>
            ) : (
              <>
                <form onSubmit={handleSaveProviderKey} className="kosh-box form-stack">
                  <div className="section-kicker">ADD OR UPDATE PROVIDER KEY (SAVES TO .YANTRA-VAULT)</div>
                  <div className="two-inputs">
                    <select value={editProviderId} onChange={(e) => setEditProviderId(e.target.value)}>
                      {nonLocalProviders.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.id})</option>)}
                    </select>
                    <div className="input-inline">
                      <input type={showApiKey ? 'text' : 'password'} value={editApiKey} onChange={(e) => setEditApiKey(e.target.value)} placeholder="Paste provider API key…" />
                      <button type="button" className="pill" onClick={() => setShowApiKey((v) => !v)}>{showApiKey ? 'Hide' : 'Show'}</button>
                    </div>
                  </div>
                  <button type="submit" className="primary-btn" disabled={busy || !editApiKey.trim()}>Save Provider Key</button>
                </form>

                <div className="kosh-box">
                  <div className="section-kicker">UNLOCKED KEYS IN SESSION ({unlockedProviderIds.length})</div>
                  {unlockedProviderIds.length === 0 ? (
                    <p className="modal-desc">No keys loaded yet. Unlock your Saar/Yantra .yantra-vault in Tab 1 or add a provider key above.</p>
                  ) : (
                    <div className="list-stack" style={{ marginTop: 8 }}>
                      {unlockedProviderIds.map((pid) => (
                        <div key={pid} className="export-row">
                          <span><strong>{pid}</strong> · ••••••••{session.keys[pid].slice(-4)}</span>
                          <button
                            type="button"
                            className="text-btn"
                            onClick={async () => {
                              const next = { ...session.keys };
                              delete next[pid];
                              await persistUpdatedKeys(next);
                              setStatus({ ok: true, msg: `Removed ${pid} key.` });
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'process' && (
          <div className="form-stack">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="section-kicker">MAP EACH SANCHAYA PROCESS TO A KOSH PROVIDER &amp; MODEL</span>
              <button
                type="button"
                className="pill"
                onClick={async () => {
                  setBusy(true);
                  await onRefreshCatalog();
                  setBusy(false);
                  setStatus({ ok: true, msg: 'Synced live Yantra Kosh catalog & OpenRouter models.' });
                }}
              >
                ↻ Sync Live Catalog
              </button>
            </div>

            {PROCESS_META.map((proc) => {
              const binding = prefs.bindings[proc.id];
              const providerId = canonicalProviderId(binding?.providerId || 'openrouter');
              const models = getModelsForProvider(catalog, providerId, liveOpenRouterModels, proc.cap, liveOpenRouterImageModels);
              const fallbackModels = models.length > 0 ? models : getModelsForProvider(catalog, providerId, liveOpenRouterModels);
              const hasKey = Boolean(session.keys[providerId]);

              return (
                <div key={proc.id} className="kosh-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <div style={{ minWidth: 0 }}>
                      <strong>{proc.label}</strong>
                      <div className="row-meta">{proc.desc}</div>
                    </div>
                    <span className={`mono-chip ${hasKey ? 'chip-ok' : ''}`} style={{ flexShrink: 0 }}>
                      {hasKey ? '✓ READY' : 'LOCKED'}
                    </span>
                  </div>
                  <div className="kosh-routing-grid">
                    <select
                      value={providerId}
                      onChange={(e) => {
                        const nextPid = e.target.value;
                        const nextModels = getModelsForProvider(catalog, nextPid, liveOpenRouterModels, proc.cap, liveOpenRouterImageModels);
                        const firstM = nextModels[0]?.id || getModelsForProvider(catalog, nextPid, liveOpenRouterModels)[0]?.id || '';
                        onUpdatePrefs({
                          ...prefs,
                          bindings: { ...prefs.bindings, [proc.id]: { providerId: nextPid, modelId: firstM } },
                        });
                      }}
                    >
                      {nonLocalProviders.map((p) => (
                        <option key={p.id} value={p.id}>{session.keys[canonicalProviderId(p.id)] ? '✓ ' : ''}{p.name}</option>
                      ))}
                    </select>

                    <select
                      value={binding?.modelId || ''}
                      onChange={(e) =>
                        onUpdatePrefs({
                          ...prefs,
                          bindings: { ...prefs.bindings, [proc.id]: { providerId, modelId: e.target.value } },
                        })
                      }
                    >
                      {binding?.modelId && !fallbackModels.some((m) => m.id === binding.modelId) && (
                        <option value={binding.modelId}>{binding.modelId}</option>
                      )}
                      {fallbackModels.slice(0, 120).map((m) => (
                        <option key={m.id} value={m.id}>{m.name ? `${m.name} (${m.id})` : m.id}</option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })}

            <div className="kosh-box form-stack">
              <div className="section-kicker">AUTOMATIC IMPORT BEHAVIOR (BUNDLED IN 1 FREE CALL)</div>
              <label className="checkbox-row">
                <input type="checkbox" checked={prefs.autoTagOnImport} onChange={(e) => onUpdatePrefs({ ...prefs, autoTagOnImport: e.target.checked })} />
                <span>Auto-tag &amp; summarize on import when Tag box is left blank</span>
              </label>
              <label className="checkbox-row">
                <input type="checkbox" checked={prefs.autoSvgCoverWhenMissing} onChange={(e) => onUpdatePrefs({ ...prefs, autoSvgCoverWhenMissing: e.target.checked })} />
                <span>Auto-generate $0 AI SVG editorial cover when a material has no native cover (never overwrites PDF / EPUB / YT covers)</span>
              </label>
            </div>
          </div>
        )}

        {tab === 'invite' && (
          <div className="export-grid">
            <div className="kosh-box form-stack">
              <div className="section-kicker">REDEEM SHARED INVITATION</div>
              <p className="modal-desc" style={{ margin: 0 }}>
                Paste an invite code (<code>YKINV1:…</code>) or load a <code>.yantra-invite</code> file from the vault owner.
              </p>
              <textarea rows={3} value={redeemCode} onChange={(e) => setRedeemCode(e.target.value)} placeholder="Paste YKINV1:... invite code" />
              <input type="password" value={redeemPass} onChange={(e) => setRedeemPass(e.target.value)} placeholder="Invitation share passphrase" />
              <div className="inline-wrap">
                <button type="button" className="primary-btn" onClick={handleRedeemInvite} disabled={busy}>Unlock Shared Access</button>
                <input
                  ref={inviteFileRef}
                  type="file"
                  accept=".yantra-invite,.json,.txt"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) setRedeemCode(await f.text());
                  }}
                />
                <button type="button" className="pill" onClick={() => inviteFileRef.current?.click()}>Load File</button>
              </div>
            </div>

            <div className="kosh-box form-stack">
              <div className="section-kicker">SHARE KEYS VIA ENCRYPTED INVITE (OWNED)</div>
              {session.accessMode !== 'owned' || unlockedProviderIds.length === 0 ? (
                <p className="modal-desc">Unlock your Owned .yantra-vault with at least one key to generate scoped invitations for friends or family.</p>
              ) : (
                <>
                  <input value={inviteLabel} onChange={(e) => setInviteLabel(e.target.value)} placeholder="Recipient label (e.g. Priti iPad)" />
                  <div className="tag-cloud" style={{ margin: '4px 0' }}>
                    {unlockedProviderIds.map((pid) => {
                      const on = inviteProviders.includes(pid);
                      return (
                        <button
                          key={pid}
                          type="button"
                          className={`pill ${on ? 'active' : ''}`}
                          onClick={() =>
                            setInviteProviders((prev) => (prev.includes(pid) ? prev.filter((x) => x !== pid) : [...prev, pid]))
                          }
                        >
                          {on ? '✓ ' : '+ '}{pid}
                        </button>
                      );
                    })}
                  </div>
                  <div className="two-inputs">
                    <input type="password" value={invitePass} onChange={(e) => setInvitePass(e.target.value)} placeholder="Share passphrase" />
                    <input type="number" min={0} max={365} value={inviteDays} onChange={(e) => setInviteDays(Number(e.target.value))} placeholder="Expires (days)" />
                  </div>
                  <button type="button" className="primary-btn" onClick={handleCreateInvite} disabled={busy}>Generate Invite Code</button>
                  {generatedCode && (
                    <div className="form-stack">
                      <textarea rows={2} readOnly value={generatedCode} />
                      <div className="inline-wrap">
                        <button
                          type="button"
                          className="pill active"
                          onClick={() => {
                            navigator.clipboard?.writeText(generatedCode);
                            setStatus({ ok: true, msg: 'Invite code copied — send passphrase separately.' });
                          }}
                        >
                          Copy Code
                        </button>
                        <button
                          type="button"
                          className="pill"
                          onClick={() => {
                            const blob = new Blob([generatedCode], { type: 'text/plain' });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `${inviteLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'sanchaya'}.yantra-invite`;
                            a.click();
                            window.setTimeout(() => URL.revokeObjectURL(url), 3000);
                          }}
                        >
                          ↓ Save .yantra-invite
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {status && (
          <p className="modal-desc" style={{ color: status.ok ? '#2f855a' : '#b91c1c', marginTop: 12, marginBottom: 0 }}>
            {status.ok ? '✓ ' : '✕ '}
            {status.msg}
          </p>
        )}
      </div>
    </div>
  );
};
