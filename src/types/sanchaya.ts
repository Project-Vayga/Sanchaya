export type MediaKind = 'document' | 'video' | 'package' | 'creation' | 'image';

export type MaterialType =
  | 'PDF'
  | 'EPUB'
  | 'DOCX'
  | 'WEB'
  | 'YT'
  | 'VIDEO'
  | 'IMAGE'
  | 'ZIP'
  | 'MD'
  | 'TXT'
  | 'CREATION';

export type StorageState = 'local' | 'cloud-only';
export type CloudProvider = 'local' | 'google' | 'microsoft' | 'apple';
export type ViewMode = 'grid' | 'list';
export type SortMode = 'recent' | 'frequent' | 'alpha' | 'pinned';
export type PaperTheme = 'white' | 'ivory' | 'sepia' | 'dark';
export type FontFamilyKey = 'EB Garamond' | 'Literata' | 'Merriweather' | 'Inter';
export type PageLayoutMode = 'auto' | '1-page' | '2-page';
export type ReadingFlowMode = 'paginated' | 'scroll';
export type PdfViewMode = 'original' | 'reflow';
export type HighlightColor = 'amber' | 'sage' | 'indigo' | 'terracotta';
export type GateStatus = 'pending' | 'accepted' | 'held' | 'rejected';

export interface ContentBlock {
  type: 'h1' | 'h2' | 'h3' | 'p' | 'blockquote' | 'li' | 'img' | 'hr';
  text?: string;
  src?: string;
  alt?: string;
}

export interface HighlightItem {
  id: string;
  paragraphIndex: number;
  pageNumber?: number;
  quote: string;
  color: HighlightColor;
  note?: string;
  createdAt: string;
}

export interface SketchStroke {
  id: string;
  pageNumber?: number;
  color: string;
  width: number;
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
  bookmarked: boolean;
  lastOpenedAt: string;
  language: string;
  coverSeed: number;
  coverDataUrl?: string;
  coverSource?: 'native' | 'ai' | 'procedural';
  sourceFileName?: string;
  sourceUrl?: string;
  mimeType?: string;
  hasLocalBlob?: boolean;
  paragraphs: string[];
  blocks?: ContentBlock[];
  highlights: HighlightItem[];
  sketches: SketchStroke[];
  videoUrl?: string;
  packageFiles?: PackageEntry[];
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
  theme: PaperTheme;
  brightness: number;
  voiceLang: 'source' | 'en' | 'hi';
  voiceRate: number;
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

export interface VaultConfig {
  provider: CloudProvider;
  vaultPath: string;
  lastSyncedAt: string | null;
  autoSyncMinutes: number;
}

export interface KeyVaultConfig {
  openRouterApiKey: string;
  textModel: string;
  imageModel: string;
  jinaApiKey: string;
  autoTagOnImport: boolean;
  autoCoverWhenMissing: boolean;
}

export interface VaultState {
  schemaVersion: number;
  shelves: Shelf[];
  folders: FolderMeta[];
  items: SanchayaItem[];
  readerPrefs: ReaderPrefs;
  mandalaNodes: MandalaNode[];
  manthanCards: ManthanCard[];
  vaultConfig: VaultConfig;
}
