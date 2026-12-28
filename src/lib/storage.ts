import type { MaterialType, SanchayaItem, VaultState } from '../types/sanchaya';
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

export function deriveMaterialDescription(item: Partial<SanchayaItem>): string {
  if (item.description && item.description.trim().length > 4) return item.description.trim();
  const firstMeaningful = (item.paragraphs || []).find((p) => p && p.trim().length > 24);
  if (firstMeaningful) {
    const clean = firstMeaningful.replace(/\s+/g, ' ').trim();
    return clean.length > 115 ? `${clean.slice(0, 112).trim()}…` : clean;
  }
  return item.author || `${inferMaterialType(item)} material saved in Sanchaya`;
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

  const cleanedItems = (raw.items || [])
    .filter((it) => !LEGACY_DUMMY_ITEM_IDS.has(it.id))
    .map((it) => ({
      ...it,
      materialType: inferMaterialType(it),
      description: deriveMaterialDescription(it),
      coverSource: it.coverSource || (it.coverDataUrl ? 'native' : 'procedural'),
      blocks:
        it.blocks && it.blocks.length > 0
          ? it.blocks
          : (it.paragraphs || []).map((text) => ({ type: 'p' as const, text })),
    }));

  const usedTags = new Set<string>();
  const usedShelves = new Set<string>();
  cleanedItems.forEach((it) => {
    it.tags.forEach((t) => usedTags.add(t));
    usedShelves.add(it.shelfId);
  });

  const cleanedFolders = (raw.folders || []).filter((f) => usedTags.has(f.tag));
  const cleanedShelves = (raw.shelves || []).filter(
    (s) => s.id === 'all' || s.id === 'study' || usedShelves.has(s.id)
  );
  const cleanedNodes = (raw.mandalaNodes || []).filter((n) => !LEGACY_DUMMY_NODE_IDS.has(n.id));
  const cleanedCards = (raw.manthanCards || []).filter((c) => !LEGACY_DUMMY_CARD_IDS.has(c.id));

  return {
    ...EMPTY_VAULT,
    ...raw,
    schemaVersion: 4,
    readerPrefs: {
      ...EMPTY_VAULT.readerPrefs,
      ...(raw.readerPrefs || {}),
      pdfFitMode: raw.readerPrefs?.pdfFitMode || 'fit-width',
      pdfAutoCrop: Boolean(raw.readerPrefs?.pdfAutoCrop),
    },
    shelves: cleanedShelves.length > 0 ? cleanedShelves : EMPTY_VAULT.shelves,
    folders: cleanedFolders,
    items: cleanedItems,
    bookmarks: Array.isArray(raw.bookmarks) ? raw.bookmarks : [],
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
    if (!raw || (raw.schemaVersion || 1) < 4) await saveVault(migrated);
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
      tx.objectStore(STATE_STORE).put({ ...state, schemaVersion: 4 }, KEY);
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
