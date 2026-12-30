import type { KoshPrefs, KoshRuntimeSession, VaultState } from '../types/sanchaya';

export const DEFAULT_GOOGLE_CLIENT_ID =
  '776531731529-l6orhffbgb74ponplinc98gnk8q2cgmr.apps.googleusercontent.com';

export const SMART_SHELF_VIDEOS = '__VIDEOS__';
export const SMART_SHELF_UNSORTED = '__UNSORTED__';

export const EMPTY_VAULT: VaultState = {
  schemaVersion: 10,
  shelves: [{ id: 'all', name: 'Library' }],
  folders: [],
  items: [],
  bookmarks: [],
  feeds: [],
  deletedItemIds: {},
  deletedBookmarkIds: {},
  deletedFeedIds: {},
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
    voiceEngine: 'device',
    voiceSpeaker: '',
  },
  mandalaNodes: [],
  manthanCards: [],
  teamVaults: [],
  activeVaultFilter: 'all',
  vaultConfig: {
    provider: 'local',
    vaultPath: 'On This Device › Sanchaya (Local Vault)',
    driveFolderName: 'Sanchaya',
    lastSyncedAt: null,
    autoSyncMinutes: 15,
  },
};

export const DEFAULT_KOSH_PREFS: KoshPrefs = {
  bindings: {
    tagging: { providerId: 'openrouter', modelId: 'openrouter/free' },
    formatting: { providerId: 'openrouter', modelId: 'openrouter/free' },
    ocr: { providerId: 'google', modelId: 'gemini-3.8-flash' },
    embeddings: { providerId: 'google', modelId: 'gemini-embedding-2' },
    cover_gen: { providerId: 'openrouter', modelId: 'recraft/recraft-v4.1-flash-v2' },
    lookup_translate: { providerId: 'openrouter', modelId: 'openrouter/free' },
    synthesis: { providerId: 'openrouter', modelId: 'openrouter/free' },
    tts: { providerId: 'google', modelId: 'gemini-3.8-flash-lite-tts' },
    stt: { providerId: 'sarvam', modelId: 'saaras:v4' },
  },
  jinaApiKey: '',
  autoTagOnImport: true,
  autoSvgCoverWhenMissing: true,
  autoIndexEmbeddings: false,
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
