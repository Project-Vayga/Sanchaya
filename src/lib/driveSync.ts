import type {
  BookmarkItem,
  FolderMeta,
  HighlightItem,
  MandalaNode,
  ManthanCard,
  NoteItem,
  SanchayaItem,
  ShrutiVoiceNote,
  SketchNoteItem,
  SketchStroke,
  VaultState,
} from '../types/sanchaya';
import { listLocalBlobIds, loadFileBlob, saveFileBlob } from './storage';
import { DEFAULT_DRIVE_FOLDER_NAME } from './vaultSync';

const LIBRARY_FILENAME = 'sanchaya-library.json';
const FILES_SUBFOLDER_NAME = 'files';

function escapeDriveQuery(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function ensureDriveFolder(
  accessToken: string,
  folderName: string,
  parentId = 'root'
): Promise<string> {
  const escaped = escapeDriveQuery(folderName);
  const q = `trashed = false and mimeType = 'application/vnd.google-apps.folder' and name = '${escaped}' and '${parentId}' in parents`;
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (searchRes.status === 401) throw new Error('AUTH_EXPIRED');
  const searchData = (await searchRes.json().catch(() => ({}))) as { files?: Array<{ id: string }> };
  if (searchRes.ok && searchData.files?.[0]?.id) return searchData.files[0].id;

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId],
    }),
  });
  if (createRes.status === 401) throw new Error('AUTH_EXPIRED');
  const created = (await createRes.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
  if (!createRes.ok || !created.id) {
    throw new Error(created.error?.message || `Could not create Google Drive folder "${folderName}".`);
  }
  return created.id;
}

async function findFileInFolder(
  accessToken: string,
  folderId: string,
  fileName: string
): Promise<{ id: string; modifiedTime?: string } | null> {
  const escaped = escapeDriveQuery(fileName);
  const q = `trashed = false and name = '${escaped}' and '${folderId}' in parents`;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,modifiedTime)&orderBy=modifiedTime desc&pageSize=1`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  if (!res.ok) return null;
  const data = (await res.json().catch(() => ({}))) as { files?: Array<{ id: string; modifiedTime?: string }> };
  return data.files?.[0] || null;
}

async function createEmptyDriveFile(
  accessToken: string,
  folderId: string,
  fileName: string,
  mimeType: string
): Promise<string> {
  const res = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify({
      name: fileName,
      mimeType,
      parents: [folderId],
    }),
  });
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  const raw = await res.text().catch(() => '');
  let parsed: { id?: string; error?: { message?: string } } = {};
  try { parsed = JSON.parse(raw); } catch {}
  if (!res.ok || !parsed.id) {
    throw new Error(parsed.error?.message || `Drive file create failed for ${fileName} (HTTP ${res.status}).`);
  }
  return parsed.id;
}

/**
 * Clean 2-step Drive API v3 `uploadType=media` upload (works reliably in Chrome, Safari & Android WebView
 * without multipart boundary or Blob serialization issues).
 */
export async function uploadDriveMedia(params: {
  accessToken: string;
  fileId?: string;
  folderId: string;
  fileName: string;
  body: string | Blob;
  mimeType: string;
}): Promise<string> {
  const uploadToId = async (targetId: string) => {
    const res = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(targetId)}?uploadType=media&fields=id`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          'Content-Type': params.mimeType,
        },
        body: params.body,
      }
    );
    if (res.status === 401) throw new Error('AUTH_EXPIRED');
    const raw = await res.text().catch(() => '');
    let parsed: { id?: string; error?: { message?: string } } = {};
    try { parsed = JSON.parse(raw); } catch {}
    return { ok: res.ok, status: res.status, id: parsed.id, errMsg: parsed.error?.message || raw.slice(0, 140) };
  };

  if (params.fileId) {
    const firstTry = await uploadToId(params.fileId);
    if (firstTry.ok && firstTry.id) return firstTry.id;
    // If existing file isn't writable under drive.file (403/404), create a fresh writable copy in the folder
    if (firstTry.status !== 403 && firstTry.status !== 404) {
      throw new Error(firstTry.errMsg || `Drive upload failed for ${params.fileName} (HTTP ${firstTry.status}).`);
    }
  }

  const newId = await createEmptyDriveFile(params.accessToken, params.folderId, params.fileName, params.mimeType);
  const secondTry = await uploadToId(newId);
  if (!secondTry.ok || !secondTry.id) {
    throw new Error(secondTry.errMsg || `Drive upload failed for ${params.fileName} (HTTP ${secondTry.status}).`);
  }
  return secondTry.id;
}

