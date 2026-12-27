# Sanchaya Storage & Sync Architecture

## 1. Local-First Default (No Sign-In Required)

- **Web / Home-Screen PWA:** Stores normalized document metadata, tags, bookmarks, highlights, and sketches in `IndexedDB` (`sanchaya_vault_v1`), with heavy binaries (`.epub`, `.pdf`, `.mp4`, `.glb`, `.opus`) targeted for `OPFS` (`navigator.storage.getDirectory()`). Requests `navigator.storage.persist()` on startup.
- **iPad Capacitor Wrapper:** Uses `@capacitor/filesystem` mapped to `Directory.Documents` with `UIFileSharingEnabled = true` and `LSSupportsOpeningDocumentsInPlace = true` so the vault appears cleanly under **`On My iPad › Sanchaya`**.

## 2. Optional Cloud Vault (`G / M / A`)

| Provider | Auth | Default Cloud Path |
|---|---|---|
| Google (`G`) | OAuth 2.0 PKCE | `My Drive/.yantra-vault/sanchaya/` |
| Microsoft (`M`) | MSAL OAuth 2.0 PKCE | `Apps/YantraVault/sanchaya/` |
| Apple (`A`) | Sign in with Apple + CloudKit | `iCloud.sutra.sanchaya` Private DB |

## 3. Per-Item Delta Package (`doc_<id>/`)

- `source.<ext>` — Immutable original file (`.pdf`, `.epub`, `.html.gz`, `.mp4`, `.zip`), downloaded lazily on demand when tapping the **dotted cloud** indicator.
- `content.sdoc.json` — Unified Sanchaya Document structure for format-agnostic rendering and instant offline search.
- `state.json` — Lightweight (<5 KB) reading position, bookmarks, 4-color highlights, typed notes, tags, and paragraph-anchored `YantraSketch` vectors.
- `cover.webp` — Native hero art or cached AI/procedural editorial cover.
- `audio/` — Cached neural voice narration (`.opus`) and Phase 2 *Shruti* voice notes.
