import type {
  BlogFeedSubscription,
  BookmarkItem,
  FolderMeta,
  HighlightItem,
  MandalaNode,
  ManthanCard,
  NoteItem,
  PageBookmark,
  SanchayaItem,
  ShrutiVoiceNote,
  SketchNoteItem,
  SketchStroke,
  TeamVaultConnection,
  VaultState,
} from '../types/sanchaya';
import { listLocalBlobIds, loadFileBlob, loadPrivateProgressMap, saveFileBlob } from './storage';
import { DEFAULT_DRIVE_FOLDER_NAME } from './vaultSync';
import { shareFileOutward } from './nativeBridge';

const LIBRARY_FILENAME = 'sanchaya-library.json';
const FILES_SUBFOLDER_NAME = 'files';

function escapeDriveQuery(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function parseIsoMs(iso?: string | null): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export async function ensureDriveFolder(
  accessToken: string,
  folderName: string,
  parentId = 'root'
): Promise<string> {
  const escaped = escapeDriveQuery(folderName);
  const q = `trashed = false and mimeType = 'application/vnd.google-apps.folder' and name = '${escaped}' and '${parentId}' in parents`;
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (searchRes.status === 401) throw new Error('AUTH_EXPIRED');
  const searchData = (await searchRes.json().catch(() => ({}))) as { files?: Array<{ id: string }> };
  if (searchRes.ok && searchData.files?.[0]?.id) return searchData.files[0].id;

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name&supportsAllDrives=true', {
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
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,modifiedTime)&orderBy=modifiedTime desc&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  if (!res.ok) return null;
  const data = (await res.json().catch(() => ({}))) as { files?: Array<{ id: string; modifiedTime?: string }> };
  return data.files?.[0] || null;
}

async function getDriveFileMetadata(
  accessToken: string,
  fileId: string
): Promise<{ id: string; modifiedTime?: string; trashed?: boolean } | null> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,modifiedTime,trashed`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  if (!res.ok) return null;
  const data = (await res.json().catch(() => null)) as { id?: string; modifiedTime?: string; trashed?: boolean } | null;
  if (!data?.id || data.trashed) return null;
  return { id: data.id, modifiedTime: data.modifiedTime, trashed: data.trashed };
}

async function createEmptyDriveFile(
  accessToken: string,
  folderId: string,
  fileName: string,
  mimeType: string
): Promise<string> {
  const res = await fetch('https://www.googleapis.com/drive/v3/files?fields=id&supportsAllDrives=true', {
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
 * Clean 2-step Drive API v3 `uploadType=media` upload returning both file id & server modifiedTime.
 */
export async function uploadDriveMedia(params: {
  accessToken: string;
  fileId?: string;
  folderId: string;
  fileName: string;
  body: string | Blob;
  mimeType: string;
}): Promise<{ id: string; modifiedTime?: string }> {
  const uploadToId = async (targetId: string) => {
    const res = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(targetId)}?uploadType=media&fields=id,modifiedTime`,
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
    let parsed: { id?: string; modifiedTime?: string; error?: { message?: string } } = {};
    try { parsed = JSON.parse(raw); } catch {}
    return {
      ok: res.ok,
      status: res.status,
      id: parsed.id,
      modifiedTime: parsed.modifiedTime,
      errMsg: parsed.error?.message || raw.slice(0, 140),
    };
  };

  if (params.fileId) {
    const firstTry = await uploadToId(params.fileId);
    if (firstTry.ok && firstTry.id) {
      return { id: firstTry.id, modifiedTime: firstTry.modifiedTime };
    }
    if (firstTry.status !== 403 && firstTry.status !== 404) {
      throw new Error(firstTry.errMsg || `Drive upload failed for ${params.fileName} (HTTP ${firstTry.status}).`);
    }
  }

  const newId = await createEmptyDriveFile(params.accessToken, params.folderId, params.fileName, params.mimeType);
  const secondTry = await uploadToId(newId);
  if (!secondTry.ok || !secondTry.id) {
    throw new Error(secondTry.errMsg || `Drive upload failed for ${params.fileName} (HTTP ${secondTry.status}).`);
  }
  return { id: secondTry.id, modifiedTime: secondTry.modifiedTime };
}

export async function downloadDriveFileText(accessToken: string, fileId: string): Promise<string> {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  if (!res.ok) throw new Error(`Could not download library from Google Drive (HTTP ${res.status}).`);
  return await res.text();
}

export async function downloadDriveFileBlob(accessToken: string, fileId: string): Promise<Blob> {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  if (!res.ok) throw new Error(`Could not download file from Google Drive (HTTP ${res.status}).`);
  return await res.blob();
}

function newestIso(a?: string, b?: string): string {
  if (!a) return b || '';
  if (!b) return a;
  return a >= b ? a : b;
}

function unionById<T extends { id: string }>(primary: T[] | undefined, secondary: T[] | undefined): T[] {
  const map = new Map<string, T>();
  for (const item of secondary || []) map.set(item.id, item);
  for (const item of primary || []) map.set(item.id, item);
  return Array.from(map.values());
}

/**
 * Checks whether a remote article on Google Drive has any strictly newer timestamp than the local copy.
 */
