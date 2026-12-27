import type { VaultState } from '../types/sanchaya';

export const EMPTY_VAULT: VaultState = {
  schemaVersion: 2,
  shelves: [
    { id: 'all', name: 'All Folders' },
    { id: 'study', name: 'Active Study' },
  ],
  folders: [],
  items: [],
  readerPrefs: {
    fontFamily: 'EB Garamond',
    fontSizePct: 120,
    lineHeight: 1.72,
    marginScale: 1,
    justify: true,
    layout: 'auto',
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

export const LEGACY_DUMMY_ITEM_IDS = new Set([
  'doc-ai-policy',
  'doc-edge-silicon',
  'vid-manthan-talk',
  'pkg-anchor-mdc',
]);

export const LEGACY_DUMMY_NODE_IDS = new Set(['n1', 'n2', 'n3', 'n4']);
export const LEGACY_DUMMY_CARD_IDS = new Set(['m1', 'm2']);
