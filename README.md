# Sanchaya (`VAYGA-006`)

<p align="center">
  <img src="brand/sanchaya-lockup.png" alt="Sanchaya — Research, Review & Creation Studio" width="320" />
</p>

**Sanchaya** is a calm, offline-first **Research, Review & Creation Studio** inside the **Vayga** family under **Project Sutra**. Designed primarily for **Pixel Fold** and **iPad** (as a Home-Screen PWA and Capacitor native shell), Sanchaya erases file-format friction on import—normalizing web essays, PDFs, EPUBs, videos, and `.ZIP` review packs into one distraction-free study surface connected to **Mandala** and **Manthan**.

---

## Core Architecture

- **4-Screen Flow:** `Shelves & Folders` → `Inside Folder / .ZIP Package` → `100% Full-Screen Viewer (Hidden ‹ Edge Sidebar)` → `Mandala + Manthan Creation Studio`.
- **Format Erasure at Import:** Articles, PDFs, and EPUBs normalize into a unified `SanchayaDoc` structure—opening, folding, highlighting, and sketching identically.
- **Local-First + Optional `G / M / A` Cloud Sync:** No sign-in required by default. Stores locally (`IndexedDB` + `OPFS` on web, or `On My iPad › Sanchaya` in Capacitor). Optional **Google Drive**, **OneDrive**, or **iCloud** vault sync supports dotted-cloud on-demand downloads, *Remove from Device*, *Delete from Cloud*, and safe **Relocate Vault** migration.
- **Auto-Responsive Posture:** Automatically shapes layouts across Phone / Fold Cover, Pixel Fold Unfolded (hinge-safe 2-page spread), and iPad Portrait / Landscape, with stylus (`pointerType === 'pen'`) auto-detection.

## Phased Roadmap

1. **Phase 1 (This Starter):** 4-screen UI shell, Grid/List views with procedural Sutra cover generation, full-screen paper reader (`Aa` Text & Lighting), two-row Word Selection popup (`Copy / Lookup / Search / Translate`), contextualised search, `YantraSketch` canvas overlay, local IndexedDB persistence, and `G / M / A` vault settings UI.
2. **Phase 2:** Embedded YouTube & local video study with synced transcripts, multilingual neural voice narration via `Yantra Kosh`, *Shruti* spoken margin reflections, *Saar Manthan* (`/weave`, `/distill`, `/mirror`), and **Accept / Hold / Reject** synthesis cards.
3. **Phase 3:** `.ZIP` deal/review package ingestion (images, PDFs, spreadsheets, 3D `.GLB` inspection with spatial pins) and reviewed manifest export back to **Anchor**.

## Quick Start (Zero-CLI GitHub Pages Deploy)

1. Once `unpack-starter.yml` finishes unpacking this repo, copy `workflows-templates/deploy-pages.yml` into `.github/workflows/deploy-pages.yml` via the GitHub Web UI.
2. In **Settings → Pages**, set **Source** to **GitHub Actions**.
3. Open `https://vayga.github.io/Sanchaya/` on your **Pixel Fold** or **iPad** and choose **Add to Home Screen**.

## Local Development (Optional)

```bash
npm install
npm run dev
npm run build
```