export async function downloadDriveFileText(accessToken: string, fileId: string): Promise<string> {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  if (!res.ok) throw new Error(`Could not download library from Google Drive (HTTP ${res.status}).`);
  return await res.text();
}

export async function downloadDriveFileBlob(accessToken: string, fileId: string): Promise<Blob> {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  if (!res.ok) throw new Error(`Could not download file from Google Drive (HTTP ${res.status}).`);
  return await res.blob();
}

function unionById<T extends { id: string }>(a: T[] = [], b: T[] = []): T[] {
  const map = new Map<string, T>();
  for (const x of a) map.set(x.id, x);
  for (const x of b) {
    if (!map.has(x.id)) map.set(x.id, x);
  }
  return Array.from(map.values());
}

function newestIso(a?: string, b?: string): string {
  if (!a) return b || '';
  if (!b) return a;
  return a >= b ? a : b;
}

function mergeTwoItems(local: SanchayaItem, remote: SanchayaItem, hasLocalBinary: boolean): SanchayaItem {
  // Strictly decouple content/formatting edits (contentUpdatedAt) from simply opening a file (lastOpenedAt)!
  const localContentTs = local.contentUpdatedAt || local.updatedAt || '';
  const remoteContentTs = remote.contentUpdatedAt || remote.updatedAt || '';
  let primary: SanchayaItem;
  if (localContentTs || remoteContentTs) {
    primary = localContentTs >= remoteContentTs ? local : remote;
  } else {
    // If neither has an explicit edit timestamp yet, prefer whichever has richer formatted headings/tables
    const localRich = (local.blocks || []).filter((b) => b.type !== 'p').length;
    const remoteRich = (remote.blocks || []).filter((b) => b.type !== 'p').length;
    primary = remoteRich > localRich ? remote : local;
  }
  const secondary = primary === local ? remote : local;

  const mergedHighlights = unionById<HighlightItem>(primary.highlights, secondary.highlights);
  const mergedNotes = unionById<NoteItem>(primary.notes, secondary.notes);
  const mergedSketchNotes = unionById<SketchNoteItem>(primary.sketchNotes, secondary.sketchNotes);
  const mergedShrutiNotes = unionById<ShrutiVoiceNote>(primary.shrutiNotes, secondary.shrutiNotes);
  const mergedSketches = unionById<SketchStroke>(primary.sketches, secondary.sketches);

  const driveFileId = local.driveFileId || remote.driveFileId;
  const isHeavyBinary = Boolean(primary.hasLocalBlob || secondary.hasLocalBlob || driveFileId);
  const storage: SanchayaItem['storage'] = isHeavyBinary
    ? hasLocalBinary
      ? 'local'
      : 'cloud-only'
    : 'local';

  const latestOpened = newestIso(local.lastOpenedAt, remote.lastOpenedAt);
  const latestRead = newestIso(local.lastReadAt || local.lastOpenedAt, remote.lastReadAt || remote.lastOpenedAt);
  const latestContentEdit = newestIso(localContentTs, remoteContentTs);
  const localReadTs = local.lastReadAt || local.lastOpenedAt || '';
  const remoteReadTs = remote.lastReadAt || remote.lastOpenedAt || '';
  const useLocalProgress = localReadTs >= remoteReadTs;
  const progressWinner = useLocalProgress ? local : remote;

  const localOvTs = local.overridesUpdatedAt || '';
  const remoteOvTs = remote.overridesUpdatedAt || '';
  const latestOvTs = newestIso(localOvTs, remoteOvTs);
  const localHasOv = Boolean(local.readerOverrides && Object.keys(local.readerOverrides).length > 0);
  const remoteHasOv = Boolean(remote.readerOverrides && Object.keys(remote.readerOverrides).length > 0);
  let mergedOverrides: SanchayaItem['readerOverrides'];
  if (localOvTs && remoteOvTs) {
    mergedOverrides = localOvTs >= remoteOvTs ? local.readerOverrides : remote.readerOverrides;
  } else if (localOvTs) {
    // Only let local win if it actually holds overrides or an explicit reset ({}), not uninitialized undefined
    mergedOverrides = local.readerOverrides !== undefined ? local.readerOverrides : remote.readerOverrides;
  } else if (remoteOvTs) {
    mergedOverrides = remote.readerOverrides !== undefined ? remote.readerOverrides : local.readerOverrides;
  } else if (localHasOv && remoteHasOv) {
    mergedOverrides = { ...(remote.readerOverrides || {}), ...(local.readerOverrides || {}) };
  } else {
    mergedOverrides = localHasOv ? local.readerOverrides : remoteHasOv ? remote.readerOverrides : undefined;
  }

  return {
    ...secondary,
    ...primary,
    driveFileId,
    hasLocalBlob: isHeavyBinary,
    storage,
    lastOpenedAt: latestOpened,
    lastReadAt: latestRead || undefined,
    contentUpdatedAt: latestContentEdit || undefined,
    updatedAt: latestContentEdit || latestOpened,
    readerOverrides: mergedOverrides,
    overridesUpdatedAt: latestOvTs || undefined,
    progress: progressWinner.progress,
    lastPage: progressWinner.lastPage,
    lastBlockIndex: progressWinner.lastBlockIndex,
    lastScrollRatio: progressWinner.lastScrollRatio,
    totalPages: progressWinner.totalPages || primary.totalPages || secondary.totalPages,
    nativeCoverDataUrl: primary.nativeCoverDataUrl || secondary.nativeCoverDataUrl,
    aiSvgCoverDataUrl: primary.aiSvgCoverDataUrl || secondary.aiSvgCoverDataUrl,
    aiRasterCoverDataUrl: primary.aiRasterCoverDataUrl || secondary.aiRasterCoverDataUrl,
    coverDataUrl: primary.coverDataUrl || secondary.coverDataUrl,
    summary:
      primary.summary && secondary.summary
        ? (primary.summary.generatedAt || '') >= (secondary.summary.generatedAt || '')
          ? primary.summary
          : secondary.summary
        : primary.summary || secondary.summary,
    highlights: mergedHighlights,
    notes: mergedNotes,
    sketchNotes: mergedSketchNotes,
    shrutiNotes: mergedShrutiNotes,
    sketches: mergedSketches,
  };
}

