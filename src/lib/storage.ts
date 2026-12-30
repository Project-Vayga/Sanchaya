import type { CoverMode, MaterialType, SanchayaItem, VaultState } from '../types/sanchaya';
import { repairBrokenSvgDataUri } from './coverGenerator';
import {
  EMPTY_VAULT,
  LEGACY_DUMMY_CARD_IDS,
  LEGACY_DUMMY_ITEM_IDS,
  LEGACY_DUMMY_NODE_IDS,
} from '../data/seedVault';

const DB_NAME = 'sanchaya_vault_v1';
const DB_VERSION = 2;
const STATE_STORE = 'state';
const BLOB_STORE = 'blobs';
const KEY = 'root';

function extractYtId(url?: string): string | null {
  if (!url) return null;
  const m = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

function inferMaterialType(item: Partial<SanchayaItem>): MaterialType {
  if (item.materialType) return item.materialType;
  const fn = (item.sourceFileName || '').toLowerCase();
  if (fn.endsWith('.pdf')) return 'PDF';
  if (fn.endsWith('.epub')) return 'EPUB';
  if (fn.endsWith('.docx')) return 'DOCX';
  if (fn.endsWith('.md') || fn.endsWith('.markdown')) return 'MD';
  if (fn.endsWith('.html') || fn.endsWith('.htm')) return 'WEB';
  if (fn.endsWith('.zip') || item.kind === 'package') return 'ZIP';
  if (item.kind === 'image') return 'IMAGE';
  if (item.kind === 'creation') return 'CREATION';
  if (item.kind === 'video') return item.videoUrl ? 'YT' : 'VIDEO';
  if (item.sourceUrl && /(?:x\.com|twitter\.com)/i.test(item.sourceUrl)) return 'X';
  if (item.sourceUrl) return 'WEB';
  if ((item.author || '').toLowerCase().includes('pdf')) return 'PDF';
  return 'TXT';
}

function isBadDescription(desc: string, title: string): boolean {
  const d = desc.trim().toLowerCase();
  const t = title.trim().toLowerCase();
  if (d.length < 10) return true;
  if (d.startsWith('linked youtube material saved')) return true;
  if (d.startsWith('youtube video study material')) return true;
  if (t.length > 14 && (d === t || d.startsWith(t.slice(0, Math.min(28, t.length))))) return true;
  // Detect jammed v0.2 PDF uppercase runs without spaces
  if (/[A-Z]{14,}/.test(desc)) return true;
  return false;
}

export function deriveMaterialDescription(item: Partial<SanchayaItem>): string {
  const title = item.title || '';
  if (item.description && !isBadDescription(item.description, title)) {
    return item.description.trim();
  }
  const cleanPara = (item.paragraphs || []).find((p) => {
    const clean = (p || '').replace(/\s+/g, ' ').trim();
    return clean.length > 28 && !isBadDescription(clean, title);
  });
  if (cleanPara) {
    const clean = cleanPara.replace(/\s+/g, ' ').trim();
    return clean.length > 115 ? `${clean.slice(0, 112).trim()}…` : clean;
  }
  const mType = inferMaterialType(item);
  if (mType === 'YT') return `YouTube video · ${(item.author || 'Video study material').replace(/\s*·\s*YouTube$/i, '')}`;
  if (mType === 'PDF') return item.totalPages ? `${item.totalPages}-page PDF document` : 'PDF document in Sanchaya';
  return item.author || `${mType} material in Sanchaya`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STATE_STORE)) db.createObjectStore(STATE_STORE);
      if (!db.objectStoreNames.contains(BLOB_STORE)) db.createObjectStore(BLOB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function migrateVault(raw: VaultState | undefined): VaultState {
  if (!raw) return EMPTY_VAULT;

  const cleanedItems: SanchayaItem[] = (raw.items || [])
    .filter((it) => !LEGACY_DUMMY_ITEM_IDS.has(it.id))
    .map((it) => {
      const mType = inferMaterialType(it);
      let nativeCover = it.nativeCoverDataUrl;
      if (!nativeCover && it.coverDataUrl && it.coverSource !== 'ai') {
        nativeCover = it.coverDataUrl;
      }
      // Auto-rescue YouTube native thumbnail if previously wiped in v0.4
      if (!nativeCover && mType === 'YT') {
        const ytId = extractYtId(it.videoUrl || it.sourceUrl);
        if (ytId) nativeCover = `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
      }
      const aiRaster = it.aiRasterCoverDataUrl || (it.coverSource === 'ai' ? it.coverDataUrl : undefined);
      const aiSvg = repairBrokenSvgDataUri(it.aiSvgCoverDataUrl);
      const customCover = it.customCoverDataUrl;
      let activeMode: CoverMode = it.activeCoverMode || (customCover ? 'custom' : nativeCover ? 'native' : aiSvg ? 'ai-svg' : aiRaster ? 'ai-raster' : 'procedural');
      if (activeMode === 'procedural' && nativeCover && (mType === 'YT' || mType === 'PDF' || mType === 'EPUB')) {
        activeMode = 'native';
      }

      return {
        ...it,
        materialType: mType,
        description: deriveMaterialDescription({ ...it, materialType: mType }),
        nativeCoverDataUrl: nativeCover,
        customCoverDataUrl: customCover,
        aiSvgCoverDataUrl: aiSvg,
        aiRasterCoverDataUrl: aiRaster,
        activeCoverMode: activeMode,
        coverDataUrl:
          repairBrokenSvgDataUri(
          activeMode === 'custom'
            ? customCover
            : activeMode === 'native'
            ? nativeCover
            : activeMode === 'ai-svg'
            ? aiSvg
            : activeMode === 'ai-raster'
            ? aiRaster
            : it.coverDataUrl),
        notes: Array.isArray(it.notes) ? it.notes : [],
        sketchNotes: Array.isArray(it.sketchNotes) ? it.sketchNotes : [],
        shrutiNotes: Array.isArray(it.shrutiNotes) ? it.shrutiNotes : [],
        highlights: (it.highlights || []).map((h) => ({ ...h, style: h.style || 'highlight' })),
        blocks: (() => {
          const rawBlocks =
            it.blocks && it.blocks.length > 0
              ? it.blocks
              : (it.paragraphs || []).map((text) => ({ type: 'p' as const, text }));
          if (rawBlocks.length > 1 && rawBlocks[0].text) {
            const normA = rawBlocks[0].text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            const normB = (it.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            if (normB.length > 8 && normA === normB) return rawBlocks.slice(1);
          }
          return rawBlocks;
        })(),
      };
    });

  // Preserve explicitly created shelves/folders even when empty, and ensure every item tag has a folder record
  const now = new Date().toISOString();
  const folderMap = new Map((raw.folders || []).map((f) => [f.tag, f]));
  cleanedItems.forEach((it) => {
    it.tags.forEach((t) => {
      if (t && !folderMap.has(t)) {
        folderMap.set(t, { tag: t, pinned: false, usageCount: 1, lastActiveAt: it.lastOpenedAt || now });
      }
    });
  });

  const cleanedNodes = (raw.mandalaNodes || []).filter((n) => !LEGACY_DUMMY_NODE_IDS.has(n.id));
  const cleanedCards = (raw.manthanCards || []).filter((c) => !LEGACY_DUMMY_CARD_IDS.has(c.id));

  return {
    ...EMPTY_VAULT,
    ...raw,
    schemaVersion: 10,
    readerPrefs: {
      ...EMPTY_VAULT.readerPrefs,
      ...(raw.readerPrefs || {}),
      pdfViewMode: 'original',
      pdfFitMode: raw.readerPrefs?.pdfFitMode || 'fit-width',
      pdfAutoCrop: Boolean(raw.readerPrefs?.pdfAutoCrop),
      voiceEngine: raw.readerPrefs?.voiceEngine || 'device',
    },
    shelves: [{ id: 'all', name: 'Library' }],
    folders: Array.from(folderMap.values()),
    items: cleanedItems,
    bookmarks: Array.isArray(raw.bookmarks) ? raw.bookmarks : [],
    feeds: Array.isArray(raw.feeds) ? raw.feeds : [],
    deletedItemIds: raw.deletedItemIds && typeof raw.deletedItemIds === 'object' ? raw.deletedItemIds : {},
    deletedBookmarkIds: raw.deletedBookmarkIds && typeof raw.deletedBookmarkIds === 'object' ? raw.deletedBookmarkIds : {},
    deletedFeedIds: raw.deletedFeedIds && typeof raw.deletedFeedIds === 'object' ? raw.deletedFeedIds : {},
    teamVaults: Array.isArray(raw.teamVaults) ? raw.teamVaults : [],
    activeVaultFilter: typeof raw.activeVaultFilter === 'string' ? raw.activeVaultFilter : 'all',
    mandalaNodes: cleanedNodes,
    manthanCards: cleanedCards,
  };
}

export async function loadVault(): Promise<VaultState> {
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    const db = await openDb();
    const raw = await new Promise<VaultState | undefined>((resolve) => {
      const tx = db.transaction(STATE_STORE, 'readonly');
      const req = tx.objectStore(STATE_STORE).get(KEY);
      req.onsuccess = () => resolve(req.result as VaultState | undefined);
      req.onerror = () => resolve(undefined);
    });
    const migrated = migrateVault(raw);
    if (!raw || (raw.schemaVersion || 1) < 10) await saveVault(migrated);
    return migrated;
  } catch {
    return EMPTY_VAULT;
  }
}

export async function saveVault(state: VaultState): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STATE_STORE, 'readwrite');
      tx.objectStore(STATE_STORE).put({ ...state, schemaVersion: 10 }, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}

export async function saveFileBlob(itemId: string, blob: Blob): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite');
      tx.objectStore(BLOB_STORE).put(blob, itemId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}

export async function loadFileBlob(itemId: string): Promise<Blob | null> {
  try {
    const db = await openDb();
    return await new Promise<Blob | null>((resolve) => {
      const tx = db.transaction(BLOB_STORE, 'readonly');
      const req = tx.objectStore(BLOB_STORE).get(itemId);
      req.onsuccess = () => resolve((req.result as Blob) || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function deleteFileBlob(itemId: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite');
      tx.objectStore(BLOB_STORE).delete(itemId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}


export async function listLocalBlobIds(): Promise<Set<string>> {
  try {
    const db = await openDb();
    return await new Promise<Set<string>>((resolve) => {
      const tx = db.transaction(BLOB_STORE, 'readonly');
      const req = tx.objectStore(BLOB_STORE).getAllKeys();
      req.onsuccess = () => resolve(new Set((req.result || []).map((k) => String(k))));
      req.onerror = () => resolve(new Set());
    });
  } catch {
    return new Set();
  }
}


const PRIVATE_PROGRESS_KEY = 'sanchaya_private_progress_v1';

export interface PrivateReadingProgress {
  progress: number;
  lastPage?: number;
  totalPages?: number;
  lastBlockIndex?: number;
  lastScrollRatio?: number;
  lastReadAt?: string;
  lastReadDevice?: string;
}

export function loadPrivateProgressMap(): Record<string, PrivateReadingProgress> {
  try {
    const raw = window.localStorage.getItem(PRIVATE_PROGRESS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, PrivateReadingProgress>) : {};
  } catch {
    return {};
  }
}

export function savePrivateProgressEntry(itemId: string, entry: PrivateReadingProgress): void {
  try {
    const map = loadPrivateProgressMap();
    map[itemId] = entry;
    window.localStorage.setItem(PRIVATE_PROGRESS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}
