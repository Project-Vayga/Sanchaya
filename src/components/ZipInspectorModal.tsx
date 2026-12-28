import React, { useEffect, useState } from 'react';
import JSZip from 'jszip';
import * as pdfjsLib from 'pdfjs-dist';
import { loadFileBlob } from '../lib/storage';
import { PdfPageCanvas, type PdfDocHandle } from './PdfPageCanvas';

interface ZipInspectorModalProps {
  itemId: string;
  entryName: string;
  onClose: () => void;
  onExtractToLibrary: (file: File) => Promise<void>;
}

export const ZipInspectorModal: React.FC<ZipInspectorModalProps> = ({
  itemId,
  entryName,
  onClose,
  onExtractToLibrary,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'text' | 'image' | 'pdf' | 'binary'>('text');
  const [textContent, setTextContent] = useState('');
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PdfDocHandle | null>(null);
  const [pdfPage, setPdfPage] = useState(1);
  const [extractedFile, setExtractedFile] = useState<File | null>(null);
  const [extracting, setExtracting] = useState(false);

  useEffect(() => {
    let active = true;
    let objUrl: string | null = null;
    let loadedPdf: PdfDocHandle | null = null;

    const loadEntry = async () => {
      setLoading(true);
      setError(null);
      try {
        const zipBlob = await loadFileBlob(itemId);
        if (!zipBlob) {
          throw new Error('ZIP archive blob is not downloaded locally yet. Sync or re-import this .zip file.');
        }
        const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
        const entry = zip.file(entryName);
        if (!entry) throw new Error(`Could not locate "${entryName}" inside archive.`);

        const baseName = entryName.split('/').pop() || entryName;
        const ext = baseName.split('.').pop()?.toLowerCase() || '';
        const u8 = await entry.async('uint8array');
        if (!active) return;

        const mime =
          ext === 'pdf'
            ? 'application/pdf'
            : ext === 'png'
            ? 'image/png'
            : ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : ext === 'webp'
            ? 'image/webp'
            : ext === 'svg'
            ? 'image/svg+xml'
            : ext === 'html' || ext === 'htm'
            ? 'text/html'
            : 'text/plain';

        const blob = new Blob([u8.slice().buffer], { type: mime });
        setExtractedFile(new File([blob], baseName, { type: mime }));

        if (ext === 'pdf') {
          const doc = await pdfjsLib.getDocument({ data: u8 }).promise;
          if (!active) { doc.destroy(); return; }
          loadedPdf = doc;
          setPdfDoc(doc);
          setPdfPage(1);
          setMode('pdf');
        } else if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext)) {
          objUrl = URL.createObjectURL(blob);
          setImgUrl(objUrl);
          setMode('image');
        } else if (['txt', 'md', 'markdown', 'json', 'csv', 'html', 'htm', 'xml', 'yaml', 'yml', 'ts', 'tsx', 'js', 'py'].includes(ext)) {
          const txt = await entry.async('string');
          setTextContent(txt);
          setMode('text');
        } else {
          setMode('binary');
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to open packed file.');
      }
      if (active) setLoading(false);
    };

    loadEntry();
    return () => {
      active = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
      if (loadedPdf) loadedPdf.destroy();
    };
  }, [itemId, entryName]);

  const handleExtract = async () => {
    if (!extractedFile) return;
    setExtracting(true);
    try {
      await onExtractToLibrary(extractedFile);
      onClose();
    } finally {
      setExtracting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet wide-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: 17 }}>{entryName.split('/').pop()}</h2>
            <div className="row-meta">{entryName}</div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            {extractedFile && (
              <button type="button" className="pill active" onClick={handleExtract} disabled={extracting}>
                {extracting ? 'Extracting…' : '↗ Extract to Library'}
              </button>
            )}
            <button className="icon-btn" onClick={onClose}>✕</button>
          </div>
        </div>

        {loading ? (
          <p className="modal-desc">Unpacking preview from .zip archive…</p>
        ) : error ? (
          <p className="modal-desc" style={{ color: '#b91c1c' }}>✕ {error}</p>
        ) : mode === 'pdf' && pdfDoc ? (
          <div className="form-stack">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <button className="pill" disabled={pdfPage <= 1} onClick={() => setPdfPage((p) => Math.max(1, p - 1))}>← Prev</button>
              <span className="row-meta">Page {pdfPage} of {pdfDoc.numPages}</span>
              <button className="pill" disabled={pdfPage >= pdfDoc.numPages} onClick={() => setPdfPage((p) => Math.min(pdfDoc.numPages, p + 1))}>Next →</button>
            </div>
            <div className="zip-preview-scroll" style={{ display: 'flex', justifyContent: 'center' }}>
              <PdfPageCanvas
                pdfDoc={pdfDoc}
                pageNumber={pdfPage}
                maxWidth={Math.min(720, window.innerWidth - 64)}
                maxHeight={560}
                fitMode="fit-width"
                autoCrop={false}
                zoomScale={1}
                theme="white"
                brightness={100}
              />
            </div>
          </div>
        ) : mode === 'image' && imgUrl ? (
          <div className="zip-preview-scroll" style={{ textAlign: 'center' }}>
            <img src={imgUrl} alt={entryName} style={{ maxWidth: '100%', borderRadius: 8 }} />
          </div>
        ) : mode === 'text' ? (
          <pre className="zip-text-preview">{textContent.slice(0, 60000)}</pre>
        ) : (
          <p className="modal-desc">
            Binary file format. Tap <strong>↗ Extract to Library</strong> above to import it as a standalone Material (supports DOCX, EPUB, MP4, etc.).
          </p>
        )}
      </div>
    </div>
  );
};
