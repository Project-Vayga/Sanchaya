export type MediaKind = 'document' | 'video' | 'package' | 'creation' | 'image';

export type MaterialType =
  | 'PDF'
  | 'EPUB'
  | 'DOCX'
  | 'WEB'
  | 'X'
  | 'YT'
  | 'VIDEO'
  | 'IMAGE'
  | 'ZIP'
  | 'MD'
  | 'TXT'
  | 'CREATION';

export type CoverMode = 'native' | 'custom' | 'ai-svg' | 'ai-raster' | 'procedural';
export type StorageState = 'local' | 'cloud-only';
export type CloudProvider = 'local' | 'google' | 'microsoft' | 'apple';
export type ViewMode = 'grid' | 'list';
export type SortMode = 'recent' | 'frequent' | 'alpha' | 'pinned';
export type PaperTheme = 'white' | 'ivory' | 'sepia' | 'dark';
export type FontFamilyKey =
  | 'EB Garamond'
  | 'Literata'
  | 'Source Serif 4'
  | 'Lora'
  | 'Crimson Pro'
  | 'Merriweather'
  | 'Inter'
  | 'IBM Plex Sans'
  | 'DM Sans'
  | 'Lexend';
export type PageLayoutMode = 'auto' | '1-page' | '2-page';
export type ReadingFlowMode = 'paginated' | 'scroll';
export type PdfViewMode = 'original' | 'reflow';
export type PdfFitMode = 'fit-width' | 'fit-page';
export type HighlightColor = 'amber' | 'sage' | 'indigo' | 'terracotta';
export type HighlightStyle = 'highlight' | 'underline';
export type GateStatus = 'pending' | 'accepted' | 'held' | 'rejected';

export interface ContentBlock {
  type: 'h1' | 'h2' | 'h3' | 'p' | 'blockquote' | 'li' | 'img' | 'hr' | 'table' | 'code' | 'video';
  text?: string;
  src?: string;
  cachedSrc?: string;
  alt?: string;
  caption?: string;
  headers?: string[];
  rows?: string[][];
  language?: string;
  videoUrl?: string;
  embedUrl?: string;
  posterUrl?: string;
  cachedPosterUrl?: string;
  offlineBlobKey?: string;
}

export interface FormatPreset {
  id: string;
  name: string;
  description: string;
  builtIn?: boolean;
  rules: {
    headingStyle: 'editorial' | 'technical' | 'digest';
    preferBullets: boolean;
    keepDividers: boolean;
    leadQuote: boolean;
    instructions: string;
  };
  createdAt?: string;
}

export interface MaterialSummary {
  overview: string;
  takeaways: string[];
  generatedAt: string;
  sourceNote?: string;
}

export interface HighlightRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HighlightItem {
  id: string;
  paragraphIndex: number;
  pageNumber?: number;
  rects?: HighlightRect[];
  quote: string;
  color: HighlightColor;
  style?: HighlightStyle;
  note?: string;
  authorEmail?: string;
  authorName?: string;
  isPrivate?: boolean;
  createdAt: string;
}

export interface PageBookmark {
  id: string;
  label: string;
  snippet?: string;
  pageNumber?: number;
  blockIndex?: number;
  scrollRatio?: number;
  createdAt: string;
}

export interface NoteItem {
  id: string;
  pageNumber?: number;
  text: string;
  authorEmail?: string;
  authorName?: string;
  isPrivate?: boolean;
  createdAt: string;
}

export interface SketchNoteItem {
  id: string;
  pageNumber?: number;
  title?: string;
  dataUrl: string;
  createdAt: string;
}

export interface ShrutiVoiceNote {
  id: string;
  pageNumber?: number;
  transcript: string;
  audioDataUrl?: string;
  durationSec?: number;
  engine?: string;
  createdAt: string;
}

