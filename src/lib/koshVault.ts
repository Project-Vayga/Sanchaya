import type { KoshPrefs, KoshProcessId, KoshRuntimeSession } from '../types/sanchaya';
import { DEFAULT_GOOGLE_CLIENT_ID, DEFAULT_KOSH_PREFS } from '../data/seedVault';
import { canonicalProviderId } from './koshCatalog';
import { isNativeAndroid, requestAndroidBrowserGoogleToken } from './nativeBridge';

export const DESIGNATED_VAULT_FOLDER = 'YantraVault';
const KOSH_PREFS_KEY = 'sanchaya_kosh_prefs_v2';
const LEGACY_KOSH_PREFS_KEY = 'sanchaya_kosh_prefs_v1';
const LOCAL_VAULT_ENVELOPE_KEY = 'sanchaya_local_yantra_vault_v2';
const LOCAL_INVITE_CACHE_KEY = 'sanchaya_local_yantra_invite_v1';
const PERSONAL_KEY_OVERRIDES_KEY = 'sanchaya_personal_key_overrides_v1';
const SAVED_VAULT_PASSPHRASES_KEY = 'sutra_saved_vault_passphrases_v2';
const LEGACY_V3_KEY_VAULT = 'sanchaya_keys_v1';
const GOOGLE_DRIVE_SCOPES =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email';
const GOOGLE_TEAM_DRIVE_SCOPES =
  'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email';

export interface YantraVaultEnvelope {
  format: 'yantra-vault';
  version: '2.0';
  salt: string;
  iv: string;
  ciphertext: string;
  createdAt: string;
}

export interface YantraInviteEnvelope {
  format: 'yantra-invite';
  version: '1.0';
  label: string;
  providers: string[];
  allowedProcesses?: KoshProcessId[];
  expiresAt?: string;
  salt: string;
  iv: string;
  ciphertext: string;
  createdAt: string;
}

export interface DriveVaultFileInfo {
  id: string;
  name: string;
  modifiedTime?: string;
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.slice().buffer;
}

export async function encryptYantraEnvelope(
  payloadObj: Record<string, unknown>,
  passphrase: string
): Promise<YantraVaultEnvelope> {
  const encoder = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations: 250000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
  const plaintext = encoder.encode(JSON.stringify(payloadObj));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, key, plaintext);
  return {
    format: 'yantra-vault',
    version: '2.0',
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    ciphertext: bytesToB64(new Uint8Array(ciphertext)),
    createdAt: new Date().toISOString(),
  };
}

export async function decryptYantraEnvelope(
  rawJson: Record<string, unknown>,
  passphrase: string
): Promise<Record<string, unknown>> {
  const env = (rawJson?.salt && rawJson?.iv && rawJson?.ciphertext
    ? rawJson
    : rawJson?.envelope && typeof rawJson.envelope === 'object'
    ? rawJson.envelope
    : null) as { salt?: string; iv?: string; ciphertext?: string } | null;

  if (!env?.salt || !env?.iv || !env?.ciphertext) {
    throw new Error('File is not a valid encrypted .yantra-vault envelope.');
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const salt = b64ToBytes(env.salt);
  const iv = b64ToBytes(env.iv);
  const ciphertext = b64ToBytes(env.ciphertext);
  const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations: 250000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, key, toArrayBuffer(ciphertext));
  return JSON.parse(decoder.decode(decrypted)) as Record<string, unknown>;
}

export function extractKeysFromPayload(payload: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const labKeys = (payload.labKeys || payload.keys || {}) as Record<string, unknown>;
  for (const [rawId, entry] of Object.entries(labKeys)) {
    const rawKey = typeof entry === 'string' ? entry : (entry as { apiKey?: string })?.apiKey;
    if (!rawKey || !String(rawKey).trim()) continue;
    const canon = canonicalProviderId(rawId);
    if (canon === 'github' || canon === 'github-pat' || canon === 'yantra-kosh-pat') continue;
    out[canon] = String(rawKey).trim();
  }
  return out;
}

