# Sanchaya Storage & Ingestion Architecture

## 1. Local-First Vault (No Sign-In Required)

- **IndexedDB (`sanchaya_vault_v1`, schema v2):**
  - `state` store: normalized `SanchayaItem` catalog, paragraphs, tags, bookmarks, 4-color highlights, `YantraSketch` vectors, Mandala nodes, and Manthan cards.
  - `blobs` store: original binary blobs for local video playback (`.mp4`/`.webm`) and uploaded files.
- **iPad Capacitor Path:** Uses `@capacitor/filesystem` mapped to `Directory.Documents` (`On My iPad › Sanchaya`).

## 2. Browser-Side Zero-Conversion Import (`src/lib/importer.ts`)

- **PDF (`.pdf`):** Parsed locally using `pdfjs-dist` into clean reading paragraphs; Page 1 is rendered to a compact JPEG cover thumbnail.
- **EPUB (`.epub`):** Unpacked via `jszip`, reading OPF metadata, embedded cover art, and spine XHTML chapters into unified paragraphs.
- **DOCX (`.docx`):** Unpacked via `jszip`, extracting `word/document.xml` text runs.
- **HTML / Markdown / Plain Text:** Cleaned into unified paragraphs.
- **ZIP Packages (`.zip`):** Indexed into a multi-file review bundle preserving inner file sizes and types.
- **Local Video & Images:** Stored directly in the local `blobs` store and playable/viewable offline inside Screen 3.