export function isRemoteItemNewerThanLocal(local: SanchayaItem, remote: SanchayaItem): boolean {
  const localContentMs = parseIsoMs(local.contentUpdatedAt || local.updatedAt);
  const remoteContentMs = parseIsoMs(remote.contentUpdatedAt || remote.updatedAt);
  if (remoteContentMs > localContentMs + 1000) return true;

  const localOvMs = parseIsoMs(local.overridesUpdatedAt);
  const remoteOvMs = parseIsoMs(remote.overridesUpdatedAt);
  if (remoteOvMs > localOvMs + 1000) return true;

  const localReadMs = parseIsoMs(local.lastReadAt || local.lastOpenedAt);
  const remoteReadMs = parseIsoMs(remote.lastReadAt || remote.lastOpenedAt);
  if (remoteReadMs > localReadMs + 1000) return true;

  const localSumMs = parseIsoMs(local.summary?.generatedAt);
  const remoteSumMs = parseIsoMs(remote.summary?.generatedAt);
  if (remoteSumMs > localSumMs + 1000) return true;

  // Check if remote has annotations (highlights, notes, sketches, Shruti) not yet on this device
  const localHlIds = new Set((local.highlights || []).map((x) => x.id));
  if ((remote.highlights || []).some((x) => !localHlIds.has(x.id))) return true;
  const localNoteIds = new Set((local.notes || []).map((x) => x.id));
  if ((remote.notes || []).some((x) => !localNoteIds.has(x.id))) return true;
  const localShrIds = new Set((local.shrutiNotes || []).map((x) => x.id));
  if ((remote.shrutiNotes || []).some((x) => !localShrIds.has(x.id))) return true;
  const localSkIds = new Set((local.sketchNotes || []).map((x) => x.id));
  if ((remote.sketchNotes || []).some((x) => !localSkIds.has(x.id))) return true;

  return false;
}

export interface StaleCloudReport {
  remoteModifiedTime: string;
  newerItemCount: number;
  newerItemTitles: string[];
  newerBookmarkCount: number;
  prefsChanged: boolean;
}

export function detectRemoteNewerChanges(
  local: VaultState,
  remote: Partial<VaultState> | null
): Omit<StaleCloudReport, 'remoteModifiedTime'> {
  if (!remote) {
    return { newerItemCount: 0, newerItemTitles: [], newerBookmarkCount: 0, prefsChanged: false };
  }
  const deletedItems: Record<string, string> = {
    ...(remote.deletedItemIds || {}),
    ...(local.deletedItemIds || {}),
  };
  const deletedBookmarks: Record<string, string> = {
    ...(remote.deletedBookmarkIds || {}),
    ...(local.deletedBookmarkIds || {}),
  };

  const localMap = new Map(local.items.map((it) => [it.id, it]));
  const newerTitles: string[] = [];
  let newerItemCount = 0;

  for (const rIt of remote.items || []) {
    if (deletedItems[rIt.id]) continue;
    const lIt = localMap.get(rIt.id);
    if (!lIt || isRemoteItemNewerThanLocal(lIt, rIt)) {
      newerItemCount++;
      if (newerTitles.length < 3) newerTitles.push(rIt.title);
    }
  }

  const localBmIds = new Set((local.bookmarks || []).map((b) => b.id));
  let newerBookmarkCount = 0;
  for (const rBm of remote.bookmarks || []) {
    if (!deletedBookmarks[rBm.id] && !localBmIds.has(rBm.id)) {
      newerBookmarkCount++;
    }
  }

  const localPrefsMs = parseIsoMs(local.readerPrefsUpdatedAt);
  const remotePrefsMs = parseIsoMs(remote.readerPrefsUpdatedAt);
  const localKoshMs = parseIsoMs(local.koshPrefsUpdatedAt);
  const remoteKoshMs = parseIsoMs(remote.koshPrefsUpdatedAt);
  const localPresetMs = parseIsoMs(local.formatPresetsUpdatedAt);
  const remotePresetMs = parseIsoMs(remote.formatPresetsUpdatedAt);
  const prefsChanged =
    (Boolean(remote.readerPrefs) && remotePrefsMs > localPrefsMs + 1000) ||
    (Boolean(remote.koshProcessBindings) && remoteKoshMs > localKoshMs + 1000) ||
    (Boolean(remote.formatPresets) && remotePresetMs > localPresetMs + 1000);

  return {
    newerItemCount,
    newerItemTitles: newerTitles,
    newerBookmarkCount,
    prefsChanged,
  };
}

/**
 * Timestamp-strict article merge: ONLY pulls fields from remote where remote's timestamp is strictly LATER than local.
 */