export function mergeKeysIntoPayload(
  existingPayload: Record<string, unknown> | null | undefined,
  keys: Record<string, string>
): Record<string, unknown> {
  const base = existingPayload ? JSON.parse(JSON.stringify(existingPayload)) : {};
  const labKeys = (base.labKeys || {}) as Record<string, unknown>;
  const nextLabKeys: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(labKeys)) {
    const c = canonicalProviderId(k);
    if (c === 'github' || c === 'github-pat' || c === 'yantra-kosh-pat') nextLabKeys[k] = v;
  }
  for (const [pid, apiKey] of Object.entries(keys)) {
    if (apiKey.trim()) {
      nextLabKeys[canonicalProviderId(pid)] = { apiKey: apiKey.trim(), updatedAt: new Date().toISOString() };
    }
  }
  return { ...base, labKeys: nextLabKeys, updatedAt: new Date().toISOString() };
}

export async function createSharedInvitation(params: {
  label: string;
  selectedProviders: string[];
  keys: Record<string, string>;
  sharePassphrase: string;
  expiresInDays?: number;
}): Promise<{ envelope: YantraInviteEnvelope; compactCode: string }> {
  const scopedKeys: Record<string, string> = {};
  for (const pid of params.selectedProviders) {
    const c = canonicalProviderId(pid);
    if (params.keys[c]) scopedKeys[c] = params.keys[c];
  }
  if (Object.keys(scopedKeys).length === 0) {
    throw new Error('Select at least one unlocked provider key to include in the invitation.');
  }
  const expiresAt = params.expiresInDays
    ? new Date(Date.now() + params.expiresInDays * 86400 * 1000).toISOString()
    : undefined;

  const inner = await encryptYantraEnvelope(
    {
      kind: 'yantra-shared-access',
      label: params.label.trim() || 'Shared Sanchaya Access',
      expiresAt,
      labKeys: scopedKeys,
    },
    params.sharePassphrase
  );

  const envelope: YantraInviteEnvelope = {
    format: 'yantra-invite',
    version: '1.0',
    label: params.label.trim() || 'Shared Sanchaya Access',
    providers: Object.keys(scopedKeys),
    expiresAt,
    salt: inner.salt,
    iv: inner.iv,
    ciphertext: inner.ciphertext,
    createdAt: inner.createdAt,
  };

  const compactCode = 'YKINV1:' + bytesToB64(new TextEncoder().encode(JSON.stringify(envelope)));
  return { envelope, compactCode };
}

