# Sanchaya v0.3 Architecture

## 1. Unified Material & Local-First Storage
- Every imported file, web clip, YouTube link, `.ZIP` bundle, or creation is a **Material** (`SanchayaItem`) with an explicit `materialType` badge (`PDF`, `EPUB`, `DOCX`, `WEB`, `YT`, `VIDEO`, `IMAGE`, `ZIP`, `CREATION`).
- IndexedDB (`sanchaya_vault_v1`, schema v3) persists normalized metadata, structured blocks, annotations, sketches, and binary blobs (`blobs` store) locally with zero sign-in required.
- API keys (`sanchaya_keys_v1`) live strictly in device-local storage and talk directly from the browser to OpenRouter.

## 2. Dual-Mode Rendering & Pagination
- **PDF Original Mode:** `pdfjs-dist` renders crisp retina canvases with an aligned transparent text overlay for selection, highlights, search, and Mandala grafting, plus duplex spreads (`Cover` solo, then `2 | 3`, `4 | 5`).
- **Unified Reflow Pagination:** EPUB, DOCX, Web Clips, Markdown, and PDF Reflow Mode render structured headings, lists, blockquotes, and images inside viewport-locked horizontal CSS columns with swipe/tap page turns and real reading progress.

## 3. Combine & Export Engine (`src/lib/exporter.ts`)
- **PDF (`pdf-lib`):** Builds custom cover + TOC + untouched copied pages from source PDFs + clean typeset text chapters and highlights.
- **EPUB (`jszip`):** Generates a standards-compliant EPUB 3.0 package with custom cover art and XHTML chapters.
- **DOCX (`jszip`):** Generates clean OpenXML Word packages styled in `EB Garamond` (no Calibri).