export function mergeVaultStates(
  local: VaultState,
  remote: Partial<VaultState> | null,
  localBlobIds: Set<string>
): VaultState {
  if (!remote) return local;

  // 1. Merge delete tombstones (so deletions propagate cleanly across devices)
  const deletedItems: Record<string, string> = {
    ...(remote.deletedItemIds || {}),
    ...(local.deletedItemIds || {}),
  };
  const deletedBookmarks: Record<string, string> = {
    ...(remote.deletedBookmarkIds || {}),
    ...(local.deletedBookmarkIds || {}),
  };

  // 2. Merge items by ID
  const itemMap = new Map<string, SanchayaItem>();
  for (const it of local.items) {
    if (!deletedItems[it.id]) itemMap.set(it.id, it);
  }
  for (const rIt of remote.items || []) {
    if (deletedItems[rIt.id]) continue;
    const existing = itemMap.get(rIt.id);
    const hasLocalBin = localBlobIds.has(rIt.id);
    if (existing) {
      itemMap.set(rIt.id, mergeTwoItems(existing, rIt, hasLocalBin));
    } else {
      const isHeavyBinary = Boolean(rIt.hasLocalBlob || rIt.driveFileId);
      itemMap.set(rIt.id, {
        ...rIt,
        storage: isHeavyBinary ? (hasLocalBin ? 'local' : 'cloud-only') : 'local',
      });
    }
  }
  const mergedItems = Array.from(itemMap.values()).sort((a, b) =>
    (b.lastOpenedAt || '').localeCompare(a.lastOpenedAt || '')
  );

  // 3. Merge bookmarks by ID
  const bmMap = new Map<string, BookmarkItem>();
  for (const bm of local.bookmarks || []) {
    if (!deletedBookmarks[bm.id]) bmMap.set(bm.id, bm);
  }
  for (const rBm of remote.bookmarks || []) {
    if (!deletedBookmarks[rBm.id] && !bmMap.has(rBm.id)) {
      bmMap.set(rBm.id, rBm);
    }
  }
  const mergedBookmarks = Array.from(bmMap.values()).sort((a, b) =>
    (b.createdAt || '').localeCompare(a.createdAt || '')
  );

  // 4. Merge Shelf folders by tag
  const folderMap = new Map<string, FolderMeta>();
  for (const f of local.folders || []) folderMap.set(f.tag, f);
  for (const rf of remote.folders || []) {
    const ex = folderMap.get(rf.tag);
    if (!ex) {
      folderMap.set(rf.tag, rf);
    } else {
      folderMap.set(rf.tag, {
        ...ex,
        pinned: ex.pinned || rf.pinned,
        usageCount: Math.max(ex.usageCount, rf.usageCount),
        lastActiveAt: newestIso(ex.lastActiveAt, rf.lastActiveAt),
        customCoverDataUrl: ex.customCoverDataUrl || rf.customCoverDataUrl,
        coverSource: ex.customCoverDataUrl ? ex.coverSource : rf.coverSource,
      });
    }
  }
  // Ensure every item tag has a Shelf record
  const now = new Date().toISOString();
  for (const it of mergedItems) {
    for (const tag of it.tags) {
      if (tag && !folderMap.has(tag)) {
        folderMap.set(tag, { tag, pinned: false, usageCount: 1, lastActiveAt: it.lastOpenedAt || now });
      }
    }
  }

  // 5. Merge Mandala nodes & Manthan cards
  const mergedNodes = unionById<MandalaNode>(local.mandalaNodes, remote.mandalaNodes);
  const mergedCards = unionById<ManthanCard>(local.manthanCards, remote.manthanCards);

  const localPrefsTs = local.readerPrefsUpdatedAt || '';
  const remotePrefsTs = remote.readerPrefsUpdatedAt || '';
  // Accept cloud readerPrefs if cloud is newer OR if this device hasn't explicitly customized its defaults yet!
  const useRemotePrefs =
    Boolean(remote.readerPrefs) &&
    (remotePrefsTs > localPrefsTs || (!localPrefsTs && Boolean(remote.readerPrefs)));

  return {
    ...local,
    schemaVersion: 10,
    readerPrefs: useRemotePrefs && remote.readerPrefs ? { ...local.readerPrefs, ...remote.readerPrefs } : local.readerPrefs,
    readerPrefsUpdatedAt: newestIso(localPrefsTs, remotePrefsTs) || undefined,
    folders: Array.from(folderMap.values()),
    items: mergedItems,
    bookmarks: mergedBookmarks,
    deletedItemIds: deletedItems,
    deletedBookmarkIds: deletedBookmarks,
    mandalaNodes: mergedNodes,
    manthanCards: mergedCards,
  };
}

