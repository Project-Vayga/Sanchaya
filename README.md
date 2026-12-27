# Sanchaya (`VAYGA-006`)

<p align="center">
  <img src="brand/sanchaya-lockup.png" alt="Sanchaya — Research, Review & Creation Studio" width="320" />
</p>

**Sanchaya** is a calm, offline-first **Research, Review & Creation Studio** inside the **Vayga** family under **Project Sutra**. Designed for **Pixel Fold** and **iPad**, Sanchaya erases file-format friction on import—normalizing `.pdf`, `.epub`, `.docx`, `.txt`, `.md`, `.html`, videos, images, and `.zip` review packages into one distraction-free study surface connected to **Mandala** and **Manthan**.

## Key Capabilities (v0.2)

- **Clean Local-First Library:** Starts empty with zero dummy documents. All imported materials persist locally in IndexedDB (with binary blob storage for videos and source files).
- **Direct Local Drive Import (`+`):** Pick one or multiple files directly from iPad Files, Pixel Fold storage, or desktop drive—supports `.pdf` (via `pdfjs-dist` with automatic Page 1 cover extraction), `.epub` (chapter + cover extraction via `jszip`), `.docx`, `.txt`, `.md`, `.html`, `.mp4`/`.webm`, images, and `.zip` review packages.
- **4-Screen Flow:** `Shelves & Folders` → `Inside Folder / .ZIP Package` → `100% Full-Screen Viewer (Hidden ‹ Edge Sidebar)` → `Mandala + Manthan Creation Studio`.
- **Auto-Responsive Posture:** Automatically adapts across compact cover/phone screens, Pixel Fold Unfolded (2-page spread), and iPad Portrait / Landscape.
