import type { CloudProvider, VaultConfig } from '../types/sanchaya';

export const PROVIDER_DEFAULTS: Record<CloudProvider, { label: string; defaultPath: string; note: string }> = {
  local: {
    label: 'Local Only (No Sign-In)',
    defaultPath: 'On This Device › Sanchaya',
    note: 'Stored offline in IndexedDB / OPFS (or On My iPad › Sanchaya in Capacitor).',
  },
  google: {
    label: 'Google Drive (G)',
    defaultPath: 'My Drive/.yantra-vault/sanchaya/',
    note: 'OAuth 2.0 PKCE delta sync via Google Drive REST API.',
  },
  microsoft: {
    label: 'Microsoft OneDrive (M)',
    defaultPath: 'Apps/YantraVault/sanchaya/',
    note: 'MSAL OAuth 2.0 PKCE delta sync via Microsoft Graph API.',
  },
  apple: {
    label: 'Apple iCloud Vault (A)',
    defaultPath: 'iCloud.sutra.sanchaya (Private DB)',
    note: 'Sign in with Apple + CloudKit private container across iPad & Web.',
  },
};

export function createRelocatedConfig(provider: CloudProvider, customPath?: string): VaultConfig {
  return {
    provider,
    vaultPath: customPath?.trim() || PROVIDER_DEFAULTS[provider].defaultPath,
    lastSyncedAt: new Date().toISOString(),
    autoSyncMinutes: 15,
  };
}