export interface DriveSyncResult {
  mergedVault: VaultState;
  uploadedBlobs: number;
  pulledNewItems: number;
  pulledNewBookmarks: number;
  folderName: string;
}

export async function syncVaultWithGoogleDrive(params: {
  accessToken: string;
  localVault: VaultState;
  googleEmail?: string;
  onProgress?: (msg: string) => void;
}): Promise<DriveSyncResult> {
  const { accessToken, localVault, googleEmail, onProgress } = params;
  const folderName = (localVault.vaultConfig.driveFolderName || DEFAULT_DRIVE_FOLDER_NAME).trim() || DEFAULT_DRIVE_FOLDER_NAME;

  onProgress?.(`Locating My Drive/${folderName}/…`);
  const folderId =
    localVault.vaultConfig.driveFolderId || (await ensureDriveFolder(accessToken, folderName, 'root'));
  const filesFolderId =
    localVault.vaultConfig.driveFilesFolderId || (await ensureDriveFolder(accessToken, FILES_SUBFOLDER_NAME, folderId));

  // 1. Pull remote sanchaya-library.json if it exists
  onProgress?.('Checking cloud library…');
  let remoteVault: Partial<VaultState> | null = null;
  let libraryFileId = localVault.vaultConfig.driveLibraryFileId;

  if (!libraryFileId) {
    const found = await findFileInFolder(accessToken, folderId, LIBRARY_FILENAME);
    if (found?.id) libraryFileId = found.id;
  }

  if (libraryFileId) {
    try {
      const txt = await downloadDriveFileText(accessToken, libraryFileId);
      remoteVault = JSON.parse(txt) as Partial<VaultState>;
    } catch (err) {
      if (err instanceof Error && err.message === 'AUTH_EXPIRED') throw err;
      // File may have been moved/deleted in Drive; search fresh
      const refound = await findFileInFolder(accessToken, folderId, LIBRARY_FILENAME);
      if (refound?.id) {
        libraryFileId = refound.id;
        const txt = await downloadDriveFileText(accessToken, libraryFileId);
        remoteVault = JSON.parse(txt) as Partial<VaultState>;
      } else {
        libraryFileId = undefined;
      }
    }
  }

  // 2. Upload any local heavy binary blobs (PDF, EPUB, DOCX, ZIP, MP4) not yet in Drive
  const localBlobIds = await listLocalBlobIds();
  let uploadedBlobs = 0;
  const localItemsWithDriveIds: SanchayaItem[] = [];

  for (const it of localVault.items) {
    if (it.hasLocalBlob && !it.driveFileId && localBlobIds.has(it.id)) {
      const binBlob = await loadFileBlob(it.id);
      if (binBlob) {
        const safeName = (it.sourceFileName || `${it.id}.${it.materialType.toLowerCase()}`).replace(/[^a-zA-Z0-9._-]+/g, '_');
        const driveName = `${it.id}__${safeName}`;
        onProgress?.(`Uploading ${it.sourceFileName || it.title}…`);
        const existingRemote = await findFileInFolder(accessToken, filesFolderId, driveName);
        const uploadedId =
          existingRemote?.id ||
          (await uploadDriveMedia({
            accessToken,
            folderId: filesFolderId,
            fileName: driveName,
            body: binBlob,
            mimeType: binBlob.type || it.mimeType || 'application/octet-stream',
          }));
        uploadedBlobs++;
        localItemsWithDriveIds.push({ ...it, driveFileId: uploadedId });
        continue;
      }
    }
    localItemsWithDriveIds.push(it);
  }

  const localPrepped: VaultState = {
    ...localVault,
    items: localItemsWithDriveIds,
  };

  // 3. Smart multi-device merge
  const prevItemIds = new Set(localVault.items.map((i) => i.id));
  const prevBmIds = new Set(localVault.bookmarks.map((b) => b.id));
  const merged = mergeVaultStates(localPrepped, remoteVault, localBlobIds);
  const pulledNewItems = merged.items.filter((i) => !prevItemIds.has(i.id)).length;
  const pulledNewBookmarks = merged.bookmarks.filter((b) => !prevBmIds.has(b.id)).length;

  const syncedAt = new Date().toISOString();
  const nextConfig = {
    ...merged.vaultConfig,
    provider: 'google' as const,
    vaultPath: `My Drive/${folderName}/`,
    driveFolderName: folderName,
    driveFolderId: folderId,
    driveFilesFolderId: filesFolderId,
    driveLibraryFileId: libraryFileId,
    googleEmail: googleEmail || merged.vaultConfig.googleEmail,
    lastSyncedAt: syncedAt,
  };

  const finalVault: VaultState = { ...merged, vaultConfig: nextConfig };

  // 4. Push merged library index JSON to Drive (strip device-specific storage flags so each device resolves its own local cache)
  onProgress?.('Saving merged library to Google Drive…');
  const cloudPayload = {
    schemaVersion: finalVault.schemaVersion,
    syncedAt,
    readerPrefs: finalVault.readerPrefs,
    readerPrefsUpdatedAt: finalVault.readerPrefsUpdatedAt,
    shelves: finalVault.shelves,
    folders: finalVault.folders,
    items: finalVault.items,
    bookmarks: finalVault.bookmarks,
    deletedItemIds: finalVault.deletedItemIds || {},
    deletedBookmarkIds: finalVault.deletedBookmarkIds || {},
    mandalaNodes: finalVault.mandalaNodes,
    manthanCards: finalVault.manthanCards,
  };

  const savedLibraryFileId = await uploadDriveMedia({
    accessToken,
    fileId: libraryFileId,
    folderId,
    fileName: LIBRARY_FILENAME,
    body: JSON.stringify(cloudPayload),
    mimeType: 'application/json; charset=UTF-8',
  });

  finalVault.vaultConfig.driveLibraryFileId = savedLibraryFileId;

  return {
    mergedVault: finalVault,
    uploadedBlobs,
    pulledNewItems,
    pulledNewBookmarks,
    folderName,
  };
}

