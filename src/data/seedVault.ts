import type { KeyVaultConfig, VaultState } from '../types/sanchaya';

export const EMPTY_VAULT: VaultState = {
  schemaVersion: 3,
  shelves: [
    { id: 'all', name: 'All Folders' },
    { id: 'study', name: 'Active Study' },
  ],
  folders: [],
  items: [],
  readerPrefs: {
    fontFamily: 'EB Garamond',
    fontSizePct: 115,
    lineHeight: 1.7,
    marginScale: 1,
    justify: true,
    layout: 'auto',
    readingFlow: 'paginated',
    pdfViewMode: 'original',
    theme: 'sepia',
    brightness: 100,
    voiceLang: 'source',
    voiceRate: 1.0,
  },
  mandalaNodes: [],
  manthanCards: [],
  vaultConfig: {
    provider: 'local',
    vaultPath: 'On This Device › Sanchaya (Local Vault)',
    lastSyncedAt: null,
    autoSyncMinutes: 15,
  },
};

export const DEFAULT_KEY_VAULT: KeyVaultConfig = {
  openRouterApiKey: '',
  textModel: 'google/gemini-2.5-flash',
  imageModel: 'google/gemini-2.5-flash-image-preview',
  jinaApiKey: '',
  autoTagOnImport: true,
  autoCoverWhenMissing: false,
};

export const LEGACY_DUMMY_ITEM_IDS = new Set([
  'doc-ai-policy',
  'doc-edge-silicon',
  'vid-manthan-talk',
  'pkg-anchor-mdc',
]);

export const LEGACY_DUMMY_NODE_IDS = new Set(['n1', 'n2', 'n3', 'n4']);
export const LEGACY_DUMMY_CARD_IDS = new Set(['m1', 'm2']);
