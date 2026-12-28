import type { KoshPrefs, KoshRuntimeSession, VaultState } from '../types/sanchaya';

export const DEFAULT_GOOGLE_CLIENT_ID =
  '776531731529-l6orhffbgb74ponplinc98gnk8q2cgmr.apps.googleusercontent.com';

export const EMPTY_VAULT: VaultState = {
  schemaVersion: 4,
  shelves: [
    { id: 'all', name: 'All Folders' },
    { id: 'study', name: 'Active Study' },
  ],
  folders: [],
  items: [],
  bookmarks: [],
  readerPrefs: {
    fontFamily: 'EB Garamond',
    fontSizePct: 115,
    lineHeight: 1.7,
    marginScale: 1,
    justify: true,
    layout: 'auto',
    readingFlow: 'paginated',
    pdfViewMode: 'original',
    pdfFitMode: 'fit-width',
    pdfAutoCrop: false,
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

export const DEFAULT_KOSH_PREFS: KoshPrefs = {
  bindings: {
    tagging: { providerId: 'openrouter', modelId: 'google/gemini-2.5-flash' },
    formatting: { providerId: 'openrouter', modelId: 'google/gemini-2.5-flash' },
    cover_gen: { providerId: 'openrouter', modelId: 'google/gemini-2.5-flash-image-preview' },
    lookup_translate: { providerId: 'openrouter', modelId: 'google/gemini-2.5-flash' },
    synthesis: { providerId: 'openrouter', modelId: 'google/gemini-2.5-flash' },
  },
  jinaApiKey: '',
  autoTagOnImport: true,
  autoCoverWhenMissing: false,
  googleClientId: DEFAULT_GOOGLE_CLIENT_ID,
};

export const EMPTY_KOSH_SESSION: KoshRuntimeSession = {
  accessMode: 'locked',
  vaultName: '',
  vaultSource: 'none',
  keys: {},
  rawPayload: null,
};

export const LEGACY_DUMMY_ITEM_IDS = new Set([
  'doc-ai-policy',
  'doc-edge-silicon',
  'vid-manthan-talk',
  'pkg-anchor-mdc',
]);
export const LEGACY_DUMMY_NODE_IDS = new Set(['n1', 'n2', 'n3', 'n4']);
export const LEGACY_DUMMY_CARD_IDS = new Set(['m1', 'm2']);