export async function downloadCloudItemBlob(
  accessToken: string,
  item: SanchayaItem
): Promise<boolean> {
  if (!item.driveFileId) return false;
  const blob = await downloadDriveFileBlob(accessToken, item.driveFileId);
  await saveFileBlob(item.id, blob);
  return true;
}

export function exportLocalBackupJson(vault: VaultState): void {
  const payload = {
    format: 'sanchaya-backup',
    version: '1.0',
    exportedAt: new Date().toISOString(),
    vault: {
      schemaVersion: vault.schemaVersion,
      shelves: vault.shelves,
      folders: vault.folders,
      items: vault.items,
      bookmarks: vault.bookmarks,
      deletedItemIds: vault.deletedItemIds || {},
      deletedBookmarkIds: vault.deletedBookmarkIds || {},
      mandalaNodes: vault.mandalaNodes,
      manthanCards: vault.manthanCards,
    },
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `sanchaya-backup-${new Date().toISOString().slice(0, 10)}.sanchaya-backup.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function parseLocalBackupJson(rawText: string): Partial<VaultState> {
  const parsed = JSON.parse(rawText) as { format?: string; vault?: Partial<VaultState> } & Partial<VaultState>;
  if (parsed.format === 'sanchaya-backup' && parsed.vault) return parsed.vault;
  if (Array.isArray(parsed.items)) return parsed;
  throw new Error('File is not a valid Sanchaya backup JSON.');
}