export interface SketchStroke {
  id: string;
  pageNumber?: number;
  tool?: 'pen' | 'highlighter';
  color: string;
  width: number;
  widthUnit?: 'px' | 'pct';
  opacity?: number;
  points: Array<{ x: number; y: number }>;
}

export interface PackageEntry {
  name: string;
  kind: string;
  size: string;
  noteCount: number;
}

export interface SanchayaItem {
  id: string;
  title: string;
  description: string;
  author: string;
  kind: MediaKind;
  materialType: MaterialType;
  tags: string[];
  shelfId: string;
  storage: StorageState;
  sizeLabel: string;
  progress: number;
  lastPage?: number;
  totalPages?: number;
  lastBlockIndex?: number;
  lastScrollRatio?: number;
  lastReadAt?: string;
  lastReadDevice?: string;
  readerOverrides?: Partial<ReaderPrefs>;
  overridesUpdatedAt?: string;
  bookmarked: boolean;
  lastOpenedAt: string;
  language: string;
  coverSeed: number;
  coverDataUrl?: string;
  nativeCoverDataUrl?: string;
  customCoverDataUrl?: string;
  aiSvgCoverDataUrl?: string;
  aiRasterCoverDataUrl?: string;
  activeCoverMode?: CoverMode;
  coverSource?: 'native' | 'ai' | 'procedural';
  sourceFileName?: string;
  sourceUrl?: string;
  feedId?: string;
  feedGuid?: string;
  vaultId?: string;
  addedByEmail?: string;
  mimeType?: string;
  hasLocalBlob?: boolean;
  driveFileId?: string;
  updatedAt?: string;
  contentUpdatedAt?: string;
  paragraphs: string[];
  blocks?: ContentBlock[];
  summary?: MaterialSummary;
  highlights: HighlightItem[];
  pageBookmarks?: PageBookmark[];
  notes?: NoteItem[];
  sketchNotes?: SketchNoteItem[];
  shrutiNotes?: ShrutiVoiceNote[];
  sketches: SketchStroke[];
  videoUrl?: string;
  packageFiles?: PackageEntry[];
}

export interface BookmarkItem {
  id: string;
  url: string;
  title: string;
  description: string;
  sourceLabel: string;
  materialType: 'WEB' | 'X' | 'YT';
  tags: string[];
  coverDataUrl?: string;
  coverSeed: number;
  note?: string;
  createdAt: string;
}

export interface BlogFeedSubscription {
  id: string;
  name: string;
  siteUrl: string;
  feedUrl: string;
  targetShelf?: string;
  seenGuids: string[];
  lastCheckedAt?: string;
  lastPostTitle?: string;
  paused?: boolean;
  createdAt: string;
}

export interface Shelf {
  id: string;
  name: string;
}

export interface FolderMeta {
  tag: string;
  pinned: boolean;
  usageCount: number;
  lastActiveAt: string;
  emblemId?: string;
  customCoverDataUrl?: string;
  coverSource?: 'procedural' | 'emblem' | 'photo-search' | 'ai-svg' | 'upload';
  coverCreditName?: string;
  coverCreditUrl?: string;
  coverUpdatedAt?: string;
}

export interface ReaderPrefs {
  fontFamily: FontFamilyKey;
  fontSizePct: number;
  lineHeight: number;
  marginScale: number;
  justify: boolean;
  layout: PageLayoutMode;
  readingFlow: ReadingFlowMode;
  pdfViewMode: PdfViewMode;
  pdfFitMode: PdfFitMode;
  pdfAutoCrop: boolean;
  pdfFullScreen?: boolean;
  theme: PaperTheme;
  brightness: number;
  voiceLang: 'source' | 'en' | 'hi';
  voiceRate: number;
  voiceEngine?: 'device' | 'kosh';
  voiceSpeaker?: string;
}

export interface MandalaNode {
  id: string;
  label: string;
  sourceItemId?: string;
  x: number;
  y: number;
  kind: 'quote' | 'idea' | 'synthesis';
}

