# Sanchaya (`VAYGA-006`)

<p align="center">
  <img src="brand/sanchaya-lockup.png" alt="Sanchaya — Universal Reader, Review & Creation Studio" width="320" />
</p>

**Sanchaya** is a calm, offline-first **Library, Shelves, Universal Reader, Bookmarks & Creation Studio** inside **Project-Vayga** under **Project Sutra**.

## What's New in v0.5

- **Clean 3-Layer `Library → Shelves → Materials` Architecture:** Distinct Shelf cards with stacked-folder silhouettes, 2×2 preview mosaics, Rename / Merge / Delete controls, a built-in smart **`Videos`** shelf, a conditional **`Unsorted`** inbox shelf, and an **`All Materials`** Library toggle.
- **Universal Editable Tags & Smart Bundled AI Tagging:** Edit Title, Description, and Tags/Shelves on *any* material (including videos). Kosh auto-tagging uses domain-only topics (banning generic format words like `Reading Room` or `Technical Specification`) and bundles Tags + Blurb + Free AI SVG Cover into a single free-tier-friendly API call when adding untagged, coverless materials.
- **Non-Destructive 3-Tier Cover System + Free Bespoke AI SVG Covers:** Original covers (PDF Page 1, EPUB, YouTube thumbnail, Web hero image) live in their own protected slot and can never be wiped—plus 1-tap **Restore Original Cover**. Generate **$0 Bespoke AI SVG Editorial Covers** via your free Kosh text model, or optionally run paid raster art via OpenRouter's filtered synchronous `/api/v1/images` endpoint (with `:batch` models excluded).
- **Persistent Yantra Kosh Auto-Unlock on Refresh:** Unlocked `.yantra-vault` (Google Drive or local) and redeemed `.yantra-invite` sessions cache their encrypted envelope on-device and automatically re-unlock on reload when *Remember Device* or *Remember Tab* is enabled.
- **Real Notes Composer + Floating Pen & Highlighter Markup Dock:** Write freeform Page or Material notes directly inside `🗒` without selecting text, and tap `✎` to open a bottom markup dock with **Pen**, **Translucent Highlighter** (multiply blend over PDF/article text), **Eraser**, 5 Sutra colors, thickness presets, Undo, and Clear Page.