export function extractInviteCodeFromInput(rawInput: string): string {
  const raw = (rawInput || '').trim();
  if (!raw) return '';

  // Check for #invite= or ?invite= inside a URL or pasted message
  const paramMatch = raw.match(/(?:[#?&])invite=([^\s&]+)/i);
  if (paramMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(paramMatch[1]).trim();
      if (decoded.startsWith('YKINV1:')) return decoded;
    } catch {
      if (paramMatch[1].startsWith('YKINV1:')) return paramMatch[1].trim();
    }
  }

  // Check for a raw YKINV1:... token embedded anywhere in pasted text
  const tokenMatch = raw.match(/YKINV1:[A-Za-z0-9+/=_-]+/);
  if (tokenMatch?.[0]) return tokenMatch[0];

  // Attempt URL-decoded fallback
  if (raw.includes('YKINV1%3A') || raw.includes('ykinv1%3a')) {
    try {
      const decoded = decodeURIComponent(raw);
      const decMatch = decoded.match(/YKINV1:[A-Za-z0-9+/=_-]+/);
      if (decMatch?.[0]) return decMatch[0];
    } catch {
      // Ignore
    }
  }

  return raw;
}

export async function redeemSharedInvitation(
  rawCodeOrJson: string,
  sharePassphrase: string,
  remember: 'none' | 'session' | 'device' = 'device'
): Promise<KoshRuntimeSession> {
  const trimmed = extractInviteCodeFromInput(rawCodeOrJson);
  const env: YantraInviteEnvelope = trimmed.startsWith('YKINV1:')
    ? (JSON.parse(new TextDecoder().decode(b64ToBytes(trimmed.slice('YKINV1:'.length)))) as YantraInviteEnvelope)
    : (JSON.parse(trimmed) as YantraInviteEnvelope);

  if (env.format !== 'yantra-invite') {
    throw new Error('Not a valid Sanchaya invitation code or invite file.');
  }
  if (env.expiresAt && Date.now() > new Date(env.expiresAt).getTime()) {
    throw new Error(`This shared invitation expired on ${new Date(env.expiresAt).toLocaleDateString()}.`);
  }

  const payload = await decryptYantraEnvelope(env as unknown as Record<string, unknown>, sharePassphrase);
  if (typeof payload.expiresAt === 'string' && Date.now() > new Date(payload.expiresAt).getTime()) {
    throw new Error('This shared invitation has expired.');
  }

  // Persist encrypted invite + remembered passphrase so page refresh stays unlocked
  if (remember !== 'none') {
    try {
      window.localStorage.setItem(LOCAL_INVITE_CACHE_KEY, JSON.stringify({ code: trimmed, label: env.label }));
      writeSharedPassphrase(sharePassphrase, remember, '__invite__');
    } catch {
      // Ignore
    }
  }

  const sharedKeys = extractKeysFromPayload(payload);
  const personalOverrides = loadPersonalKeyOverrides();
  const mergedKeys = { ...sharedKeys, ...personalOverrides };

  return {
    accessMode: 'shared',
    vaultName: env.label || 'Shared Access',
    vaultSource: 'invite',
    inviteLabel: env.label,
    inviteExpiresAt: env.expiresAt,
    keys: mergedKeys,
    sharedKeys,
    personalOverrideIds: Object.keys(personalOverrides),
    rawPayload: null,
  };
}


export function loadPersonalKeyOverrides(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(PERSONAL_KEY_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed || {})) {
      if (typeof v === 'string' && v.trim()) {
        out[canonicalProviderId(k)] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function savePersonalKeyOverrides(overrides: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(overrides || {})) {
    if (typeof v === 'string' && v.trim()) {
      clean[canonicalProviderId(k)] = v.trim();
    }
  }
  try {
    if (Object.keys(clean).length === 0) {
      window.localStorage.removeItem(PERSONAL_KEY_OVERRIDES_KEY);
    } else {
      window.localStorage.setItem(PERSONAL_KEY_OVERRIDES_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage quota errors
  }
  return clean;
}

export function clearPersonalKeyOverrides(): void {
  try {
    window.localStorage.removeItem(PERSONAL_KEY_OVERRIDES_KEY);
  } catch {
    // Ignore
  }
}

export function clearCachedInvite(): void {
  try {
    window.localStorage.removeItem(LOCAL_INVITE_CACHE_KEY);
    writeSharedPassphrase('', 'none', '__invite__');
  } catch {
    // Ignore
  }
}

export function loadKoshPrefs(): KoshPrefs {
  try {
    const raw = window.localStorage.getItem(KOSH_PREFS_KEY) || window.localStorage.getItem(LEGACY_KOSH_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<KoshPrefs> & { autoCoverWhenMissing?: boolean };
      const bindings = { ...DEFAULT_KOSH_PREFS.bindings, ...(parsed.bindings || {}) };
      // Clean out broken :batch models automatically on load
      (Object.keys(bindings) as KoshProcessId[]).forEach((proc) => {
        if (bindings[proc]?.modelId && /:batch$/i.test(bindings[proc].modelId)) {
          bindings[proc] = { ...DEFAULT_KOSH_PREFS.bindings[proc] };
        }
      });
      return {
        ...DEFAULT_KOSH_PREFS,
        ...parsed,
        bindings,
        autoSvgCoverWhenMissing:
          typeof parsed.autoSvgCoverWhenMissing === 'boolean'
            ? parsed.autoSvgCoverWhenMissing
            : DEFAULT_KOSH_PREFS.autoSvgCoverWhenMissing,
        googleClientId: parsed.googleClientId || DEFAULT_GOOGLE_CLIENT_ID,
      };
    }
  } catch {
    // Fall through
  }
  return DEFAULT_KOSH_PREFS;
}

export function saveKoshPrefs(prefs: KoshPrefs): void {
  try {
    window.localStorage.setItem(KOSH_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore
  }
}

export function loadLegacyOpenRouterKey(): string {
  try {
    const raw = window.localStorage.getItem(LEGACY_V3_KEY_VAULT);
    if (!raw) return '';
    const parsed = JSON.parse(raw) as { openRouterApiKey?: string };
    return parsed.openRouterApiKey?.trim() || '';
  } catch {
    return '';
  }
}

export interface CachedLocalVault {
  fileName: string;
  envelope: YantraVaultEnvelope;
  source?: 'drive' | 'local';
  driveFileId?: string;
}

export function saveLocalEncryptedVault(
  fileName: string,
  envelope: YantraVaultEnvelope,
  meta?: { source?: 'drive' | 'local'; driveFileId?: string }
): void {
  try {
    window.localStorage.setItem(
      LOCAL_VAULT_ENVELOPE_KEY,
      JSON.stringify({
        fileName,
        envelope,
        source: meta?.source || 'local',
        driveFileId: meta?.driveFileId,
      })
    );
  } catch {
    // Ignore
  }
}

export function loadLocalEncryptedVault(): CachedLocalVault | null {
  try {
    const raw = window.localStorage.getItem(LOCAL_VAULT_ENVELOPE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedLocalVault>;
    if (parsed?.envelope?.ciphertext) {
      return {
        fileName: parsed.fileName || 'my-key-vault.yantra-vault',
        envelope: parsed.envelope,
        source: parsed.source || 'local',
        driveFileId: parsed.driveFileId,
      };
    }
  } catch {
    // Ignore
  }
  return null;
}

export function readSharedPassphrase(fileName = 'default'): string {
  const clean = fileName.trim().toLowerCase().replace(/\.yantra-vault$/i, '') || 'default';
  for (const store of [window.sessionStorage, window.localStorage]) {
    try {
      const map = JSON.parse(store.getItem(SAVED_VAULT_PASSPHRASES_KEY) || '{}') as Record<string, string>;
      if (map[clean]) return map[clean];
      if (clean !== '__invite__' && map.default) return map.default;
    } catch {
      // Ignore
    }
  }
  return '';
}

export function writeSharedPassphrase(passphrase: string, remember: 'none' | 'session' | 'device', fileName = 'default'): void {
  const clean = fileName.trim().toLowerCase().replace(/\.yantra-vault$/i, '') || 'default';
  for (const store of [window.sessionStorage, window.localStorage]) {
    try {
      const map = JSON.parse(store.getItem(SAVED_VAULT_PASSPHRASES_KEY) || '{}') as Record<string, string>;
      delete map[clean];
      if (clean !== '__invite__' && remember === 'none') delete map.default;
      if (Object.keys(map).length === 0) store.removeItem(SAVED_VAULT_PASSPHRASES_KEY);
      else store.setItem(SAVED_VAULT_PASSPHRASES_KEY, JSON.stringify(map));
    } catch {
      // Ignore
    }
  }
  if (remember === 'none' || !passphrase.trim()) return;
  const target = remember === 'device' ? window.localStorage : window.sessionStorage;
  try {
    const map = JSON.parse(target.getItem(SAVED_VAULT_PASSPHRASES_KEY) || '{}') as Record<string, string>;
    map[clean] = passphrase.trim();
    if (clean !== '__invite__') map.default = passphrase.trim();
    target.setItem(SAVED_VAULT_PASSPHRASES_KEY, JSON.stringify(map));
  } catch {
    // Ignore
  }
}

export function clearAllRememberedPassphrases(): void {
  for (const store of [window.sessionStorage, window.localStorage]) {
    try {
      store.removeItem(SAVED_VAULT_PASSPHRASES_KEY);
    } catch {
      // Ignore
    }
  }
}

/**
 * Automatically restores an unlocked Yantra Kosh session on page reload whenever:
 * 1) An encrypted .yantra-vault envelope (cached from Drive or Local) + remembered passphrase exist, OR
 * 2) A redeemed shared invitation + remembered invite passphrase exist.
 */
export async function tryAutoUnlockSavedSession(): Promise<KoshRuntimeSession | null> {
  // 1. Owned cached .yantra-vault (local or Drive-synced)
  const cachedVault = loadLocalEncryptedVault();
  if (cachedVault) {
    const pass = readSharedPassphrase(cachedVault.fileName) || readSharedPassphrase('default');
    if (pass) {
      try {
        const payload = await decryptYantraEnvelope(
          cachedVault.envelope as unknown as Record<string, unknown>,
          pass
        );
        const keys = extractKeysFromPayload(payload);
        if (Object.keys(keys).length > 0) {
          return {
            accessMode: 'owned',
            vaultName: cachedVault.fileName,
            vaultSource: cachedVault.source || 'local',
            driveFileId: cachedVault.driveFileId,
            keys,
            rawPayload: payload,
            passphrase: pass,
          };
        }
      } catch {
        // Passphrase changed or invalid; stay safely locked
      }
    }
  }

  // 2. Shared invite cached session
  try {
    const rawInv = window.localStorage.getItem(LOCAL_INVITE_CACHE_KEY);
    const invPass = readSharedPassphrase('__invite__');
    if (rawInv && invPass) {
      const parsed = JSON.parse(rawInv) as { code?: string };
      if (parsed.code) {
        return await redeemSharedInvitation(parsed.code, invPass, 'none');
      }
    }
  } catch {
    // Expired or invalid invite
  }

  return null;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (cfg: {
            client_id: string;
            scope: string;
            callback: (resp: { access_token?: string; error?: string; expires_in?: number }) => void;
          }) => { requestAccessToken: (opts?: { prompt?: string }) => void };
        };
      };
    };
  }
}

const GOOGLE_TOKEN_CACHE_KEY = 'sanchaya_google_oauth_v1';

export interface CachedGoogleAuth {
  accessToken: string;
  expiresAt: number;
  email: string;
  teamScope?: boolean;
}

export function getCachedGoogleAuth(): CachedGoogleAuth | null {
  try {
    const raw =
      window.localStorage.getItem(GOOGLE_TOKEN_CACHE_KEY) ||
      window.sessionStorage.getItem(GOOGLE_TOKEN_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedGoogleAuth;
    if (parsed.accessToken && parsed.expiresAt > Date.now() + 60_000) {
      return parsed;
    }
  } catch {
    // Ignore
  }
  return null;
}

export function setCachedGoogleAuth(auth: CachedGoogleAuth): void {
  try {
    const serialized = JSON.stringify(auth);
    window.localStorage.setItem(GOOGLE_TOKEN_CACHE_KEY, serialized);
    window.sessionStorage.setItem(GOOGLE_TOKEN_CACHE_KEY, serialized);
  } catch {
    // Ignore
  }
}

export function clearCachedGoogleAuth(): void {
  try {
    window.localStorage.removeItem(GOOGLE_TOKEN_CACHE_KEY);
    window.sessionStorage.removeItem(GOOGLE_TOKEN_CACHE_KEY);
  } catch {
    // Ignore
  }
}

export async function fetchGoogleUserEmail(accessToken: string): Promise<string> {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return '';
    const data = (await res.json()) as { email?: string };
    return data.email || '';
  } catch {
    return '';
  }
}

export async function requestGoogleDriveToken(clientId: string, prompt: '' | 'consent' | 'select_account' = '', includeTeamScope = false): Promise<string> {
  const effectiveClientId = clientId.trim() || DEFAULT_GOOGLE_CLIENT_ID;

  // On native Android APK, use the system Chrome OAuth bridge (avoids WebView origin_mismatch & disallowed_useragent!)
  if (isNativeAndroid()) {
    const { accessToken, expiresInSec } = await requestAndroidBrowserGoogleToken(
      effectiveClientId,
      includeTeamScope ? GOOGLE_TEAM_DRIVE_SCOPES : GOOGLE_DRIVE_SCOPES,
      prompt
    );
    const email = await fetchGoogleUserEmail(accessToken);
    setCachedGoogleAuth({
      accessToken,
      expiresAt: Date.now() + expiresInSec * 1000,
      email,
      teamScope: includeTeamScope,
    });
    return accessToken;
  }

  return new Promise((resolve, reject) => {
    const oauth2 = window.google?.accounts?.oauth2;
    if (!oauth2) {
      reject(new Error('Google Sign-In script is still loading or blocked. Check network or disable strict ad-blocking for accounts.google.com.'));
      return;
    }
    const client = oauth2.initTokenClient({
      client_id: effectiveClientId,
      scope: includeTeamScope ? GOOGLE_TEAM_DRIVE_SCOPES : GOOGLE_DRIVE_SCOPES,
      callback: async (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error || 'Google sign-in was cancelled.'));
        } else {
          const expiresInSec = Number(resp.expires_in || 3500);
          const email = await fetchGoogleUserEmail(resp.access_token);
          setCachedGoogleAuth({
            accessToken: resp.access_token,
            expiresAt: Date.now() + expiresInSec * 1000,
            email,
          });
          resolve(resp.access_token);
        }
      },
    });
    client.requestAccessToken({ prompt });
  });
}

