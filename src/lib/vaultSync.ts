import type { CloudProvider, VaultConfig } from '../types/sanchaya';

export const DEFAULT_DRIVE_FOLDER_NAME = 'Sanchaya';

export const PROVIDER_DEFAULTS: Record<CloudProvider, { label: string; defaultPath: string; note: string; live: boolean }> = {
  local: {
    label: 'Local Only (No Sign-In)',
    defaultPath: 'On This Device › Sanchaya',
    note: 'Stored offline in IndexedDB on this device only.',
    live: true,
  },
  google: {
    label: 'Google Drive (Live Sync)',
    defaultPath: 'My Drive/Sanchaya/',
    note: 'Live cross-device sync via Google Drive (private My Drive/Sanchaya/ folder). Heavy PDFs/EPUBs sync on-demand.',
    live: true,
  },
  microsoft: {
    label: 'Microsoft OneDrive (Planned)',
    defaultPath: 'Apps/Sanchaya/',
    note: 'Planned for upcoming MSAL / native shell release.',
    live: false,
  },
  apple: {
    label: 'Apple iCloud Vault (Planned)',
    defaultPath: 'iCloud › Sanchaya',
    note: 'Planned for Capacitor iPadOS / iOS native shell.',
    live: false,
  },
};

export function createRelocatedConfig(
  provider: CloudProvider,
  driveFolderName?: string,
  prev?: VaultConfig
): VaultConfig {
  const cleanFolder = (driveFolderName || prev?.driveFolderName || DEFAULT_DRIVE_FOLDER_NAME)
    .replace(/[\\/]+/g, '')
    .trim() || DEFAULT_DRIVE_FOLDER_NAME;
  const folderChanged = cleanFolder !== (prev?.driveFolderName || DEFAULT_DRIVE_FOLDER_NAME);

  return {
    provider,
    vaultPath: provider === 'google' ? `My Drive/${cleanFolder}/` : PROVIDER_DEFAULTS[provider].defaultPath,
    driveFolderName: cleanFolder,
    driveFolderId: folderChanged ? undefined : prev?.driveFolderId,
    driveFilesFolderId: folderChanged ? undefined : prev?.driveFilesFolderId,
    driveLibraryFileId: folderChanged ? undefined : prev?.driveLibraryFileId,
    googleEmail: provider === 'google' ? prev?.googleEmail : undefined,
    lastSyncedAt: prev?.lastSyncedAt || null,
    autoSyncMinutes: 15,
  };
}
