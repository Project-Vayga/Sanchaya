import React, { useEffect, useRef, useState } from 'react';
import type {
  CloudProvider,
  KoshCatalog,
  KoshCatalogModel,
  KoshPrefs,
  KoshProcessId,
  KoshRuntimeSession,
  TeamVaultConnection,
  VaultConfig,
} from '../types/sanchaya';
import { DEFAULT_DRIVE_FOLDER_NAME } from '../lib/vaultSync';
import { canonicalProviderId, getModelsForProvider } from '../lib/koshCatalog';
import { openExternalBrowserUrl } from '../lib/nativeBridge';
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
  clearPersonalKeyOverrides,
  loadLocalEncryptedVault,
  loadPersonalKeyOverrides,
  savePersonalKeyOverrides,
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
  googleDriveActive: boolean;
  vaultConfig: VaultConfig;
  teamVaults: TeamVaultConnection[];
  onJoinTeamVault: (folderLinkOrId: string, label?: string) => Promise<void>;
  onCreateTeamVault: (name: string) => Promise<string>;
  onSyncTeamVaults: (teamVaultId?: string) => Promise<void>;
  onRemoveTeamVault: (teamVaultId: string) => void;
  itemCount: number;
  bookmarkCount: number;
  cloudOnlyCount: number;
  googleConnected: boolean;
  googleEmail: string;
  syncing: boolean;
  syncStatusText: string | null;
  onConnectAndSyncGoogle: (folderName: string) => Promise<void>;
  onSyncNow: () => Promise<void>;
  onDownloadAllCloudFiles: () => Promise<void>;
  onDisconnectGoogle: () => void;
  onSaveVaultConfig: (provider: CloudProvider, folderName?: string) => void;
  onExportBackup: () => Promise<void> | void;
  onImportBackup: (file: File) => Promise<void>;
  onClose: () => void;
  onRefreshCatalog: () => Promise<void>;
  onUpdatePrefs: (next: KoshPrefs, syncToDrive?: boolean) => void;
  initialInviteCode?: string | null;
  onConsumeInitialInvite?: () => void;
  onUpdateSession: (next: KoshRuntimeSession) => void;
  onLockVault: () => void;
}

const PROCESS_META: Array<{
  id: KoshProcessId;
  label: string;
  desc: string;
  cap?: 'chat' | 'image_gen' | 'translation' | 'tts' | 'transcription' | 'ocr' | 'embedding';
  allowedProviders?: string[];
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
    desc: 'Applies Format Presets & cleans web boilerplate while shielding code/media',
    cap: 'chat',
  },
  {
    id: 'ocr',
    label: 'OCR & ePaper Scan (Image / Scanned PDF → Text)',
    desc: 'Converts multi-column ePapers, newspaper clippings & scanned PDFs into clean readable text',
    cap: 'ocr',
    allowedProviders: ['google', 'mistral', 'sarvam', 'openrouter', 'openai', 'anthropic'],
  },
  {
    id: 'embeddings',
    label: 'Search & Semantic Embeddings (768-dim Local Index)',
    desc: 'Powers conceptual recall & Ask My Library across documents, highlights & voice notes',
    cap: 'embedding',
    allowedProviders: ['google', 'openrouter', 'openai'],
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
  {
    id: 'tts',
    label: 'Read-Aloud Narration (TTS)',
    desc: 'Natural AI voice readover in Reader (Google Gemini TTS, Sarvam Bulbul, or Device Voice)',
    cap: 'tts',
    allowedProviders: ['google', 'sarvam', 'local'],
  },
  {
    id: 'stt',
    label: 'Shruti Spoken Reflections (STT)',
    desc: 'Voice-to-text transcription for Shruti notes (Sarvam Codemix, Google Gemini, Groq, OpenAI, or Device Mic)',
    cap: 'transcription',
    allowedProviders: ['sarvam', 'google', 'groq', 'openai', 'local'],
  },
];