export async function listDriveYantraVaults(accessToken: string): Promise<DriveVaultFileInfo[]> {
  const q = "(name contains '.yantra-vault' or name = 'yantra-vault.json') and trashed = false";
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=20`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) throw new Error(`Google Drive query failed (HTTP ${res.status}).`);
  const data = (await res.json()) as { files?: DriveVaultFileInfo[] };
  return data.files || [];
}

export async function downloadDriveVaultFile(accessToken: string, fileId: string): Promise<Record<string, unknown>> {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Could not download vault from Drive (HTTP ${res.status}).`);
  return (await res.json()) as Record<string, unknown>;
}

export async function saveVaultToDrive(params: {
  accessToken: string;
  fileId?: string;
  fileName: string;
  envelope: YantraVaultEnvelope;
}): Promise<string> {
  let folderId = '';
  if (!params.fileId) {
    const q = `trashed = false and mimeType = 'application/vnd.google-apps.folder' and name = '${DESIGNATED_VAULT_FOLDER}' and 'root' in parents`;
    const fRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`,
      { headers: { Authorization: `Bearer ${params.accessToken}` } }
    );
    const fData = (await fRes.json().catch(() => ({}))) as { files?: Array<{ id: string }> };
    if (fData.files?.[0]?.id) {
      folderId = fData.files[0].id;
    } else {
      const cRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
        method: 'POST',
        headers: { Authorization: `Bearer ${params.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: DESIGNATED_VAULT_FOLDER,
          mimeType: 'application/vnd.google-apps.folder',
          parents: ['root'],
        }),
      });
      const created = (await cRes.json().catch(() => ({}))) as { id?: string };
      folderId = created.id || '';
    }
  }

  const boundary = 'yantra_vault_' + Date.now();
  const metadata = params.fileId
    ? { name: params.fileName, mimeType: 'application/json' }
    : { name: params.fileName, mimeType: 'application/json', ...(folderId ? { parents: [folderId] } : {}) };
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n` +
    `${JSON.stringify(params.envelope, null, 2)}\r\n--${boundary}--`;

  const url = params.fileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(params.fileId)}?uploadType=multipart&fields=id`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id';

  const res = await fetch(url, {
    method: params.fileId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  if (!res.ok) throw new Error(`Could not save .yantra-vault to Google Drive (HTTP ${res.status}).`);
  const saved = (await res.json()) as { id: string };
  return saved.id;
}
