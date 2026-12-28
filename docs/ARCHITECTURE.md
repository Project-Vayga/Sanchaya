# Sanchaya v0.4 Architecture

1. **Yantra Kosh Shared Key & Model Layer (`src/lib/kosh*.ts`):** Compatible with `Project-Yantra/yantra-kosh` (`catalog.json` v2.0.0) and Saar's `.yantra-vault` v2.0 encrypted envelope (`PBKDF2` 250k + `AES-GCM-256`, `labKeys` payload, `YantraVault` Drive folder), plus scoped encrypted `.yantra-invite` shared access tokens.
2. **Reading Room vs. Bookmarks Separation:** `items` (full offline Materials) and `bookmarks` (lightweight link queue with 1-tap `↓ Download & Move to Reading Room`).
3. **Device-Aware Dual-Mode Reader + Apple Page Curl:** Aspect-ratio aware posture (`Pixel Fold -> 1-page`, `iPad Portrait -> 1-page`, `iPad Landscape -> 2-page duplex`), Fit-Width default + Auto-Crop Margins + Retina Pinch/Double-Tap Zoom + interactive diagonal Page Curl.
4. **Straight X Clipper + Inline Formatter:** Dedicated `fxtwitter`/`vxtwitter` extraction with automatic linked-article follow, login-wall guard, and inline block formatter/editor.