export const KoshModal: React.FC<KoshModalProps> = ({
  catalog,
  catalogSource,
  liveOpenRouterModels,
  liveOpenRouterImageModels,
  prefs,
  session,
  googleDriveActive,
  vaultConfig,
  teamVaults,
  onJoinTeamVault,
  onCreateTeamVault,
  onSyncTeamVaults,
  onRemoveTeamVault,
  itemCount,
  bookmarkCount,
  cloudOnlyCount,
  googleConnected,
  googleEmail,
  syncing,
  syncStatusText,
  onConnectAndSyncGoogle,
  onSyncNow,
  onDownloadAllCloudFiles,
  onDisconnectGoogle,
  onSaveVaultConfig,
  onExportBackup,
  onImportBackup,
  onClose,
  onRefreshCatalog,
  onUpdatePrefs,
  initialInviteCode,
  onConsumeInitialInvite,
  onUpdateSession,
  onLockVault,
}) => {
  const [tab, setTab] = useState<'vault' | 'keys' | 'process' | 'invite'>(
    initialInviteCode ? 'invite' : 'vault'
  );
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  const cachedAuth = getCachedGoogleAuth();
  const [driveToken, setDriveToken] = useState(() => cachedAuth?.accessToken || '');
  const [driveEmail, setDriveEmail] = useState(() => cachedAuth?.email || '');
  const [driveFiles, setDriveFiles] = useState<DriveVaultFileInfo[]>([]);
  const [selectedVaultChoice, setSelectedVaultChoice] = useState<{
    kind: 'drive' | 'local';
    id: string;
    name: string;
  } | null>(null);

  const [passphrase, setPassphrase] = useState(() => readSharedPassphrase('default'));
  const [rememberOnDevice, setRememberOnDevice] = useState(true);
  const [showPass, setShowPass] = useState(false);
  const [showCreateNew, setShowCreateNew] = useState(false);
  const [newVaultName, setNewVaultName] = useState('my-key-vault.yantra-vault');
  const localVaultFileRef = useRef<HTMLInputElement | null>(null);
  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const [folderName, setFolderName] = useState(vaultConfig.driveFolderName || DEFAULT_DRIVE_FOLDER_NAME);
  const [showBackupTools, setShowBackupTools] = useState(false);
  const [teamJoinInput, setTeamJoinInput] = useState('');
  const [teamCreateName, setTeamCreateName] = useState('');
  const [teamModeOpen, setTeamModeOpen] = useState<'none' | 'join' | 'create'>('none');
  const [createdTeamLink, setCreatedTeamLink] = useState<string | null>(null);
  const [vaultFoundPrompt, setVaultFoundPrompt] = useState<string | null>(null);
  const [vaultSkipped, setVaultSkipped] = useState(false);

  const [draftPrefs, setDraftPrefs] = useState<KoshPrefs>(prefs);
  const [processDirty, setProcessDirty] = useState(false);

  const [editProviderId, setEditProviderId] = useState('openrouter');
  const [editApiKey, setEditApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const keyInputRef = useRef<HTMLInputElement | null>(null);
  const [shareSubTab, setShareSubTab] = useState<'send' | 'redeem'>(
    initialInviteCode || session.accessMode !== 'owned' ? 'redeem' : 'send'
  );

  const [inviteLabel, setInviteLabel] = useState('Family / Friend Sanchaya Access');
  const [inviteRecipient, setInviteRecipient] = useState('');
  const [inviteProviders, setInviteProviders] = useState<string[]>(() => Object.keys(session.keys));
  const [inviteDays, setInviteDays] = useState(0);
  const [invitePass, setInvitePass] = useState('');
  const [generatedCode, setGeneratedCode] = useState('');
  const [redeemCode, setRedeemCode] = useState(() => initialInviteCode || '');
  const [redeemPass, setRedeemPass] = useState('');
  const inviteFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialInviteCode) {
      setTab('invite');
      setShareSubTab('redeem');
      setRedeemCode(initialInviteCode);
      setStatus({
        ok: true,
        msg: 'Invitation loaded from link! Enter the share passphrase sent separately and tap Unlock Shared Access.',
      });
    }
  }, [initialInviteCode]);

  const localSavedVault = loadLocalEncryptedVault();
  const keyProviders = catalog.providers.filter((p) => p.protocol !== 'local');
  const llmProviders = keyProviders.filter((p) => p.protocol !== 'unsplash');
  const unlockedProviderIds = Object.keys(session.keys).filter((k) => Boolean(session.keys[k]));

  useEffect(() => {
    setDraftPrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    if (!driveToken) return;
    let active = true;
    listDriveYantraVaults(driveToken)
      .then((files) => {
        if (!active) return;
        setDriveFiles(files);
        if (files.length > 0 && !selectedVaultChoice) {
          setSelectedVaultChoice({ kind: 'drive', id: files[0].id, name: files[0].name });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [driveToken]);

  const attemptUnlockVault = async (
    choice: { kind: 'drive' | 'local'; id: string; name: string },
    passToTry: string,
    tokenOverride?: string,
    quietFail = false
  ): Promise<boolean> => {
    const cleanPass = passToTry.trim();
    if (!cleanPass) {
      if (!quietFail) setStatus({ ok: false, msg: 'Enter your vault password to unlock.' });
      return false;
    }

    try {
      let rawEnvelopeObj: Record<string, unknown>;
      if (choice.kind === 'drive') {
        const tok = tokenOverride || driveToken;
        if (!tok) throw new Error('Sign in with Google Drive first.');
        rawEnvelopeObj = await downloadDriveVaultFile(tok, choice.id);
      } else {
        if (!localSavedVault) throw new Error('Local vault not found.');
        rawEnvelopeObj = localSavedVault.envelope as unknown as Record<string, unknown>;
      }

      const payload = await decryptYantraEnvelope(rawEnvelopeObj, cleanPass);
      const keys = extractKeysFromPayload(payload);

      if (choice.kind === 'drive') {
        const envObj = (rawEnvelopeObj.ciphertext ? rawEnvelopeObj : rawEnvelopeObj.envelope) as YantraVaultEnvelope | undefined;
        if (envObj?.ciphertext) {
          saveLocalEncryptedVault(choice.name, envObj, { source: 'drive', driveFileId: choice.id });
        }
      }
      writeSharedPassphrase(cleanPass, rememberOnDevice ? 'device' : 'session', choice.name);

      onUpdateSession({
        accessMode: 'owned',
        vaultName: choice.name,
        vaultSource: choice.kind,
        driveFileId: choice.kind === 'drive' ? choice.id : localSavedVault?.driveFileId,
        keys,
        rawPayload: payload,
        passphrase: cleanPass,
      });
      setInviteProviders(Object.keys(keys));
      setStatus({
        ok: true,
        msg: `Unlocked ${choice.name} (${Object.keys(keys).length} provider key${Object.keys(keys).length === 1 ? '' : 's'} active).`,
      });
      return true;
    } catch (err) {
      if (!quietFail) {
        setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Incorrect passphrase or invalid vault file.' });
      }
      return false;
    }
  };

  const cleanFolder = folderName.replace(/[\\/]+/g, '').trim() || DEFAULT_DRIVE_FOLDER_NAME;

  const scanAndPromptDriveVaults = async (token: string) => {
    const files = await listDriveYantraVaults(token);
    setDriveFiles(files);
    if (files[0]) {
      const first = { kind: 'drive' as const, id: files[0].id, name: files[0].name };
      setSelectedVaultChoice(first);
      setVaultSkipped(false);
      if (session.accessMode === 'owned' && session.vaultName === files[0].name) {
        setVaultFoundPrompt(null);
        return;
      }
      const storedPass = readSharedPassphrase(files[0].name);
      if (storedPass) {
        setPassphrase(storedPass);
        const unlocked = await attemptUnlockVault(first, storedPass, token, true);
        if (unlocked) {
          setVaultFoundPrompt(null);
          return;
        }
      }
      setVaultFoundPrompt(`Found your encrypted Key Vault (${files[0].name}) on Google Drive. Unlock and use it now?`);
      setStatus({
        ok: true,
        msg: `Signed in & found ${files.length} key vault${files.length === 1 ? '' : 's'} on Google Drive. Enter your vault passphrase below to unlock.`,
      });
    } else {
      setVaultFoundPrompt(null);
      setStatus({
        ok: true,
        msg: 'Signed in & synced Google Drive. No key vault found yet — create one below or continue without AI keys.',
      });
    }
  };

  const handleGoogleSignIn = async () => {
    setBusy(true);
    setStatus(null);
    setVaultFoundPrompt(null);
    try {
      await onConnectAndSyncGoogle(cleanFolder);
      const fresh = getCachedGoogleAuth();
      const token = fresh?.accessToken || (await requestGoogleDriveToken(prefs.googleClientId, ''));
      setDriveToken(token);
      setDriveEmail(fresh?.email || googleEmail || '');
      await scanAndPromptDriveVaults(token);
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Google sign-in failed.' });
    }
    setBusy(false);
  };

  const handleSelectVaultCard = async (choice: { kind: 'drive' | 'local'; id: string; name: string }) => {
    setSelectedVaultChoice(choice);
    const saved = readSharedPassphrase(choice.name);
    if (saved) {
      setPassphrase(saved);
      setBusy(true);
      await attemptUnlockVault(choice, saved, undefined, true);
      setBusy(false);
    }
  };

  const handleUnlockSelected = async () => {
    if (!selectedVaultChoice) return;
    setBusy(true);
    setStatus(null);
    await attemptUnlockVault(selectedVaultChoice, passphrase);
    setBusy(false);
  };

  const handleUploadVaultFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setStatus(null);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const env = (parsed.ciphertext ? parsed : parsed.envelope) as YantraVaultEnvelope | undefined;
      if (!env?.ciphertext) throw new Error('Invalid encrypted vault file format.');
      saveLocalEncryptedVault(file.name, env, { source: 'local' });
      const localChoice = { kind: 'local' as const, id: 'local', name: file.name };
      setSelectedVaultChoice(localChoice);

      const savedPass = passphrase.trim() || readSharedPassphrase(file.name);
      if (savedPass) {
        const ok = await attemptUnlockVault(localChoice, savedPass, undefined, true);
        if (ok) {
          setBusy(false);
          return;
        }
      }
      setStatus({ ok: true, msg: `Loaded ${file.name}. Enter its password below to unlock.` });
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Invalid encrypted vault file.' });
    }
    setBusy(false);
  };

  const handleCreateNewOwnedVault = async () => {
    if (!passphrase.trim() || passphrase.trim().length < 6) {
      setStatus({ ok: false, msg: 'Enter a password of at least 6 characters first.' });
      return;
    }
    setBusy(true);
    try {
      const cleanName = newVaultName.trim().endsWith('.yantra-vault')
        ? newVaultName.trim()
        : `${newVaultName.trim() || 'my-key-vault'}.yantra-vault`;
      const initialPayload = { keys: {}, createdBy: 'Sanchaya', updatedAt: new Date().toISOString() };
      const envelope = await encryptYantraEnvelope(initialPayload, passphrase.trim());

      let driveFileId: string | undefined;
      if (driveToken) {
        driveFileId = await saveVaultToDrive({ accessToken: driveToken, fileName: cleanName, envelope });
      }
      saveLocalEncryptedVault(cleanName, envelope, { source: driveFileId ? 'drive' : 'local', driveFileId });
      writeSharedPassphrase(passphrase.trim(), rememberOnDevice ? 'device' : 'session', cleanName);

      onUpdateSession({
        accessMode: 'owned',
        vaultName: cleanName,
        vaultSource: driveFileId ? 'drive' : 'local',
        driveFileId,
        keys: {},
        rawPayload: initialPayload,
        passphrase: passphrase.trim(),
      });
      setShowCreateNew(false);
      setStatus({
        ok: true,
        msg: driveFileId
          ? `Created & saved ${cleanName} to Google Drive. Add your AI keys in Tab 2.`
          : `Created on-device ${cleanName}. Add keys in Tab 2.`,
      });
      setTab('keys');
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Could not create vault.' });
    }
    setBusy(false);
  };

  const persistUpdatedKeys = async (nextKeys: Record<string, string>) => {
    const updatedPayload = mergeKeysIntoPayload(session.rawPayload, nextKeys);
    const activePass = session.passphrase || passphrase.trim();
    if (activePass) {
      const envelope = await encryptYantraEnvelope(updatedPayload, activePass);
      const vName = session.vaultName || 'sanchaya-vault.yantra-vault';
      saveLocalEncryptedVault(vName, envelope, {
        source: session.vaultSource === 'drive' ? 'drive' : 'local',
        driveFileId: session.driveFileId,
      });
      if (driveToken && session.vaultSource === 'drive') {
        await saveVaultToDrive({ accessToken: driveToken, fileId: session.driveFileId, fileName: vName, envelope });
      }
    }
    onUpdateSession({
      ...session,
      accessMode: 'owned',
      keys: nextKeys,
      rawPayload: updatedPayload,
      passphrase: activePass || session.passphrase,
    });
    setInviteProviders(Object.keys(nextKeys));
  };

  const handleSaveProviderKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editApiKey.trim()) return;
    setBusy(true);
    try {
      const cid = canonicalProviderId(editProviderId);
      if (session.accessMode === 'shared') {
        const nextOverrides = savePersonalKeyOverrides({
          ...loadPersonalKeyOverrides(),
          [cid]: editApiKey.trim(),
        });
        const baseShared = session.sharedKeys || {};
        onUpdateSession({
          ...session,
          keys: { ...baseShared, ...nextOverrides },
          personalOverrideIds: Object.keys(nextOverrides),
        });
        setEditApiKey('');
        setStatus({
          ok: true,
          msg: baseShared[cid]
            ? `Saved your own ${cid} key on this device (overrides shared key).`
            : `Added your own ${cid} key on this device.`,
        });
      } else {
        const nextKeys = { ...session.keys, [cid]: editApiKey.trim() };
        await persistUpdatedKeys(nextKeys);
        setEditApiKey('');
        setStatus({
          ok: true,
          msg: `Saved ${cid} key${session.vaultSource === 'drive' && driveToken ? ' & synced .yantra-vault to Drive' : ' to encrypted vault'}.`,
        });
      }
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Could not save key.' });
    }
    setBusy(false);
  };

  const handleRemovePersonalOverride = (pid: string) => {
    const canon = canonicalProviderId(pid);
    const current = loadPersonalKeyOverrides();
    delete current[canon];
    const nextOverrides = savePersonalKeyOverrides(current);
    const baseShared = session.sharedKeys || {};
    const nextKeys = { ...baseShared, ...nextOverrides };
    onUpdateSession({
      ...session,
      keys: nextKeys,
      personalOverrideIds: Object.keys(nextOverrides),
    });
    setStatus({
      ok: true,
      msg: baseShared[canon]
        ? `Removed your personal ${canon} override — reverted to hidden shared key.`
        : `Removed your personal ${canon} key.`,
    });
  };

  const handleSaveProcessMap = () => {
    onUpdatePrefs(draftPrefs, true);
    setProcessDirty(false);
    setStatus({
      ok: true,
      msg: googleDriveActive
        ? 'Process routing map saved & queued for Google Drive sync (your keys stay encrypted separately).'
        : 'Process routing map saved on this device.',
    });
  };

  const handleDownloadVaultFile = async () => {
    const activePass = session.passphrase || passphrase.trim();
    if (!activePass || session.accessMode !== 'owned') {
      setStatus({ ok: false, msg: 'Unlock or create an owned key vault first.' });
      return;
    }
    const payload = mergeKeysIntoPayload(session.rawPayload, session.keys);
    const env = await encryptYantraEnvelope(payload, activePass);
    const blob = new Blob([JSON.stringify(env, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = session.vaultName || 'sanchaya.yantra-vault';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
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
      setStatus({ ok: false, msg: 'Paste the invitation code (or load an invite file) and enter its passphrase.' });
      return;
    }
    setBusy(true);
    try {
      const sharedSession = await redeemSharedInvitation(
        redeemCode,
        redeemPass.trim(),
        rememberOnDevice ? 'device' : 'session'
      );
      onUpdateSession(sharedSession);
      onConsumeInitialInvite?.();
      setRedeemCode('');
      setRedeemPass('');
      setStatus({
        ok: true,
        msg: `Shared access active: ${sharedSession.vaultName} (${Object.keys(sharedSession.keys).length} provider(s) ready).`,
      });
      setTab('process');
    } catch (err) {
      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Could not decrypt invitation.' });
    }
    setBusy(false);
  };

  const detectedVaults: Array<{ kind: 'drive' | 'local'; id: string; name: string; sub: string }> = [
    ...driveFiles.map((f) => ({
      kind: 'drive' as const,
      id: f.id,
      name: f.name,
      sub: 'Google Drive',
    })),
    ...(localSavedVault && !driveFiles.some((f) => f.name === localSavedVault.fileName)
      ? [{ kind: 'local' as const, id: 'local', name: localSavedVault.fileName, sub: 'Saved on this device' }]
      : []),
  ];

  const selectedHasSavedPass = selectedVaultChoice ? Boolean(readSharedPassphrase(selectedVaultChoice.name)) : false;

  const SANCHAYA_APP_URL = 'https://project-vayga.github.io/Sanchaya/';

  const buildInviteLink = (code: string) =>
    `${SANCHAYA_APP_URL}#invite=${encodeURIComponent(code)}`;

  const buildShareMessage = (code: string, compact = false) => {
    const link = buildInviteLink(code);
    const expiryLine = inviteDays > 0 ? ` (valid ${inviteDays} days)` : '';
    if (compact) {
      return `Sanchaya Invite${expiryLine}\nTap to open & unlock:\n${link}\n\n(I'll send the passphrase separately.)`;
    }
    return [
      `You're invited to Sanchaya${inviteLabel.trim() ? ` (${inviteLabel.trim()})` : ''}${expiryLine}!`,
      '',
      `1. Open Sanchaya (1-tap invite link):`,
      link,
      '',
      `Tip for iPhone/iPad: open ${SANCHAYA_APP_URL} in Safari → Share → Add to Home Screen first, then tap Account & AI Keys → 4. Share Access and paste this link or code.`,
      '',
      `I will send the share passphrase separately.`,
    ].join('\n');
  };

  const parseRecipient = (raw: string): { email: string; phoneDigits: string } => {
    const trimmed = raw.trim();
    if (!trimmed) return { email: '', phoneDigits: '' };
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return { email: trimmed, phoneDigits: '' };
    }
    let digits = trimmed.replace(/[^\d]/g, '');
    // Convenience: if 10-digit Indian mobile entered without country code, prefix 91
    if (digits.length === 10 && /^[6-9]/.test(digits)) {
      digits = `91${digits}`;
    } else {
      digits = digits.replace(/^0+/, '');
    }
    return { email: '', phoneDigits: digits.length >= 8 ? digits : '' };
  };

  const handleShareViaWhatsApp = async () => {
    if (!generatedCode) return;
    const { phoneDigits } = parseRecipient(inviteRecipient);
    const fullMsg = buildShareMessage(generatedCode, false);
    const compactMsg = buildShareMessage(generatedCode, true);
    const base = phoneDigits ? `https://wa.me/${phoneDigits}` : 'https://wa.me/';
    const encodedCompact = encodeURIComponent(compactMsg);
    const waUrl = `${base}?text=${encodedCompact}`;

    // Always copy full invite message to clipboard too in case WhatsApp truncates very long multi-key URLs
    try { await navigator.clipboard?.writeText(fullMsg); } catch { /* ignore */ }

    if (waUrl.length > 2000) {
      const shortNotice = encodeURIComponent(
        `Sanchaya App: ${SANCHAYA_APP_URL}\n(Paste the copied invite message here — passphrase sent separately.)`
      );
      openExternalBrowserUrl(`${base}?text=${shortNotice}`);
      setStatus({
        ok: true,
        msg: 'Full invite link & message copied to clipboard (long multi-key invite) — paste directly into WhatsApp, then send passphrase separately.',
      });
      return;
    }

    openExternalBrowserUrl(waUrl);
    setStatus({
      ok: true,
      msg: phoneDigits
        ? `Opening WhatsApp for +${phoneDigits} with your Sanchaya invite link. Send the passphrase in a separate message.`
        : 'Opening WhatsApp contact picker with your Sanchaya invite link. Send the passphrase separately.',
    });
  };

  const handleShareViaEmail = async () => {
    if (!generatedCode) return;
    const { email } = parseRecipient(inviteRecipient);
    const subject = `Sanchaya Invite${inviteLabel.trim() ? ` — ${inviteLabel.trim()}` : ''}`;
    const body = buildShareMessage(generatedCode, false);
    try { await navigator.clipboard?.writeText(body); } catch { /* ignore */ }
    const mailtoUrl = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    openExternalBrowserUrl(mailtoUrl);
    setStatus({
      ok: true,
      msg: email
        ? `Opening Email draft to ${email} (also copied to clipboard). Send the passphrase separately.`
        : 'Opening Email draft with your Sanchaya invite link (also copied to clipboard). Send the passphrase separately.',
    });
  };

  const handleCopyFullMessage = async () => {
    if (!generatedCode) return;
    const body = buildShareMessage(generatedCode, false);
    try {
      await navigator.clipboard?.writeText(body);
      setStatus({ ok: true, msg: 'Copied Sanchaya link + 1-tap invite message! Send the passphrase separately.' });
    } catch {
      setStatus({ ok: false, msg: 'Clipboard blocked — select and copy from the link box above.' });
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>Account &amp; AI Keys</h2>
            <div className="row-meta">
              {googleConnected || vaultConfig.provider === 'google'
                ? `Google Drive${driveEmail || googleEmail ? ` (${driveEmail || googleEmail})` : ''}`
                : 'Local-Only Library'}
              {' · '}
              {session.accessMode === 'owned'
                ? `AI Keys Unlocked (${unlockedProviderIds.length})`
                : session.accessMode === 'shared'
                ? `Shared AI Access (${unlockedProviderIds.length})`
                : 'Key Vault Locked'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {session.accessMode !== 'locked' && (
              <button
                type="button"
                className="pill"
                onClick={() => {
                  clearAllRememberedPassphrases();
                  clearCachedInvite();
                  onLockVault();
                  setStatus({ ok: true, msg: 'Key vault locked and saved passkey cleared.' });
                }}
              >
                🔒 Lock
              </button>
            )}
            <button className="icon-btn" onClick={onClose} disabled={syncing}>✕</button>
          </div>
        </div>

        <div className="shelf-pills" style={{ paddingBottom: 10 }}>
          <button className={`pill ${tab === 'vault' ? 'active' : ''}`} onClick={() => setTab('vault')}>1. Account &amp; Vault</button>
          <button className={`pill ${tab === 'keys' ? 'active' : ''}`} onClick={() => setTab('keys')}>2. AI Keys ({unlockedProviderIds.length})</button>
          <button className={`pill ${tab === 'process' ? 'active' : ''}`} onClick={() => setTab('process')}>
            3. AI Routing{processDirty ? ' •' : ''}
          </button>
          <button className={`pill ${tab === 'invite' ? 'active' : ''}`} onClick={() => setTab('invite')}>4. Share Access</button>
        </div>

        {tab === 'vault' && (
          <div className="form-stack">
            {/* FIELD 1 + BUTTON 1: Google Account & Library Sync */}
            <div className="kosh-step-card">
              <div className="kosh-step-head">
                <span className="kosh-step-num">1</span>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong>Google Account &amp; Library Sync</strong>
                    <span className={`mono-chip ${googleConnected ? 'chip-ok' : ''}`}>
                      {googleConnected ? `✓ ${driveEmail || googleEmail || 'CONNECTED'}` : vaultConfig.provider === 'local' ? 'LOCAL ONLY' : 'SIGN-IN NEEDED'}
                    </span>
                  </div>
                  <div className="row-meta">
                    {itemCount} material{itemCount === 1 ? '' : 's'} · {bookmarkCount} bookmark{bookmarkCount === 1 ? '' : 's'}
                    {cloudOnlyCount > 0 ? ` · ${cloudOnlyCount} in cloud` : ' · All offline'}
                    {vaultConfig.lastSyncedAt ? ` · Synced ${new Date(vaultConfig.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                  </div>
                </div>
              </div>

              <div className="input-inline" style={{ marginTop: 10 }}>
                <input
                  value={folderName}
                  onChange={(e) => setFolderName(e.target.value)}
                  placeholder="Sanchaya"
                  disabled={busy || syncing}
                  aria-label="Google Drive library folder name"
                />
                <button
                  type="button"
                  className="primary-btn"
                  onClick={googleConnected && vaultConfig.provider === 'google' ? async () => {
                    setBusy(true);
                    try {
                      await onSyncNow();
                      const tok = getCachedGoogleAuth()?.accessToken || driveToken;
                      if (tok) await scanAndPromptDriveVaults(tok);
                    } catch (err) {
                      setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Sync failed.' });
                    }
                    setBusy(false);
                  } : handleGoogleSignIn}
                  disabled={busy || syncing}
                >
                  {syncing || busy
                    ? (syncStatusText ? 'Syncing…' : 'Working…')
                    : googleConnected && vaultConfig.provider === 'google'
                    ? '↻ Sync Now'
                    : 'Sign in with Google'}
                </button>
              </div>

              <div className="inline-wrap" style={{ marginTop: 8 }}>
                {googleConnected && vaultConfig.provider === 'google' && cloudOnlyCount > 0 && (
                  <button
                    type="button"
                    className="pill"
                    disabled={syncing || busy}
                    onClick={async () => {
                      setStatus(null);
                      try {
                        await onDownloadAllCloudFiles();
                        setStatus({ ok: true, msg: 'All cloud files downloaded for offline reading.' });
                      } catch (err) {
                        setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Download failed.' });
                      }
                    }}
                  >
                    ↓ Download All Offline ({cloudOnlyCount})
                  </button>
                )}
                {vaultConfig.provider !== 'local' && (
                  <button
                    type="button"
                    className="text-btn"
                    disabled={syncing || busy}
                    onClick={() => {
                      onDisconnectGoogle();
                      onSaveVaultConfig('local', cleanFolder);
                      setDriveToken('');
                      setDriveFiles([]);
                      setVaultFoundPrompt(null);
                      setStatus({ ok: true, msg: 'Switched to Local-Only mode (local library remains intact).' });
                    }}
                  >
                    Use Local Only / Disconnect
                  </button>
                )}
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => setShowBackupTools((v) => !v)}
                >
                  {showBackupTools ? 'Hide Backup Tools' : 'Backup / Restore…'}
                </button>
              </div>

              {showBackupTools && (
                <div className="inline-wrap" style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                  <button
                    type="button"
                    className="pill"
                    onClick={async () => {
                      try {
                        await onExportBackup();
                        setStatus({ ok: true, msg: 'Backup file exported.' });
                      } catch (err) {
                        setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Backup export failed.' });
                      }
                    }}
                    disabled={syncing}
                  >
                    ↓ Export Backup (.json)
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
                        setStatus({ ok: true, msg: `Merged backup from ${f.name} cleanly.` });
                      } catch (err) {
                        setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Invalid backup file.' });
                      }
                    }}
                  />
                  <button type="button" className="pill" onClick={() => backupFileRef.current?.click()} disabled={syncing}>
                    ↑ Import / Merge Backup
                  </button>
                </div>
              )}
            </div>

            {/* FIELD 2 + BUTTON 2: Encrypted AI Key Vault (auto-discovered right after Google Sign-In!) */}
            <div className={`kosh-step-card ${vaultFoundPrompt ? 'vault-prompt-highlight' : ''}`}>
              <div className="kosh-step-head">
                <span className="kosh-step-num">2</span>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong>Encrypted AI Key Vault</strong>
                    <span className={`mono-chip ${session.accessMode !== 'locked' ? 'chip-ok' : ''}`}>
                      {session.accessMode === 'owned'
                        ? `✓ UNLOCKED (${unlockedProviderIds.length})`
                        : session.accessMode === 'shared'
                        ? `✓ SHARED (${unlockedProviderIds.length})`
                        : detectedVaults.length > 0
                        ? 'VAULT FOUND'
                        : 'OPTIONAL'}
                    </span>
                  </div>
                  <div className="row-meta">
                    {vaultFoundPrompt
                      ? vaultFoundPrompt
                      : session.accessMode !== 'locked'
                      ? `Active: ${session.vaultName}`
                      : detectedVaults.length > 0
                      ? `Ready to unlock: ${selectedVaultChoice?.name || detectedVaults[0].name}`
                      : 'Sign in above to auto-detect your Drive key vault, or pick/create one below.'}
                  </div>
                </div>
              </div>

              {detectedVaults.length > 1 && (
                <div style={{ marginTop: 8 }}>
                  <select
                    value={selectedVaultChoice ? `${selectedVaultChoice.kind}:${selectedVaultChoice.id}` : ''}
                    onChange={(e) => {
                      const found = detectedVaults.find((v) => `${v.kind}:${v.id}` === e.target.value);
                      if (found) handleSelectVaultCard(found);
                    }}
                    aria-label="Choose detected key vault"
                  >
                    {detectedVaults.map((v) => (
                      <option key={`${v.kind}:${v.id}`} value={`${v.kind}:${v.id}`}>
                        {v.name} ({v.sub})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {!vaultSkipped && (
                <>
                  <div className="input-inline" style={{ marginTop: 10 }}>
                    <input
                      type={showPass ? 'text' : 'password'}
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder={
                        showCreateNew
                          ? 'Set new vault passphrase (min 6 chars)…'
                          : selectedHasSavedPass
                          ? 'Saved passkey ready…'
                          : 'Enter vault passphrase…'
                      }
                      disabled={busy}
                      aria-label="Key vault passphrase"
                    />
                    <button type="button" className="pill" onClick={() => setShowPass((v) => !v)}>
                      {showPass ? 'Hide' : 'Show'}
                    </button>
                    <button
                      type="button"
                      className="primary-btn"
                      disabled={busy || !passphrase.trim() || (!selectedVaultChoice && !showCreateNew)}
                      onClick={showCreateNew ? handleCreateNewOwnedVault : handleUnlockSelected}
                    >
                      {busy
                        ? 'Unlocking…'
                        : showCreateNew
                        ? 'Create Vault'
                        : 'Unlock Vault'}
                    </button>
                  </div>

                  <label className="check-row" style={{ marginTop: 8 }}>
                    <input
                      type="checkbox"
                      checked={rememberOnDevice}
                      onChange={(e) => setRememberOnDevice(e.target.checked)}
                    />
                    <span>Remember passkey on this device (auto-unlocks on launch)</span>
                  </label>
                </>
              )}

              {showCreateNew && (
                <div className="input-inline" style={{ marginTop: 8 }}>
                  <input
                    value={newVaultName}
                    onChange={(e) => setNewVaultName(e.target.value)}
                    placeholder="my-key-vault.yantra-vault"
                  />
                </div>
              )}

              <div className="inline-wrap" style={{ marginTop: 8 }}>
                <input
                  ref={localVaultFileRef}
                  type="file"
                  accept=".yantra-vault,.json"
                  style={{ display: 'none' }}
                  onChange={handleUploadVaultFile}
                />
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => localVaultFileRef.current?.click()}
                  disabled={busy}
                >
                  Pick Local Vault File
                </button>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    setVaultSkipped(false);
                    setShowCreateNew((v) => !v);
                  }}
                >
                  {showCreateNew ? 'Cancel New Vault' : '+ Create New Vault'}
                </button>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    setTab('invite');
                    setShareSubTab('redeem');
                  }}
                >
                  Redeem Invite
                </button>
                {session.accessMode === 'owned' && (
                  <button type="button" className="text-btn" onClick={handleDownloadVaultFile}>
                    ↓ Export Vault File
                  </button>
                )}
                {vaultFoundPrompt && !vaultSkipped && session.accessMode === 'locked' && (
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      setVaultSkipped(true);
                      setVaultFoundPrompt(null);
                    }}
                  >
                    Skip for now
                  </button>
                )}
              </div>
            </div>

            <div className="kosh-step-card">
              <div className="kosh-step-head">
                <span className="kosh-step-num">3</span>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong>Team Vaults (2-Way Shared Folders)</strong>
                    <span className={`mono-chip ${teamVaults.length > 0 ? 'chip-ok' : ''}`}>
                      {teamVaults.length > 0 ? `${teamVaults.length} CONNECTED` : 'OPTIONAL'}
                    </span>
                  </div>
                  <div className="row-meta">
                    Connect shared Google Drive folders alongside your Private vault. Teammates see attributed highlights &amp; comments; reading progress stays private.
                  </div>
                </div>
              </div>

              {teamVaults.length > 0 && (
                <div className="feed-sub-list" style={{ marginTop: 10 }}>
                  {teamVaults.map((tv) => (
                    <div key={tv.id} className="feed-sub-row">
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong>👥 {tv.name}</strong>
                          <span className="mono-chip">
                            {tv.lastSyncedAt
                              ? `Synced ${new Date(tv.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                              : 'Not synced yet'}
                          </span>
                        </div>
                        <div className="row-meta" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          Folder ID: {tv.driveFolderId}
                        </div>
                      </div>
                      <div className="inline-wrap" style={{ flexShrink: 0 }}>
                        <button
                          type="button"
                          className="text-btn"
                          disabled={busy || syncing}
                          onClick={async () => {
                            setBusy(true);
                            setStatus(null);
                            try {
                              await onSyncTeamVaults(tv.id);
                              setStatus({ ok: true, msg: `Synced Team Vault "${tv.name}".` });
                            } catch (err) {
                              setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Team sync failed.' });
                            }
                            setBusy(false);
                          }}
                        >
                          ↻ Sync
                        </button>
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => {
                            const link = `https://drive.google.com/drive/folders/${tv.driveFolderId}`;
                            navigator.clipboard?.writeText(link).then(
                              () => setStatus({ ok: true, msg: `Copied Drive link for "${tv.name}". Share folder with your 3–4 teammates in Google Drive.` }),
                              () => setStatus({ ok: false, msg: 'Clipboard blocked.' })
                            );
                          }}
                        >
                          Copy Link
                        </button>
                        <button
                          type="button"
                          className="text-btn"
                          style={{ color: '#c53030' }}
                          onClick={() => onRemoveTeamVault(tv.id)}
                        >
                          Disconnect
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="inline-wrap" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className={`pill ${teamModeOpen === 'join' ? 'active' : ''}`}
                  disabled={busy || syncing}
                  onClick={() => setTeamModeOpen(teamModeOpen === 'join' ? 'none' : 'join')}
                >
                  + Join Shared Folder
                </button>
                <button
                  type="button"
                  className={`pill ${teamModeOpen === 'create' ? 'active' : ''}`}
                  disabled={busy || syncing}
                  onClick={() => setTeamModeOpen(teamModeOpen === 'create' ? 'none' : 'create')}
                >
                  + Create Team Vault
                </button>
                {teamVaults.length > 0 && (
                  <button
                    type="button"
                    className="text-btn"
                    disabled={busy || syncing}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onSyncTeamVaults();
                        setStatus({ ok: true, msg: 'Synced all Team Vaults.' });
                      } catch (err) {
                        setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Team sync failed.' });
                      }
                      setBusy(false);
                    }}
                  >
                    ↻ Sync All Teams
                  </button>
                )}
              </div>

              {teamModeOpen === 'join' && (
                <div className="input-inline" style={{ marginTop: 8 }}>
                  <input
                    value={teamJoinInput}
                    onChange={(e) => setTeamJoinInput(e.target.value)}
                    placeholder="Paste shared Google Drive folder URL or Folder ID…"
                    disabled={busy || syncing}
                  />
                  <button
                    type="button"
                    className="primary-btn"
                    disabled={busy || syncing || !teamJoinInput.trim()}
                    onClick={async () => {
                      setBusy(true);
                      setStatus(null);
                      try {
                        await onJoinTeamVault(teamJoinInput.trim());
                        setTeamJoinInput('');
                        setTeamModeOpen('none');
                        setStatus({ ok: true, msg: 'Connected & synced shared Team Vault!' });
                      } catch (err) {
                        setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Could not join shared folder.' });
                      }
                      setBusy(false);
                    }}
                  >
                    {busy ? 'Joining…' : 'Connect'}
                  </button>
                </div>
              )}

              {teamModeOpen === 'create' && (
                <div className="input-inline" style={{ marginTop: 8 }}>
                  <input
                    value={teamCreateName}
                    onChange={(e) => setTeamCreateName(e.target.value)}
                    placeholder="Team Vault Name (e.g. Research Team)…"
                    disabled={busy || syncing}
                  />
                  <button
                    type="button"
                    className="primary-btn"
                    disabled={busy || syncing || !teamCreateName.trim()}
                    onClick={async () => {
                      setBusy(true);
                      setStatus(null);
                      try {
                        const link = await onCreateTeamVault(teamCreateName.trim());
                        setCreatedTeamLink(link);
                        setTeamCreateName('');
                        setTeamModeOpen('none');
                        setStatus({ ok: true, msg: 'Created Team Vault folder in Google Drive! Share the folder with your 3–4 teammates (Editor access).' });
                      } catch (err) {
                        setStatus({ ok: false, msg: err instanceof Error ? err.message : 'Could not create Team Vault.' });
                      }
                      setBusy(false);
                    }}
                  >
                    {busy ? 'Creating…' : 'Create'}
                  </button>
                </div>
              )}

              {createdTeamLink && (
                <div className="row-meta" style={{ marginTop: 8 }}>
                  Share in Google Drive: <a href={createdTeamLink} target="_blank" rel="noreferrer">{createdTeamLink}</a>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'keys' && (
          <div className="form-stack">
            {session.accessMode === 'shared' && (
              <div className="kosh-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div className="section-kicker" style={{ margin: 0 }}>
                    SHARED ACCESS ACTIVE · {session.vaultName.toUpperCase()}
                  </div>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      clearCachedInvite();
                      onLockVault();
                      setTab('vault');
                      setStatus({ ok: true, msg: 'Detached shared invite. You can now connect or create your own vault.' });
                    }}
                  >
                    Switch to My Own Vault
                  </button>
                </div>
                <p className="modal-desc" style={{ margin: '6px 0 0' }}>
                  Shared keys stay hidden &amp; non-exportable. You can override any provider below with your own API key (stored only on this device) or add new providers.
                </p>
              </div>
            )}

            <form onSubmit={handleSaveProviderKey} className="kosh-box form-stack">
              <div className="section-kicker">
                {session.accessMode === 'shared' ? 'ADD OR REPLACE WITH MY OWN KEY (LOCAL DEVICE)' : 'ADD OR UPDATE PROVIDER KEY'}
              </div>
              <div className="two-inputs">
                <select value={editProviderId} onChange={(e) => setEditProviderId(e.target.value)}>
                  {keyProviders.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.id})</option>
                  ))}
                </select>
                <div className="input-inline">
                  <input
                    ref={keyInputRef}
                    type={showApiKey ? 'text' : 'password'}
                    value={editApiKey}
                    onChange={(e) => setEditApiKey(e.target.value)}
                    placeholder={
                      editProviderId === 'unsplash'
                        ? 'Paste Unsplash Access Key (not Secret Key)…'
                        : 'Paste your API key…'
                    }
                  />
                  <button type="button" className="pill" onClick={() => setShowApiKey((v) => !v)}>
                    {showApiKey ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>
              <button type="submit" className="primary-btn" disabled={busy || !editApiKey.trim()}>
                {session.accessMode === 'shared' ? 'Save My Personal Key' : 'Save Provider Key'}
              </button>
            </form>

            <div className="kosh-box">
              <div className="section-kicker">
                {session.accessMode === 'shared'
                  ? `ACTIVE KEYS (${unlockedProviderIds.length} · SHARED + YOUR OVERRIDES)`
                  : `UNLOCKED KEYS (${unlockedProviderIds.length})`}
              </div>
              {unlockedProviderIds.length === 0 ? (
                <p className="modal-desc">No keys loaded yet. Unlock your key vault in Tab 1 or add an API key above.</p>
              ) : (
                <div className="list-stack" style={{ marginTop: 8 }}>
                  {unlockedProviderIds.map((pid) => {
                    const isSharedMode = session.accessMode === 'shared';
                    const isPersonalOverride = isSharedMode && (session.personalOverrideIds || []).includes(pid);
                    const hasUnderlyingShared = isSharedMode && Boolean(session.sharedKeys?.[pid]);
                    return (
                      <div key={pid} className="export-row">
                        <span>
                          <strong>{pid}</strong>{' '}
                          {isSharedMode ? (
                            isPersonalOverride ? (
                              <>· <span style={{ color: '#2e6f56', fontWeight: 600 }}>My Key</span> · ••••••••{session.keys[pid].slice(-4)}</>
                            ) : (
                              <>· <span className="row-meta" style={{ display: 'inline' }}>Shared (hidden)</span></>
                            )
                          ) : (
                            <>· ••••••••{session.keys[pid].slice(-4)}</>
                          )}
                        </span>
                        {isSharedMode ? (
                          isPersonalOverride ? (
                            <button
                              type="button"
                              className="text-btn"
                              onClick={() => handleRemovePersonalOverride(pid)}
                            >
                              {hasUnderlyingShared ? 'Revert to Shared' : 'Remove'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="text-btn"
                              onClick={() => {
                                setEditProviderId(pid);
                                setEditApiKey('');
                                window.setTimeout(() => keyInputRef.current?.focus(), 60);
                              }}
                            >
                              Use My Key
                            </button>
                          )
                        ) : (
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
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {session.accessMode === 'shared' && (session.personalOverrideIds || []).length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      clearPersonalKeyOverrides();
                      const baseShared = session.sharedKeys || {};
                      onUpdateSession({ ...session, keys: { ...baseShared }, personalOverrideIds: [] });
                      setStatus({ ok: true, msg: 'Cleared all personal key overrides — back to shared keys.' });
                    }}
                  >
                    Clear all my personal overrides
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'process' && (
          <div className="form-stack">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="section-kicker">PROCESS ROUTING MAP ({catalogSource.toUpperCase()})</span>
              <div className="inline-wrap">
                <button
                  type="button"
                  className="pill"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    await onRefreshCatalog();
                    setBusy(false);
                    setStatus({ ok: true, msg: 'Synced live AI model catalog & OpenRouter models.' });
                  }}
                >
                  ↻ Sync Models
                </button>
                <button
                  type="button"
                  className={processDirty ? 'save-morph-btn' : 'primary-btn'}
                  disabled={busy}
                  onClick={handleSaveProcessMap}
                >
                  {processDirty ? '✓ Save AI Routing' : '✓ Save & Sync Routing'}
                </button>
              </div>
            </div>

            {PROCESS_META.map((proc) => {
              const binding = draftPrefs.bindings[proc.id];
              const defaultPid = proc.id === 'tts' || proc.id === 'ocr' || proc.id === 'embeddings' ? 'google' : proc.id === 'stt' ? 'sarvam' : 'openrouter';
              const providerId = canonicalProviderId(binding?.providerId || defaultPid);
              const models = getModelsForProvider(catalog, providerId, liveOpenRouterModels, proc.cap, liveOpenRouterImageModels);
              const fallbackModels = models.length > 0 ? models : getModelsForProvider(catalog, providerId, liveOpenRouterModels);
              const isLocalChoice = providerId === 'local';
              const hasKey = isLocalChoice || Boolean(session.keys[providerId]);
              const procProviders = proc.allowedProviders
                ? catalog.providers.filter((p) => proc.allowedProviders!.includes(canonicalProviderId(p.id)))
                : llmProviders;

              return (
                <div key={proc.id} className="kosh-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <div style={{ minWidth: 0 }}>
                      <strong>{proc.label}</strong>
                      <div className="row-meta">{proc.desc}</div>
                    </div>
                    <span className={`mono-chip ${hasKey ? 'chip-ok' : ''}`} style={{ flexShrink: 0 }}>
                      {isLocalChoice ? '✓ LOCAL $0' : hasKey ? '✓ READY' : 'LOCKED'}
                    </span>
                  </div>
                  <div className="kosh-routing-grid">
                    <select
                      value={providerId}
                      onChange={(e) => {
                        const nextPid = e.target.value;
                        const nextModels = getModelsForProvider(catalog, nextPid, liveOpenRouterModels, proc.cap, liveOpenRouterImageModels);
                        const firstM = nextModels[0]?.id || getModelsForProvider(catalog, nextPid, liveOpenRouterModels)[0]?.id || '';
                        setProcessDirty(true);
                        setDraftPrefs((prev) => ({
                          ...prev,
                          bindings: { ...prev.bindings, [proc.id]: { providerId: nextPid, modelId: firstM } },
                        }));
                      }}
                    >
                      {procProviders.map((p) => (
                        <option key={p.id} value={p.id}>{(canonicalProviderId(p.id) === 'local' || session.keys[canonicalProviderId(p.id)]) ? '✓ ' : ''}{p.name}</option>
                      ))}
                    </select>

                    <select
                      value={binding?.modelId || ''}
                      onChange={(e) => {
                        setProcessDirty(true);
                        setDraftPrefs((prev) => ({
                          ...prev,
                          bindings: { ...prev.bindings, [proc.id]: { providerId, modelId: e.target.value } },
                        }));
                      }}
                    >
                      {fallbackModels.map((m) => (
                        <option key={m.id} value={m.id}>{m.name || m.id}</option>
                      ))}
                      {binding?.modelId && !fallbackModels.some((m) => m.id === binding.modelId) && (
                        <option value={binding.modelId}>{binding.modelId}</option>
                      )}
                    </select>
                  </div>
                </div>
              );
            })}

            <div className="kosh-box form-stack">
              <div className="section-kicker">AUTOMATIC IMPORT BEHAVIOR</div>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={draftPrefs.autoTagOnImport}
                  onChange={(e) => {
                    setProcessDirty(true);
                    setDraftPrefs((prev) => ({ ...prev, autoTagOnImport: e.target.checked }));
                  }}
                />
                <span>Auto-assign topic Shelves &amp; 1-line blurb on import</span>
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={draftPrefs.autoSvgCoverWhenMissing}
                  onChange={(e) => {
                    setProcessDirty(true);
                    setDraftPrefs((prev) => ({ ...prev, autoSvgCoverWhenMissing: e.target.checked }));
                  }}
                />
                <span>Auto-generate $0 AI SVG editorial cover when a material has no native cover</span>
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                <button
                  type="button"
                  className={processDirty ? 'save-morph-btn' : 'primary-btn'}
                  disabled={busy}
                  onClick={handleSaveProcessMap}
                >
                  ✓ Save AI Routing{googleDriveActive ? ' & Sync to Drive' : ''}
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === 'invite' && (
          <div className="form-stack">
            <div className="inline-wrap" style={{ gap: 8 }}>
              {session.accessMode === 'owned' && (
                <button
                  type="button"
                  className={`pill ${shareSubTab === 'send' ? 'active' : ''}`}
                  onClick={() => setShareSubTab('send')}
                >
                  Send Invite (Owner)
                </button>
              )}
              <button
                type="button"
                className={`pill ${shareSubTab === 'redeem' ? 'active' : ''}`}
                onClick={() => setShareSubTab('redeem')}
              >
                Redeem Shared Invite
              </button>
            </div>

            {shareSubTab === 'send' && session.accessMode === 'owned' && (
              unlockedProviderIds.length > 0 ? (
                <div className="kosh-box form-stack">
                  <div className="section-kicker">SHARE KEYS VIA ENCRYPTED INVITE (OWNED)</div>
                  <p className="modal-desc" style={{ margin: 0 }}>
                    Generate a 1-tap encrypted Sanchaya link and send it via WhatsApp or Email. Recipients never see your raw keys and can replace any key with their own.
                  </p>
                  <input
                    value={inviteLabel}
                    onChange={(e) => setInviteLabel(e.target.value)}
                    placeholder="Recipient label (e.g. Family iPad)"
                  />
                  <input
                    value={inviteRecipient}
                    onChange={(e) => setInviteRecipient(e.target.value)}
                    placeholder="Optional: Recipient Email or WhatsApp number (e.g. +91 98… or name@email.com)"
                  />
                  <div className="tag-cloud">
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
                    <input
                      type="password"
                      value={invitePass}
                      onChange={(e) => setInvitePass(e.target.value)}
                      placeholder="Share passphrase (min 4 chars)"
                    />
                    <input
                      type="number"
                      min={0}
                      max={365}
                      value={inviteDays}
                      onChange={(e) => setInviteDays(Number(e.target.value))}
                      placeholder="Expiry days (0 = never)"
                    />
                  </div>
                  <button type="button" className="primary-btn" onClick={handleCreateInvite} disabled={busy}>
                    Generate Invite Code &amp; Link
                  </button>
                  {generatedCode && (
                    <div className="form-stack invite-ready-box">
                      <div className="section-kicker">READY TO SEND (PASSPHRASE NOT INCLUDED)</div>
                      <textarea rows={3} readOnly value={buildInviteLink(generatedCode)} />
                      <div className="inline-wrap">
                        <button type="button" className="primary-btn" onClick={handleShareViaWhatsApp}>
                          💬 Send via WhatsApp
                        </button>
                        <button type="button" className="pill active" onClick={handleShareViaEmail}>
                          ✉ Send via Email
                        </button>
                        <button type="button" className="pill" onClick={handleCopyFullMessage}>
                          📋 Copy Message
                        </button>
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => {
                            navigator.clipboard?.writeText(generatedCode);
                            setStatus({ ok: true, msg: 'Raw YKINV1 code copied — send passphrase separately.' });
                          }}
                        >
                          Copy Code Only
                        </button>
                      </div>
                      <div className="row-meta">
                        Tapping the link opens Sanchaya directly to Unlock Shared Access with the invite pre-filled. Share the passphrase in a separate message.
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="kosh-box">
                  <p className="modal-desc" style={{ margin: 0 }}>
                    Add at least one API key in Tab 2 first to generate a shared invite.
                  </p>
                </div>
              )
            )}

            {(shareSubTab === 'redeem' || session.accessMode !== 'owned') && (
              <div className="kosh-box form-stack">
                <div className="section-kicker">REDEEM SHARED INVITATION</div>
                <p className="modal-desc" style={{ margin: 0 }}>
                  Paste the invite link, WhatsApp message, or <code>YKINV1:…</code> code from the sender, then enter the share passphrase.
                </p>
                <textarea
                  rows={3}
                  value={redeemCode}
                  onChange={(e) => setRedeemCode(e.target.value)}
                  placeholder="Paste Sanchaya invite link, WhatsApp message, or YKINV1:... code"
                />
                <input
                  type="password"
                  value={redeemPass}
                  onChange={(e) => setRedeemPass(e.target.value)}
                  placeholder="Invitation share passphrase"
                />
                <div className="inline-wrap">
                  <button type="button" className="primary-btn" onClick={handleRedeemInvite} disabled={busy}>
                    Unlock Shared Access
                  </button>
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
                  <button type="button" className="pill" onClick={() => inviteFileRef.current?.click()}>
                    Load File
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {status && (
          <div className={`formatter-status-banner ${status.ok ? 'kind-ok' : 'kind-err'}`} style={{ marginTop: 12 }}>
            <span>{status.ok ? '✓ ' : '✕ '}{status.msg}</span>
          </div>
        )}

        <div className="modal-foot">
          <button type="button" className="pill" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
};