function mergeTwoItems(local: SanchayaItem, remote: SanchayaItem, hasLocalBinary: boolean): SanchayaItem {
  const localContentTs = local.contentUpdatedAt || local.updatedAt || '';
  const remoteContentTs = remote.contentUpdatedAt || remote.updatedAt || '';
  let primary: SanchayaItem;
  if (localContentTs || remoteContentTs) {
    primary = parseIsoMs(remoteContentTs) > parseIsoMs(localContentTs) ? remote : local;
  } else {
    const localRich = (local.blocks || []).filter((b) => b.type !== 'p').length;
    const remoteRich = (remote.blocks || []).filter((b) => b.type !== 'p').length;
    primary = remoteRich > localRich ? remote : local;
  }
  const secondary = primary === local ? remote : local;

  const mergedHighlights = unionById<HighlightItem>(primary.highlights, secondary.highlights);
  const mergedPageBookmarks = unionById<PageBookmark>(primary.pageBookmarks, secondary.pageBookmarks);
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
  const localReadMs = parseIsoMs(local.lastReadAt || local.lastOpenedAt);
  const remoteReadMs = parseIsoMs(remote.lastReadAt || remote.lastOpenedAt);
  const progressWinner = remoteReadMs > localReadMs ? remote : local;

  const localOvTs = local.overridesUpdatedAt || '';
  const remoteOvTs = remote.overridesUpdatedAt || '';
  const latestOvTs = newestIso(localOvTs, remoteOvTs);
  const localHasOv = Boolean(local.readerOverrides && Object.keys(local.readerOverrides).length > 0);
  const remoteHasOv = Boolean(remote.readerOverrides && Object.keys(remote.readerOverrides).length > 0);
  let mergedOverrides: SanchayaItem['readerOverrides'];
  if (localOvTs && remoteOvTs) {
    mergedOverrides = parseIsoMs(remoteOvTs) > parseIsoMs(localOvTs) ? remote.readerOverrides : local.readerOverrides;
  } else if (localOvTs) {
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
    lastReadDevice: progressWinner.lastReadDevice || primary.lastReadDevice || secondary.lastReadDevice,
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
    customCoverDataUrl: primary.customCoverDataUrl || secondary.customCoverDataUrl,
    aiSvgCoverDataUrl: primary.aiSvgCoverDataUrl || secondary.aiSvgCoverDataUrl,
    aiRasterCoverDataUrl: primary.aiRasterCoverDataUrl || secondary.aiRasterCoverDataUrl,
    coverDataUrl: primary.coverDataUrl || secondary.coverDataUrl,
    summary:
      primary.summary && secondary.summary
        ? parseIsoMs(remote.summary?.generatedAt) > parseIsoMs(local.summary?.generatedAt)
          ? remote.summary
          : local.summary
        : primary.summary || secondary.summary,
    highlights: mergedHighlights,
    pageBookmarks: mergedPageBookmarks,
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

  const deletedItems: Record<string, string> = {
    ...(remote.deletedItemIds || {}),
    ...(local.deletedItemIds || {}),
  };
  const deletedBookmarks: Record<string, string> = {
    ...(remote.deletedBookmarkIds || {}),
    ...(local.deletedBookmarkIds || {}),
  };
  const deletedFeeds: Record<string, string> = {
    ...(remote.deletedFeedIds || {}),
    ...(local.deletedFeedIds || {}),
  };

  // Merge items by ID — strictly preserving local when local timestamp >= remote timestamp
  const itemMap = new Map<string, SanchayaItem>();
  for (const it of local.items) {
    if (!deletedItems[it.id]) itemMap.set(it.id, it);
  }
  for (const rIt of remote.items || []) {
    if (deletedItems[rIt.id]) continue;
    const existing = itemMap.get(rIt.id);
    const hasLocalBin = localBlobIds.has(rIt.id);
    if (existing) {
      if (isRemoteItemNewerThanLocal(existing, rIt)) {
        itemMap.set(rIt.id, mergeTwoItems(existing, rIt, hasLocalBin));
      } else if (!existing.driveFileId && rIt.driveFileId) {
        itemMap.set(rIt.id, { ...existing, driveFileId: rIt.driveFileId });
      }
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

  const feedMap = new Map<string, BlogFeedSubscription>();
  for (const fd of local.feeds || []) {
    if (!deletedFeeds[fd.id]) feedMap.set(fd.id, fd);
  }
  for (const rFd of remote.feeds || []) {
    if (deletedFeeds[rFd.id]) continue;
    const ex = feedMap.get(rFd.id);
    if (!ex) {
      feedMap.set(rFd.id, rFd);
    } else {
      const mergedSeen = Array.from(new Set([...(ex.seenGuids || []), ...(rFd.seenGuids || [])])).slice(-200);
      const useRemote = parseIsoMs(rFd.lastCheckedAt) > parseIsoMs(ex.lastCheckedAt);
      feedMap.set(rFd.id, {
        ...(useRemote ? rFd : ex),
        targetShelf: ex.targetShelf || rFd.targetShelf,
        seenGuids: mergedSeen,
        lastCheckedAt: newestIso(ex.lastCheckedAt, rFd.lastCheckedAt) || undefined,
      });
    }
  }
  const mergedFeeds = Array.from(feedMap.values()).sort((a, b) =>
    (b.createdAt || '').localeCompare(a.createdAt || '')
  );

  const folderMap = new Map<string, FolderMeta>();
  for (const f of local.folders || []) folderMap.set(f.tag, f);
  for (const rf of remote.folders || []) {
    const ex = folderMap.get(rf.tag);
    if (!ex) {
      folderMap.set(rf.tag, rf);
    } else {
      const exCovMs = parseIsoMs(ex.coverUpdatedAt);
      const rfCovMs = parseIsoMs(rf.coverUpdatedAt);
      const useRemoteCover = rfCovMs > exCovMs || (!ex.customCoverDataUrl && !ex.emblemId && Boolean(rf.customCoverDataUrl || rf.emblemId));
      folderMap.set(rf.tag, {
        ...ex,
        pinned: ex.pinned || rf.pinned,
        usageCount: Math.max(ex.usageCount, rf.usageCount),
        lastActiveAt: newestIso(ex.lastActiveAt, rf.lastActiveAt),
        emblemId: useRemoteCover ? rf.emblemId : ex.emblemId,
        customCoverDataUrl: useRemoteCover ? rf.customCoverDataUrl : ex.customCoverDataUrl,
        coverSource: useRemoteCover ? rf.coverSource : ex.coverSource,
        coverCreditName: useRemoteCover ? rf.coverCreditName : ex.coverCreditName,
        coverCreditUrl: useRemoteCover ? rf.coverCreditUrl : ex.coverCreditUrl,
        coverUpdatedAt: newestIso(ex.coverUpdatedAt, rf.coverUpdatedAt) || undefined,
      });
    }
  }
  const now = new Date().toISOString();
  for (const it of mergedItems) {
    for (const tag of it.tags) {
      if (tag && !folderMap.has(tag)) {
        folderMap.set(tag, { tag, pinned: false, usageCount: 1, lastActiveAt: it.lastOpenedAt || now });
      }
    }
  }

  const mergedNodes = unionById<MandalaNode>(local.mandalaNodes, remote.mandalaNodes);
  const mergedCards = unionById<ManthanCard>(local.manthanCards, remote.manthanCards);

  const localPrefsTs = local.readerPrefsUpdatedAt || '';
  const remotePrefsTs = remote.readerPrefsUpdatedAt || '';
  const useRemotePrefs =
    Boolean(remote.readerPrefs) &&
    (parseIsoMs(remotePrefsTs) > parseIsoMs(localPrefsTs) || (!localPrefsTs && Boolean(remote.readerPrefs)));

  const localKoshTs = local.koshPrefsUpdatedAt || '';
  const remoteKoshTs = remote.koshPrefsUpdatedAt || '';
  const useRemoteKosh =
    Boolean(remote.koshProcessBindings) &&
    (parseIsoMs(remoteKoshTs) > parseIsoMs(localKoshTs) || (!localKoshTs && Boolean(remote.koshProcessBindings)));

  const localPresetTs = local.formatPresetsUpdatedAt || '';
  const remotePresetTs = remote.formatPresetsUpdatedAt || '';
  const mergedPresets = unionById(
    parseIsoMs(remotePresetTs) > parseIsoMs(localPresetTs) ? remote.formatPresets : local.formatPresets,
    parseIsoMs(remotePresetTs) > parseIsoMs(localPresetTs) ? local.formatPresets : remote.formatPresets
  );

  return {
    ...local,
    schemaVersion: 10,
    readerPrefs: useRemotePrefs && remote.readerPrefs ? { ...local.readerPrefs, ...remote.readerPrefs } : local.readerPrefs,
    readerPrefsUpdatedAt: newestIso(localPrefsTs, remotePrefsTs) || undefined,
    formatPresets: mergedPresets.length > 0 ? mergedPresets : local.formatPresets,
    activeFormatPresetId:
      parseIsoMs(remotePresetTs) > parseIsoMs(localPresetTs)
        ? remote.activeFormatPresetId || local.activeFormatPresetId
        : local.activeFormatPresetId || remote.activeFormatPresetId,
    formatPresetsUpdatedAt: newestIso(localPresetTs, remotePresetTs) || undefined,
    koshProcessBindings: useRemoteKosh ? remote.koshProcessBindings : local.koshProcessBindings,
    koshAutoTagOnImport: useRemoteKosh ? remote.koshAutoTagOnImport : local.koshAutoTagOnImport,
    koshAutoSvgCoverWhenMissing: useRemoteKosh ? remote.koshAutoSvgCoverWhenMissing : local.koshAutoSvgCoverWhenMissing,
    koshPrefsUpdatedAt: newestIso(localKoshTs, remoteKoshTs) || undefined,
    folders: Array.from(folderMap.values()),
    items: mergedItems,
    bookmarks: mergedBookmarks,
    feeds: mergedFeeds,
    deletedItemIds: deletedItems,
    deletedBookmarkIds: deletedBookmarks,
    deletedFeedIds: deletedFeeds,
    mandalaNodes: mergedNodes,
    manthanCards: mergedCards,
    teamVaults: (() => {
      const map = new Map<string, TeamVaultConnection>();
      for (const tv of local.teamVaults || []) map.set(tv.id, tv);
      for (const rtv of remote.teamVaults || []) {
        if (!map.has(rtv.id)) map.set(rtv.id, rtv);
      }
      return Array.from(map.values());
    })(),
    activeVaultFilter: local.activeVaultFilter || 'all',
  };
}

function buildCloudPayload(vault: VaultState, syncedAt: string) {
  return {
    schemaVersion: vault.schemaVersion,
    syncedAt,
    readerPrefs: vault.readerPrefs,
    readerPrefsUpdatedAt: vault.readerPrefsUpdatedAt,
    formatPresets: vault.formatPresets,
    activeFormatPresetId: vault.activeFormatPresetId,
    formatPresetsUpdatedAt: vault.formatPresetsUpdatedAt,
    koshProcessBindings: vault.koshProcessBindings,
    koshAutoTagOnImport: vault.koshAutoTagOnImport,
    koshAutoSvgCoverWhenMissing: vault.koshAutoSvgCoverWhenMissing,
    koshPrefsUpdatedAt: vault.koshPrefsUpdatedAt,
    shelves: vault.shelves,
    folders: vault.folders,
    items: vault.items.filter((it) => !it.vaultId || it.vaultId === 'personal'),
    teamVaults: vault.teamVaults || [],
    bookmarks: vault.bookmarks,
    feeds: vault.feeds || [],
    deletedItemIds: vault.deletedItemIds || {},
    deletedBookmarkIds: vault.deletedBookmarkIds || {},
    deletedFeedIds: vault.deletedFeedIds || {},
    mandalaNodes: vault.mandalaNodes,
    manthanCards: vault.manthanCards,
  };
}

async function uploadPendingLocalBlobs(params: {
  accessToken: string;
  filesFolderId: string;
  items: SanchayaItem[];
  targetVaultId?: string;
  onProgress?: (msg: string) => void;
}): Promise<{ items: SanchayaItem[]; uploadedBlobs: number; uploadedDriveFileIds: Record<string, string>; localBlobIds: Set<string> }> {
  const localBlobIds = await listLocalBlobIds();
  let uploadedBlobs = 0;
  const uploadedDriveFileIds: Record<string, string> = {};
  const outItems: SanchayaItem[] = [];

  for (const it of params.items) {
    const itemVault = it.vaultId || 'personal';
    const wantVault = params.targetVaultId || 'personal';
    if (itemVault === wantVault && it.hasLocalBlob && !it.driveFileId && localBlobIds.has(it.id)) {
      const binBlob = await loadFileBlob(it.id);
      if (binBlob) {
        const safeName = (it.sourceFileName || `${it.id}.${it.materialType.toLowerCase()}`).replace(/[^a-zA-Z0-9._-]+/g, '_');
        const driveName = `${it.id}__${safeName}`;
        params.onProgress?.(`Uploading ${it.sourceFileName || it.title}…`);
        const existingRemote = await findFileInFolder(params.accessToken, params.filesFolderId, driveName);
        const uploadedId =
          existingRemote?.id ||
          (
            await uploadDriveMedia({
              accessToken: params.accessToken,
              folderId: params.filesFolderId,
              fileName: driveName,
              body: binBlob,
              mimeType: binBlob.type || it.mimeType || 'application/octet-stream',
            })
          ).id;
        uploadedBlobs++;
        uploadedDriveFileIds[it.id] = uploadedId;
        outItems.push({ ...it, driveFileId: uploadedId });
        continue;
      }
    }
    outItems.push(it);
  }

  return { items: outItems, uploadedBlobs, uploadedDriveFileIds, localBlobIds };
}

/**
 * Lightweight read-only staleness check: compares Google Drive's server modifiedTime against
 * this device's last synced watermark. Only inspects JSON if another device modified Drive later.
 */
export async function checkDriveStaleness(params: {
  accessToken: string;
  localVault: VaultState;
}): Promise<{ stale: boolean; report?: StaleCloudReport; libraryFileId?: string; remoteModifiedTime?: string }> {
  const { accessToken, localVault } = params;
  const folderName = (localVault.vaultConfig.driveFolderName || DEFAULT_DRIVE_FOLDER_NAME).trim() || DEFAULT_DRIVE_FOLDER_NAME;
  const folderId = localVault.vaultConfig.driveFolderId || (await ensureDriveFolder(accessToken, folderName, 'root'));

  let libraryFileId = localVault.vaultConfig.driveLibraryFileId;
  let meta = libraryFileId ? await getDriveFileMetadata(accessToken, libraryFileId) : null;
  if (!meta) {
    const found = await findFileInFolder(accessToken, folderId, LIBRARY_FILENAME);
    if (found?.id) {
      libraryFileId = found.id;
      meta = found;
    }
  }
  if (!meta?.id || !meta.modifiedTime) {
    return { stale: false, libraryFileId };
  }

  const knownMs = parseIsoMs(localVault.vaultConfig.driveModifiedTime || localVault.vaultConfig.lastSyncedAt);
  const remoteMs = parseIsoMs(meta.modifiedTime);

  // Not newer than this device's watermark -> no staleness!
  if (remoteMs <= knownMs + 1500) {
    return { stale: false, libraryFileId: meta.id, remoteModifiedTime: meta.modifiedTime };
  }

  // Another device wrote to Drive later -> inspect read-only to identify which articles are newer!
  const txt = await downloadDriveFileText(accessToken, meta.id);
  const remoteVault = JSON.parse(txt) as Partial<VaultState>;
  const diff = detectRemoteNewerChanges(localVault, remoteVault);
  const hasNewerChanges = diff.newerItemCount > 0 || diff.newerBookmarkCount > 0 || diff.prefsChanged;

  if (!hasNewerChanges) {
    return { stale: false, libraryFileId: meta.id, remoteModifiedTime: meta.modifiedTime };
  }

  return {
    stale: true,
    libraryFileId: meta.id,
    remoteModifiedTime: meta.modifiedTime,
    report: {
      remoteModifiedTime: meta.modifiedTime,
      ...diff,
    },
  };
}

export interface DrivePushResult {
  status: 'pushed' | 'stale';
  folderName: string;
  folderId: string;
  filesFolderId: string;
  libraryFileId?: string;
  remoteModifiedTime?: string;
  syncedAt: string;
  uploadedBlobs: number;
  uploadedDriveFileIds: Record<string, string>;
  staleReport?: StaleCloudReport;
}

/**
 * Push-only sync for changes & material exits.
 * NEVER pulls remote state into the open screen!
 * If Google Drive has a newer timestamp from another open device (e.g., iPad & Pixel both open),
 * halts before overwriting and returns `status: 'stale'` with the exact list of newer articles.
 */
export async function pushVaultOnlyToGoogleDrive(params: {
  accessToken: string;
  localVault: VaultState;
  onProgress?: (msg: string) => void;
}): Promise<DrivePushResult> {
  const { accessToken, localVault, onProgress } = params;
  const folderName = (localVault.vaultConfig.driveFolderName || DEFAULT_DRIVE_FOLDER_NAME).trim() || DEFAULT_DRIVE_FOLDER_NAME;

  const folderId =
    localVault.vaultConfig.driveFolderId || (await ensureDriveFolder(accessToken, folderName, 'root'));
  const filesFolderId =
    localVault.vaultConfig.driveFilesFolderId || (await ensureDriveFolder(accessToken, FILES_SUBFOLDER_NAME, folderId));

  // 1. Check remote Drive modifiedTime first so we never clobber edits from another open device
  let libraryFileId = localVault.vaultConfig.driveLibraryFileId;
  let remoteMeta = libraryFileId ? await getDriveFileMetadata(accessToken, libraryFileId) : null;
  if (!remoteMeta) {
    const found = await findFileInFolder(accessToken, folderId, LIBRARY_FILENAME);
    if (found?.id) {
      libraryFileId = found.id;
      remoteMeta = found;
    }
  }

  const knownMs = parseIsoMs(localVault.vaultConfig.driveModifiedTime || localVault.vaultConfig.lastSyncedAt);
  const remoteMs = parseIsoMs(remoteMeta?.modifiedTime);

  if (remoteMeta?.id && remoteMs > knownMs + 1500) {
    try {
      const txt = await downloadDriveFileText(accessToken, remoteMeta.id);
      const remoteVault = JSON.parse(txt) as Partial<VaultState>;
      const diff = detectRemoteNewerChanges(localVault, remoteVault);
      if (diff.newerItemCount > 0 || diff.newerBookmarkCount > 0 || diff.prefsChanged) {
        return {
          status: 'stale',
          folderName,
          folderId,
          filesFolderId,
          libraryFileId: remoteMeta.id,
          remoteModifiedTime: remoteMeta.modifiedTime,
          syncedAt: localVault.vaultConfig.lastSyncedAt || new Date().toISOString(),
          uploadedBlobs: 0,
          uploadedDriveFileIds: {},
          staleReport: {
            remoteModifiedTime: remoteMeta.modifiedTime || new Date().toISOString(),
            ...diff,
          },
        };
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'AUTH_EXPIRED') throw err;
    }
  }

  // 2. Upload any new local heavy blobs (PDF, EPUB, etc.)
  const blobRes = await uploadPendingLocalBlobs({
    accessToken,
    filesFolderId,
    items: localVault.items,
    onProgress,
  });

  // 3. Direct push-only upload of local library state to Drive
  const syncedAt = new Date().toISOString();
  const payloadVault: VaultState = { ...localVault, items: blobRes.items };
  onProgress?.('Pushing changes to Google Drive…');

  const uploadRes = await uploadDriveMedia({
    accessToken,
    fileId: libraryFileId,
    folderId,
    fileName: LIBRARY_FILENAME,
    body: JSON.stringify(buildCloudPayload(payloadVault, syncedAt)),
    mimeType: 'application/json; charset=UTF-8',
  });

  return {
    status: 'pushed',
    folderName,
    folderId,
    filesFolderId,
    libraryFileId: uploadRes.id,
    remoteModifiedTime: uploadRes.modifiedTime || syncedAt,
    syncedAt,
    uploadedBlobs: blobRes.uploadedBlobs,
    uploadedDriveFileIds: blobRes.uploadedDriveFileIds,
  };
}

export interface DriveSyncResult {
  mergedVault: VaultState;
  uploadedBlobs: number;
  pulledNewItems: number;
  pulledUpdatedItems: number;
  pulledNewBookmarks: number;
  folderName: string;
}

/**
 * Full timestamp-selective sync:
 * - Used ONCE on session entry / fresh login, OR when the user confirms "Sync Newer Only" / manual Sync.
 * - Pulls ONLY articles & fields whose Google Drive timestamp is strictly later than this device's.
 */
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

  // 2. Upload any local heavy binary blobs not yet in Drive
  const blobRes = await uploadPendingLocalBlobs({
    accessToken,
    filesFolderId,
    items: localVault.items,
    onProgress,
  });

  const localPrepped: VaultState = {
    ...localVault,
    items: blobRes.items,
  };

  // 3. Selective timestamp merge (pulls ONLY articles where Drive timestamp > local timestamp!)
  const prevItemMap = new Map(localVault.items.map((i) => [i.id, i]));
  const prevBmIds = new Set(localVault.bookmarks.map((b) => b.id));
  const remoteDiff = detectRemoteNewerChanges(localPrepped, remoteVault);
  const merged = mergeVaultStates(localPrepped, remoteVault, blobRes.localBlobIds);

  const pulledNewItems = merged.items.filter((i) => !prevItemMap.has(i.id)).length;
  const pulledUpdatedItems = Math.max(0, remoteDiff.newerItemCount - pulledNewItems);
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

  // 4. Push reconciled index back to Drive & lock server modifiedTime watermark
  onProgress?.('Saving synchronized library to Google Drive…');
  const uploadRes = await uploadDriveMedia({
    accessToken,
    fileId: libraryFileId,
    folderId,
    fileName: LIBRARY_FILENAME,
    body: JSON.stringify(buildCloudPayload(finalVault, syncedAt)),
    mimeType: 'application/json; charset=UTF-8',
  });

  finalVault.vaultConfig.driveLibraryFileId = uploadRes.id;
  finalVault.vaultConfig.driveModifiedTime = uploadRes.modifiedTime || syncedAt;

  return {
    mergedVault: finalVault,
    uploadedBlobs: blobRes.uploadedBlobs,
    pulledNewItems,
    pulledUpdatedItems,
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

export async function exportLocalBackupJson(
  vault: VaultState
): Promise<'native' | 'webshare' | 'download'> {
  const payload = {
    format: 'sanchaya-backup',
    version: '1.0',
    exportedAt: new Date().toISOString(),
    vault: {
      schemaVersion: vault.schemaVersion,
      readerPrefs: vault.readerPrefs,
      readerPrefsUpdatedAt: vault.readerPrefsUpdatedAt,
      shelves: vault.shelves,
      folders: vault.folders,
      items: vault.items,
      bookmarks: vault.bookmarks,
      feeds: vault.feeds || [],
      teamVaults: vault.teamVaults || [],
      deletedItemIds: vault.deletedItemIds || {},
      deletedBookmarkIds: vault.deletedBookmarkIds || {},
      deletedFeedIds: vault.deletedFeedIds || {},
      mandalaNodes: vault.mandalaNodes,
      manthanCards: vault.manthanCards,
    },
  };
  const fileName = `sanchaya-backup-${new Date().toISOString().slice(0, 10)}.sanchaya-backup.json`;
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  return shareFileOutward(blob, fileName, 'application/json', 'Sanchaya Library Backup');
}

export function parseLocalBackupJson(rawText: string): Partial<VaultState> {
  const parsed = JSON.parse(rawText) as { format?: string; vault?: Partial<VaultState> } & Partial<VaultState>;
  if (parsed.format === 'sanchaya-backup' && parsed.vault) return parsed.vault;
  if (Array.isArray(parsed.items)) return parsed;
  throw new Error('File is not a valid Sanchaya backup JSON.');
}


const TEAM_NOTES_PREFIX = 'notes-';

export function parseDriveFolderId(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) throw new Error('Paste a Google Drive folder link or Folder ID.');
  const m1 = trimmed.match(/\/folders\/([A-Za-z0-9_-]{10,})/);
  if (m1?.[1]) return m1[1];
  const m2 = trimmed.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (m2?.[1]) return m2[1];
  if (/^[A-Za-z0-9_-]{10,}$/.test(trimmed)) return trimmed;
  throw new Error('Could not find a valid Google Drive folder ID in that link.');
}

function sanitizeEmailForFile(email: string): string {
  return (email || 'member').toLowerCase().replace(/[^a-z0-9._-]+/g, '_').slice(0, 64);
}

export async function getDriveFolderInfo(
  accessToken: string,
  folderId: string
): Promise<{ id: string; name: string; webViewLink?: string }> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,name,mimeType,trashed,webViewLink&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  if (!res.ok) {
    throw new Error('Cannot access that shared folder. Confirm it is shared with your Google account and grant Team Vault access.');
  }
  const data = (await res.json()) as { id?: string; name?: string; mimeType?: string; trashed?: boolean; webViewLink?: string };
  if (!data.id || data.trashed || data.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('That Google Drive link does not point to an active folder.');
  }
  return { id: data.id, name: data.name || 'Team Vault', webViewLink: data.webViewLink };
}

export async function createTeamDriveFolder(
  accessToken: string,
  folderName: string
): Promise<{ id: string; name: string; webViewLink: string }> {
  const cleanName = folderName.trim() || 'Sanchaya Team Vault';
  const res = await fetch(
    'https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink&supportsAllDrives=true',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: cleanName,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    }
  );
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  const data = (await res.json().catch(() => ({}))) as { id?: string; name?: string; webViewLink?: string; error?: { message?: string } };
  if (!res.ok || !data.id) {
    throw new Error(data.error?.message || 'Could not create Team Vault folder on Google Drive.');
  }
  return {
    id: data.id,
    name: data.name || cleanName,
    webViewLink: data.webViewLink || `https://drive.google.com/drive/folders/${data.id}`,
  };
}

interface MemberAnnotationsBundle {
  authorEmail: string;
  authorName: string;
  updatedAt: string;
  byItem: Record<string, { highlights: HighlightItem[]; notes: NoteItem[] }>;
}

async function listTeamNotesFiles(
  accessToken: string,
  folderId: string
): Promise<Array<{ id: string; name: string; modifiedTime?: string }>> {
  const q = `trashed = false and '${folderId}' in parents and name contains '${TEAM_NOTES_PREFIX}'`;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&pageSize=40&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (res.status === 401) throw new Error('AUTH_EXPIRED');
  if (!res.ok) return [];
  const data = (await res.json().catch(() => ({}))) as { files?: Array<{ id: string; name: string; modifiedTime?: string }> };
  return (data.files || []).filter((f) => f.name.startsWith(TEAM_NOTES_PREFIX) && f.name.endsWith('.json'));
}

export async function syncTeamVaultFolder(params: {
  accessToken: string;
  teamVault: TeamVaultConnection;
  allLocalItems: SanchayaItem[];
  deletedItemIds: Record<string, string>;
  currentUserEmail: string;
  onProgress?: (msg: string) => void;
}): Promise<{
  updatedVault: TeamVaultConnection;
  mergedTeamItems: SanchayaItem[];
  uploadedBlobs: number;
  memberCount: number;
}> {
  const { accessToken, teamVault, allLocalItems, deletedItemIds, currentUserEmail, onProgress } = params;
  const folderId = teamVault.driveFolderId;
  const userEmail = (currentUserEmail || 'member').trim().toLowerCase();
  const userDisplay = userEmail.includes('@') ? userEmail.split('@')[0] : userEmail;
  const privateProgress = loadPrivateProgressMap();

  onProgress?.(`Syncing team vault "${teamVault.name}"…`);
  const filesFolderId =
    teamVault.driveFilesFolderId || (await ensureDriveFolder(accessToken, FILES_SUBFOLDER_NAME, folderId));

  const existingLib = await findFileInFolder(accessToken, folderId, LIBRARY_FILENAME);
  let remoteItems: SanchayaItem[] = [];
  let remoteDeleted: Record<string, string> = {};
  if (existingLib?.id) {
    try {
      const txt = await downloadDriveFileText(accessToken, existingLib.id);
      const parsed = JSON.parse(txt) as { items?: SanchayaItem[]; deletedItemIds?: Record<string, string> };
      if (Array.isArray(parsed.items)) remoteItems = parsed.items;
      if (parsed.deletedItemIds && typeof parsed.deletedItemIds === 'object') remoteDeleted = parsed.deletedItemIds;
    } catch (err) {
      if (err instanceof Error && err.message === 'AUTH_EXPIRED') throw err;
    }
  }

  const combinedDeleted: Record<string, string> = { ...remoteDeleted, ...deletedItemIds };
  const localTeamItems = allLocalItems.filter((it) => it.vaultId === teamVault.id);

  const blobRes = await uploadPendingLocalBlobs({
    accessToken,
    filesFolderId,
    items: localTeamItems,
    targetVaultId: teamVault.id,
    onProgress,
  });
  const localBlobIds = blobRes.localBlobIds;

  const itemMap = new Map<string, SanchayaItem>();
  for (const it of blobRes.items) {
    if (!combinedDeleted[it.id]) itemMap.set(it.id, { ...it, vaultId: teamVault.id });
  }
  for (const rIt of remoteItems) {
    if (combinedDeleted[rIt.id]) continue;
    const hasLocal = localBlobIds.has(rIt.id);
    const ex = itemMap.get(rIt.id);
    const pp = privateProgress[rIt.id];
    if (!ex) {
      itemMap.set(rIt.id, {
        ...rIt,
        vaultId: teamVault.id,
        storage: rIt.driveFileId && !hasLocal ? 'cloud-only' : 'local',
        hasLocalBlob: hasLocal,
        progress: pp?.progress ?? 0,
        lastPage: pp?.lastPage ?? 1,
        lastBlockIndex: pp?.lastBlockIndex,
        lastScrollRatio: pp?.lastScrollRatio,
        lastReadAt: pp?.lastReadAt,
        lastReadDevice: pp?.lastReadDevice,
      });
    } else {
      const merged = mergeTwoItems(ex, { ...rIt, vaultId: teamVault.id }, hasLocal);
      itemMap.set(rIt.id, {
        ...merged,
        vaultId: teamVault.id,
        progress: pp?.progress ?? ex.progress,
        lastPage: pp?.lastPage ?? ex.lastPage,
        lastBlockIndex: pp?.lastBlockIndex ?? ex.lastBlockIndex,
        lastScrollRatio: pp?.lastScrollRatio ?? ex.lastScrollRatio,
        lastReadAt: pp?.lastReadAt ?? ex.lastReadAt,
        lastReadDevice: pp?.lastReadDevice ?? ex.lastReadDevice,
      });
    }
  }

  const myNotesFileName = `${TEAM_NOTES_PREFIX}${sanitizeEmailForFile(userEmail)}.json`;
  const myBundle: MemberAnnotationsBundle = {
    authorEmail: userEmail,
    authorName: userDisplay,
    updatedAt: new Date().toISOString(),
    byItem: {},
  };

  for (const [id, it] of itemMap.entries()) {
    const mySharedHls = (it.highlights || [])
      .filter((h) => !h.isPrivate && (!h.authorEmail || h.authorEmail.toLowerCase() === userEmail))
      .map((h) => ({ ...h, authorEmail: userEmail, authorName: h.authorName || userDisplay }));
    const mySharedNotes = (it.notes || [])
      .filter((n) => !n.isPrivate && (!n.authorEmail || n.authorEmail.toLowerCase() === userEmail))
      .map((n) => ({ ...n, authorEmail: userEmail, authorName: n.authorName || userDisplay }));
    if (mySharedHls.length > 0 || mySharedNotes.length > 0) {
      myBundle.byItem[id] = { highlights: mySharedHls, notes: mySharedNotes };
    }
  }

  const existingMyNotes = await findFileInFolder(accessToken, folderId, myNotesFileName);
  await uploadDriveMedia({
    accessToken,
    fileId: existingMyNotes?.id,
    folderId,
    fileName: myNotesFileName,
    body: JSON.stringify(myBundle),
    mimeType: 'application/json; charset=UTF-8',
  });

  const allNotesFiles = await listTeamNotesFiles(accessToken, folderId);
  const memberEmails = new Set<string>([userEmail]);

  for (const nf of allNotesFiles) {
    if (nf.name === myNotesFileName) continue;
    try {
      const txt = await downloadDriveFileText(accessToken, nf.id);
      const bundle = JSON.parse(txt) as MemberAnnotationsBundle;
      if (!bundle?.byItem) continue;
      if (bundle.authorEmail) memberEmails.add(bundle.authorEmail.toLowerCase());
      const authorEmail = (bundle.authorEmail || 'teammate').toLowerCase();
      const authorName = bundle.authorName || authorEmail.split('@')[0];

      for (const [itemId, ann] of Object.entries(bundle.byItem)) {
        const it = itemMap.get(itemId);
        if (!it) continue;

        const keptHls = (it.highlights || []).filter(
          (h) => (h.authorEmail || '').toLowerCase() !== authorEmail
        );
        const incomingHls = (ann.highlights || []).map((h) => ({
          ...h,
          authorEmail,
          authorName: h.authorName || authorName,
          isPrivate: false,
        }));

        const keptNotes = (it.notes || []).filter(
          (n) => (n.authorEmail || '').toLowerCase() !== authorEmail
        );
        const incomingNotes = (ann.notes || []).map((n) => ({
          ...n,
          authorEmail,
          authorName: n.authorName || authorName,
          isPrivate: false,
        }));

        itemMap.set(itemId, {
          ...it,
          highlights: [...keptHls, ...incomingHls],
          notes: [...keptNotes, ...incomingNotes],
        });
      }
    } catch {
      // Ignore unreadable teammate note file
    }
  }

  const mergedTeamItems = Array.from(itemMap.values());
  const syncedAt = new Date().toISOString();
  const sharedCatalogPayload = {
    schemaVersion: 11,
    teamVaultName: teamVault.name,
    updatedAt: syncedAt,
    deletedItemIds: combinedDeleted,
    items: mergedTeamItems.map((it) => ({
      ...it,
      progress: 0,
      lastPage: 1,
      lastBlockIndex: undefined,
      lastScrollRatio: undefined,
      lastReadAt: undefined,
      lastReadDevice: undefined,
      highlights: (it.highlights || []).filter((h) => !h.isPrivate),
      notes: (it.notes || []).filter((n) => !n.isPrivate),
    })),
  };

  const libSaved = await uploadDriveMedia({
    accessToken,
    fileId: existingLib?.id || teamVault.driveLibraryFileId,
    folderId,
    fileName: LIBRARY_FILENAME,
    body: JSON.stringify(sharedCatalogPayload),
    mimeType: 'application/json; charset=UTF-8',
  });

  return {
    updatedVault: {
      ...teamVault,
      driveFilesFolderId: filesFolderId,
      driveLibraryFileId: libSaved.id,
      driveModifiedTime: libSaved.modifiedTime || syncedAt,
      lastSyncedAt: syncedAt,
    },
    mergedTeamItems,
    uploadedBlobs: blobRes.uploadedBlobs,
    memberCount: memberEmails.size,
  };
}
