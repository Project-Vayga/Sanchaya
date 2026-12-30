import type {
  KoshCatalog,
  KoshPrefs,
  KoshRuntimeSession,
  MaterialType,
  SanchayaItem,
} from '../types/sanchaya';
import { koshGenerateEmbeddings } from './koshRouter';

export type SearchScope = 'document' | 'folder' | 'library';
export type SearchContentFilter = 'all' | 'highlights' | 'notes' | 'summary';
export type SearchSourceKind = 'passage' | 'highlight' | 'note' | 'voice' | 'summary' | 'meta';

export interface SearchHit {
  id: string;
  itemId: string;
  itemTitle: string;
  materialType: MaterialType;
  vaultId?: string;
  sourceKind: SearchSourceKind;
  snippet: string;
  fullText: string;
  pageNumber?: number;
  blockIndex?: number;
  score: number;
  semanticScore?: number;
  matchReason: 'keyword' | 'semantic' | 'hybrid';
}

interface SearchableUnit {
  unitId: string;
  item: SanchayaItem;
  sourceKind: SearchSourceKind;
  text: string;
  pageNumber?: number;
  blockIndex?: number;
}

interface BooleanClause {
  must: string[];
  mustNot: string[];
  phrases: string[];
}

export interface ParsedBooleanQuery {
  orGroups: BooleanClause[];
  highlightTerms: string[];
  rawClean: string;
}

export function parseBooleanQuery(raw: string): ParsedBooleanQuery {
  const trimmed = raw.trim();
  if (!trimmed) return { orGroups: [], highlightTerms: [], rawClean: '' };

  const tokens: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(trimmed)) !== null) {
    if (m[1]) tokens.push(`"${m[1].trim()}"`);
    else if (m[2]) tokens.push(m[2].replace(/^[()]+|[()]+$/g, ''));
  }

  const orGroups: BooleanClause[] = [];
  let current: BooleanClause = { must: [], mustNot: [], phrases: [] };
  const highlightSet = new Set<string>();
  let negateNext = false;

  for (const tok of tokens) {
    if (!tok) continue;
    if (tok === 'OR' || tok === '||') {
      if (current.must.length > 0 || current.phrases.length > 0 || current.mustNot.length > 0) {
        orGroups.push(current);
      }
      current = { must: [], mustNot: [], phrases: [] };
      negateNext = false;
      continue;
    }
    if (tok === 'AND' || tok === '&&') {
      negateNext = false;
      continue;
    }
    if (tok === 'NOT') {
      negateNext = true;
      continue;
    }
    const isMinus = tok.startsWith('-') && tok.length > 1;
    const body = isMinus ? tok.slice(1) : tok;
    const isPhrase = body.startsWith('"') && body.endsWith('"') && body.length > 2;
    const clean = (isPhrase ? body.slice(1, -1) : body).toLowerCase().trim();
    if (!clean) continue;

    if (negateNext || isMinus) {
      current.mustNot.push(clean);
      negateNext = false;
    } else if (isPhrase) {
      current.phrases.push(clean);
      highlightSet.add(clean);
    } else {
      current.must.push(clean);
      highlightSet.add(clean);
    }
  }

  if (current.must.length > 0 || current.phrases.length > 0 || current.mustNot.length > 0) {
    orGroups.push(current);
  }

  return {
    orGroups,
    highlightTerms: Array.from(highlightSet).filter((t) => t.length >= 2),
    rawClean: trimmed,
  };
}

function evaluateClauseScore(haystackLower: string, clause: BooleanClause): number {
  for (const excluded of clause.mustNot) {
    if (haystackLower.includes(excluded)) return 0;
  }
  let score = 0;
  for (const ph of clause.phrases) {
    const idx = haystackLower.indexOf(ph);
    if (idx === -1) return 0;
    score += 4.5;
  }
  for (const term of clause.must) {
    const idx = haystackLower.indexOf(term);
    if (idx === -1) return 0;
    let count = 0;
    let pos = idx;
    while (pos !== -1 && count < 6) {
      count++;
      pos = haystackLower.indexOf(term, pos + term.length);
    }
    score += 1.4 + Math.log1p(count);
  }
  if (clause.must.length === 0 && clause.phrases.length === 0 && clause.mustNot.length > 0) {
    return 0.5;
  }
  return score;
}