export interface ManthanCard {
  id: string;
  title: string;
  summary: string;
  status: GateStatus;
  sourceTags: string[];
}

export interface TeamVaultConnection {
  id: string;
  name: string;
  driveFolderId: string;
  driveFolderName: string;
  driveFilesFolderId?: string;
  driveLibraryFileId?: string;
  driveModifiedTime?: string;
  lastSyncedAt: string | null;
  createdAt: string;
  paused?: boolean;
}

export interface VaultConfig {
  provider: CloudProvider;
  vaultPath: string;
  driveFolderName?: string;
  driveFolderId?: string;
  driveFilesFolderId?: string;
  driveLibraryFileId?: string;
  driveModifiedTime?: string;
  googleEmail?: string;
  lastSyncedAt: string | null;
  autoSyncMinutes: number;
}

export interface KoshCatalogModel {
  id: string;
  name?: string;
  active?: boolean;
  capabilities?: string[];
  contextWindow?: number;
  notes?: string;
}

export interface KoshCatalogFamily {
  id: string;
  name: string;
  categoryId?: string;
  capabilities?: string[];
  models: KoshCatalogModel[];
}

export interface KoshCatalogProvider {
  id: string;
  name: string;
  protocol: 'openai-compatible' | 'google-gemini' | 'anthropic' | 'sarvam' | 'local' | string;
  baseUrl?: string;
  authHeader?: string;
  authPrefix?: string;
  families: KoshCatalogFamily[];
}

export interface KoshCatalog {
  schemaVersion: string;
  updatedAt?: string | null;
  categories?: Array<{ id: string; label: string; description?: string }>;
  providers: KoshCatalogProvider[];
}

export type KoshProcessId = 'tagging' | 'formatting' | 'ocr' | 'embeddings' | 'cover_gen' | 'lookup_translate' | 'synthesis' | 'tts' | 'stt';

export interface KoshProcessBinding {
  providerId: string;
  modelId: string;
}

export type KoshAccessMode = 'locked' | 'owned' | 'shared';

export interface KoshPrefs {
  bindings: Record<KoshProcessId, KoshProcessBinding>;
  jinaApiKey: string;
  autoTagOnImport: boolean;
  autoSvgCoverWhenMissing: boolean;
  autoIndexEmbeddings?: boolean;
  googleClientId: string;
}

export interface KoshRuntimeSession {
  accessMode: KoshAccessMode;
  vaultName: string;
  vaultSource: 'none' | 'drive' | 'local' | 'invite';
  driveFileId?: string;
  inviteLabel?: string;
  inviteExpiresAt?: string;
  keys: Record<string, string>;
  sharedKeys?: Record<string, string>;
  personalOverrideIds?: string[];
  rawPayload?: Record<string, unknown> | null;
  passphrase?: string;
}

export interface VaultState {
  schemaVersion: number;
  shelves: Shelf[];
  folders: FolderMeta[];
  items: SanchayaItem[];
  bookmarks: BookmarkItem[];
  feeds?: BlogFeedSubscription[];
  deletedItemIds?: Record<string, string>;
  deletedBookmarkIds?: Record<string, string>;
  deletedFeedIds?: Record<string, string>;
  readerPrefs: ReaderPrefs;
  readerPrefsUpdatedAt?: string;
  formatPresets?: FormatPreset[];
  activeFormatPresetId?: string;
  formatPresetsUpdatedAt?: string;
  koshProcessBindings?: Record<KoshProcessId, KoshProcessBinding>;
  koshAutoTagOnImport?: boolean;
  koshAutoSvgCoverWhenMissing?: boolean;
  koshPrefsUpdatedAt?: string;
  mandalaNodes: MandalaNode[];
  manthanCards: ManthanCard[];
  vaultConfig: VaultConfig;
  teamVaults?: TeamVaultConnection[];
  activeVaultFilter?: string;
}