function buildSnippet(text: string, terms: string[], maxLen = 210): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const lower = clean.toLowerCase();
  let bestPos = -1;
  for (const t of terms) {
    const p = lower.indexOf(t);
    if (p !== -1 && (bestPos === -1 || p < bestPos)) bestPos = p;
  }
  if (bestPos === -1) return `${clean.slice(0, maxLen).trim()}…`;
  const start = Math.max(0, bestPos - 55);
  const end = Math.min(clean.length, start + maxLen);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end).trim()}${end < clean.length ? '…' : ''}`;
}

function collectSearchableUnits(items: SanchayaItem[], filter: SearchContentFilter): SearchableUnit[] {
  const units: SearchableUnit[] = [];

  for (const item of items) {
    if (filter === 'all' || filter === 'highlights') {
      for (const h of item.highlights || []) {
        const combined = h.note ? `${h.quote} — Note: ${h.note}` : h.quote;
        units.push({
          unitId: `${item.id}:hl:${h.id}`,
          item,
          sourceKind: 'highlight',
          text: combined,
          pageNumber: h.pageNumber,
          blockIndex: h.paragraphIndex,
        });
      }
    }

    if (filter === 'all' || filter === 'notes') {
      for (const n of item.notes || []) {
        units.push({
          unitId: `${item.id}:note:${n.id}`,
          item,
          sourceKind: 'note',
          text: n.text,
          pageNumber: n.pageNumber,
        });
      }
      for (const v of item.shrutiNotes || []) {
        if (!v.transcript?.trim()) continue;
        units.push({
          unitId: `${item.id}:voice:${v.id}`,
          item,
          sourceKind: 'voice',
          text: v.transcript,
          pageNumber: v.pageNumber,
        });
      }
    }

    if ((filter === 'all' || filter === 'summary') && item.summary) {
      const sumText = [item.summary.overview, ...(item.summary.takeaways || [])].filter(Boolean).join(' · ');
      if (sumText.trim()) {
        units.push({
          unitId: `${item.id}:summary`,
          item,
          sourceKind: 'summary',
          text: sumText,
          pageNumber: 1,
        });
      }
    }

    if (filter === 'all') {
      const metaText = `${item.title} ${item.author} ${item.description} ${(item.tags || []).join(' ')}`.trim();
      units.push({
        unitId: `${item.id}:meta`,
        item,
        sourceKind: 'meta',
        text: metaText,
        pageNumber: 1,
        blockIndex: 0,
      });

      const blocks = item.blocks || [];
      if (blocks.length > 0) {
        blocks.forEach((b, idx) => {
          const t =
            b.type === 'table'
              ? [...(b.headers || []), ...(b.rows || []).flat()].join(' ')
              : b.text || '';
          if (t.trim().length < 8) return;
          units.push({
            unitId: `${item.id}:blk:${idx}`,
            item,
            sourceKind: 'passage',
            text: t.trim(),
            blockIndex: idx,
          });
        });
      } else {
        (item.paragraphs || []).forEach((p, idx) => {
          if (p.trim().length < 8) return;
          units.push({
            unitId: `${item.id}:p:${idx}`,
            item,
            sourceKind: 'passage',
            text: p.trim(),
            blockIndex: idx,
          });
        });
      }
    }
  }

  return units;
}

export function runOfflineBooleanSearch(
  rawQuery: string,
  items: SanchayaItem[],
  filter: SearchContentFilter,
  limit = 40
): SearchHit[] {
  const parsed = parseBooleanQuery(rawQuery);
  if (parsed.orGroups.length === 0) return [];

  const units = collectSearchableUnits(items, filter);
  const scored: SearchHit[] = [];

  const kindBoost: Record<SearchSourceKind, number> = {
    highlight: 1.55,
    note: 1.45,
    voice: 1.4,
    summary: 1.35,
    meta: 1.25,
    passage: 1.0,
  };

  for (const u of units) {
    const hay = `${u.item.title} ${u.text}`.toLowerCase();
    let bestClauseScore = 0;
    for (const clause of parsed.orGroups) {
      const s = evaluateClauseScore(hay, clause);
      if (s > bestClauseScore) bestClauseScore = s;
    }
    if (bestClauseScore <= 0) continue;

    const unitOnlyLower = u.text.toLowerCase();
    let inUnitBonus = 0;
    for (const t of parsed.highlightTerms) {
      if (unitOnlyLower.includes(t)) inUnitBonus += 0.8;
    }

    const totalScore = (bestClauseScore + inUnitBonus) * kindBoost[u.sourceKind];
    scored.push({
      id: u.unitId,
      itemId: u.item.id,
      itemTitle: u.item.title,
      materialType: u.item.materialType,
      vaultId: u.item.vaultId,
      sourceKind: u.sourceKind,
      snippet: buildSnippet(u.text, parsed.highlightTerms),
      fullText: u.text,
      pageNumber: u.pageNumber,
      blockIndex: u.blockIndex,
      score: totalScore,
      matchReason: 'keyword',
    });
  }

  scored.sort((a, b) => b.score - a.score);

  const maxPerItem = items.length === 1 ? 25 : 3;
  const counts = new Map<string, number>();
  const out: SearchHit[] = [];
  for (const hit of scored) {
    const c = counts.get(hit.itemId) || 0;
    if (c >= maxPerItem) continue;
    counts.set(hit.itemId, c + 1);
    out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}

const EMBED_DB_NAME = 'sanchaya_embeddings_v1';
const EMBED_STORE = 'item_vectors';

interface StoredItemEmbeddingRecord {
  itemId: string;
  contentStamp: string;
  modelSignature: string;
  chunks: Array<{
    chunkId: string;
    sourceKind: SearchSourceKind;
    text: string;
    pageNumber?: number;
    blockIndex?: number;
    scale: number;
    qVec: number[];
  }>;
  updatedAt: string;
}

function openEmbedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(EMBED_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(EMBED_STORE)) {
        db.createObjectStore(EMBED_STORE, { keyPath: 'itemId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function quantizeToInt8(vec: number[]): { qVec: number[]; scale: number } {
  let maxAbs = 0;
  for (let i = 0; i < vec.length; i++) {
    const a = Math.abs(vec[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs > 1e-8 ? maxAbs / 127 : 1;
  const qVec = new Array<number>(vec.length);
  for (let i = 0; i < vec.length; i++) {
    qVec[i] = Math.max(-127, Math.min(127, Math.round(vec[i] / scale)));
  }
  return { qVec, scale };
}

function cosineSimQuantized(queryVec: number[], qVec: number[] | Int8Array): number {
  const n = Math.min(queryVec.length, qVec.length);
  if (n === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < n; i++) {
    const a = queryVec[i];
    const b = qVec[i];
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 1e-8 ? dot / denom : 0;
}

function itemContentStamp(item: SanchayaItem): string {
  return `${item.contentUpdatedAt || item.updatedAt || ''}|h:${item.highlights.length}|n:${item.notes?.length || 0}|v:${item.shrutiNotes?.length || 0}|s:${item.summary ? 1 : 0}`;
}

function buildChunksForItem(item: SanchayaItem): Array<{
  chunkId: string;
  sourceKind: SearchSourceKind;
  text: string;
  pageNumber?: number;
  blockIndex?: number;
}> {
  const chunks: Array<{
    chunkId: string;
    sourceKind: SearchSourceKind;
    text: string;
    pageNumber?: number;
    blockIndex?: number;
  }> = [];

  if (item.summary?.overview) {
    chunks.push({
      chunkId: `${item.id}:sum`,
      sourceKind: 'summary',
      text: `${item.title}. Summary: ${item.summary.overview} ${(item.summary.takeaways || []).join(' ')}`.slice(0, 2200),
      pageNumber: 1,
    });
  }

  for (const h of (item.highlights || []).slice(0, 25)) {
    chunks.push({
      chunkId: `${item.id}:hl:${h.id}`,
      sourceKind: 'highlight',
      text: `${item.title} (Highlight): ${h.quote}${h.note ? ` Note: ${h.note}` : ''}`.slice(0, 1400),
      pageNumber: h.pageNumber,
      blockIndex: h.paragraphIndex,
    });
  }

  for (const n of (item.notes || []).slice(0, 15)) {
    chunks.push({
      chunkId: `${item.id}:note:${n.id}`,
      sourceKind: 'note',
      text: `${item.title} (Note): ${n.text}`.slice(0, 1400),
      pageNumber: n.pageNumber,
    });
  }

  for (const v of (item.shrutiNotes || []).slice(0, 10)) {
    if (!v.transcript?.trim()) continue;
    chunks.push({
      chunkId: `${item.id}:voice:${v.id}`,
      sourceKind: 'voice',
      text: `${item.title} (Voice Reflection): ${v.transcript}`.slice(0, 1400),
      pageNumber: v.pageNumber,
    });
  }

  const rawParas =
    item.blocks && item.blocks.length > 0
      ? item.blocks.map((b, idx) => ({
          idx,
          text: b.type === 'table' ? [...(b.headers || []), ...(b.rows || []).flat()].join(' ') : b.text || '',
        }))
      : (item.paragraphs || []).map((text, idx) => ({ idx, text }));

  let buf = '';
  let startIdx = 0;
  let chunkNum = 0;
  const MAX_BODY_CHUNKS = 14;
  for (const p of rawParas) {
    const clean = p.text.replace(/\s+/g, ' ').trim();
    if (clean.length < 10) continue;
    if (!buf) startIdx = p.idx;
    if (buf.length + clean.length > 1650 && buf.length > 260) {
      chunks.push({
        chunkId: `${item.id}:body:${chunkNum++}`,
        sourceKind: 'passage',
        text: `${item.title}: ${buf}`.slice(0, 2200),
        blockIndex: startIdx,
      });
      if (chunkNum >= MAX_BODY_CHUNKS) break;
      buf = clean;
      startIdx = p.idx;
    } else {
      buf = buf ? `${buf}\n${clean}` : clean;
    }
  }
  if (buf.trim() && chunkNum < MAX_BODY_CHUNKS) {
    chunks.push({
      chunkId: `${item.id}:body:${chunkNum++}`,
      sourceKind: 'passage',
      text: `${item.title}: ${buf}`.slice(0, 2200),
      blockIndex: startIdx,
    });
  }

  if (chunks.length === 0) {
    chunks.push({
      chunkId: `${item.id}:meta`,
      sourceKind: 'meta',
      text: `${item.title} by ${item.author}. ${item.description} Tags: ${(item.tags || []).join(', ')}`.slice(0, 1200),
      pageNumber: 1,
      blockIndex: 0,
    });
  }

  return chunks;
}

export async function loadAllEmbeddingRecords(): Promise<Map<string, StoredItemEmbeddingRecord>> {
  try {
    const db = await openEmbedDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(EMBED_STORE, 'readonly');
      const req = tx.objectStore(EMBED_STORE).getAll();
      req.onsuccess = () => {
        const map = new Map<string, StoredItemEmbeddingRecord>();
        for (const rec of (req.result || []) as StoredItemEmbeddingRecord[]) {
          if (rec?.itemId) map.set(rec.itemId, rec);
        }
        resolve(map);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return new Map();
  }
}

async function saveItemEmbeddingRecord(rec: StoredItemEmbeddingRecord): Promise<void> {
  const db = await openEmbedDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(EMBED_STORE, 'readwrite');
    tx.objectStore(EMBED_STORE).put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getSemanticIndexStats(
  items: SanchayaItem[]
): Promise<{ indexedCount: number; totalCount: number; chunkCount: number; modelSignature: string }> {
  const recs = await loadAllEmbeddingRecords();
  let indexedCount = 0;
  let chunkCount = 0;
  let modelSignature = '';
  for (const it of items) {
    const r = recs.get(it.id);
    if (r && r.chunks.length > 0) {
      indexedCount++;
      chunkCount += r.chunks.length;
      if (!modelSignature) modelSignature = r.modelSignature;
    }
  }
  return { indexedCount, totalCount: items.length, chunkCount, modelSignature };
}

export async function indexItemsForSemanticSearch(
  items: SanchayaItem[],
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession,
  opts?: { forceAll?: boolean; signal?: AbortSignal; onProgress?: (msg: string) => void }
): Promise<{ indexedNow: number; totalIndexed: number }> {
  const existing = await loadAllEmbeddingRecords();
  const pending = items.filter((it) => {
    if (opts?.forceAll) return true;
    const rec = existing.get(it.id);
    return !rec || rec.contentStamp !== itemContentStamp(it);
  });

  let indexedNow = 0;
  for (let i = 0; i < pending.length; i++) {
    if (opts?.signal?.aborted) break;
    const it = pending[i];
    opts?.onProgress?.(`Indexing ${i + 1} of ${pending.length}: ${it.title.slice(0, 36)}…`);
    const chunks = buildChunksForItem(it);
    const { vectors, modelSignature } = await koshGenerateEmbeddings(
      chunks.map((c) => c.text),
      catalog,
      prefs,
      session,
      { taskType: 'RETRIEVAL_DOCUMENT', signal: opts?.signal }
    );
    const storedChunks = chunks.map((c, idx) => {
      const q = quantizeToInt8(vectors[idx] || []);
      return {
        chunkId: c.chunkId,
        sourceKind: c.sourceKind,
        text: c.text,
        pageNumber: c.pageNumber,
        blockIndex: c.blockIndex,
        scale: q.scale,
        qVec: q.qVec,
      };
    });
    const rec: StoredItemEmbeddingRecord = {
      itemId: it.id,
      contentStamp: itemContentStamp(it),
      modelSignature,
      chunks: storedChunks,
      updatedAt: new Date().toISOString(),
    };
    await saveItemEmbeddingRecord(rec);
    existing.set(it.id, rec);
    indexedNow++;
  }

  let totalIndexed = 0;
  for (const it of items) {
    if (existing.has(it.id)) totalIndexed++;
  }
  return { indexedNow, totalIndexed };
}

export async function runHybridSemanticSearch(
  rawQuery: string,
  items: SanchayaItem[],
  filter: SearchContentFilter,
  catalog: KoshCatalog,
  prefs: KoshPrefs,
  session: KoshRuntimeSession,
  opts?: { allowSemantic?: boolean; limit?: number }
): Promise<{ hits: SearchHit[]; usedSemantic: boolean; semanticNote?: string }> {
  const limit = opts?.limit ?? 30;
  const offlineHits = runOfflineBooleanSearch(rawQuery, items, filter, limit);

  const canSemantic =
    opts?.allowSemantic !== false &&
    session.accessMode !== 'locked' &&
    typeof navigator !== 'undefined' &&
    navigator.onLine !== false;

  if (!canSemantic || !rawQuery.trim()) {
    return { hits: offlineHits, usedSemantic: false };
  }

  const recs = await loadAllEmbeddingRecords();
  const itemById = new Map(items.map((it) => [it.id, it]));
  const matchingRecs = items.map((it) => recs.get(it.id)).filter((r): r is StoredItemEmbeddingRecord => Boolean(r));
  if (matchingRecs.length === 0) {
    return {
      hits: offlineHits,
      usedSemantic: false,
      semanticNote: 'Tap "Index Library" to enable conceptual semantic search.',
    };
  }

  try {
    const { vectors, modelSignature } = await koshGenerateEmbeddings(
      [rawQuery],
      catalog,
      prefs,
      session,
      { taskType: 'RETRIEVAL_QUERY' }
    );
    const qVec = vectors[0];
    if (!qVec || qVec.length === 0) return { hits: offlineHits, usedSemantic: false };

    const parsed = parseBooleanQuery(rawQuery);
    const semHits: SearchHit[] = [];

    for (const rec of matchingRecs) {
      if (rec.modelSignature && modelSignature && rec.modelSignature !== modelSignature) continue;
      const item = itemById.get(rec.itemId);
      if (!item) continue;
      for (const ch of rec.chunks) {
        if (filter === 'highlights' && ch.sourceKind !== 'highlight') continue;
        if (filter === 'notes' && ch.sourceKind !== 'note' && ch.sourceKind !== 'voice') continue;
        if (filter === 'summary' && ch.sourceKind !== 'summary') continue;
        const sim = cosineSimQuantized(qVec, ch.qVec);
        if (sim < 0.34) continue;
        semHits.push({
          id: ch.chunkId,
          itemId: item.id,
          itemTitle: item.title,
          materialType: item.materialType,
          vaultId: item.vaultId,
          sourceKind: ch.sourceKind,
          snippet: buildSnippet(ch.text, parsed.highlightTerms),
          fullText: ch.text,
          pageNumber: ch.pageNumber,
          blockIndex: ch.blockIndex,
          score: sim * 10,
          semanticScore: sim,
          matchReason: 'semantic',
        });
      }
    }

    const merged = new Map<string, SearchHit>();
    for (const h of offlineHits) {
      merged.set(`${h.itemId}:${h.sourceKind}:${h.blockIndex ?? h.pageNumber ?? 0}`, h);
    }
    for (const sh of semHits) {
      const key = `${sh.itemId}:${sh.sourceKind}:${sh.blockIndex ?? sh.pageNumber ?? 0}`;
      const ex = merged.get(key);
      if (ex) {
        merged.set(key, {
          ...ex,
          score: ex.score + sh.score * 0.9,
          semanticScore: sh.semanticScore,
          matchReason: 'hybrid',
        });
      } else {
        merged.set(key, sh);
      }
    }

    const combined = Array.from(merged.values()).sort((a, b) => b.score - a.score).slice(0, limit);
    return { hits: combined, usedSemantic: true };
  } catch (err) {
    return {
      hits: offlineHits,
      usedSemantic: false,
      semanticNote: err instanceof Error ? err.message : 'Semantic query fell back to offline search.',
    };
  }
}
