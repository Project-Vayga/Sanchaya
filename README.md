# Sanchaya (`VAYGA-006`) — v1.0

<p align="center">
  <img src="brand/sanchaya-lockup.png" alt="Sanchaya — Universal Reader, Review & Creation Studio" width="320" />
</p>

**Sanchaya** is a calm, offline-first **Library, Shelves, Universal Reader, Sketchpad, Shruti Voice Reflections, Manthan Synthesis, Google Drive Sync & Android Capacitor App** inside **Project-Vayga** under **Project Sutra**.

## What's New in v1.0

- **Bulletproof Formatting Sync (`contentUpdatedAt`) & Morphing Save Bar:** Decouples content/format edits from read-position timestamps (`lastOpenedAt`) so formatted articles always sync cleanly from Pixel Fold to iPad—and triggers immediate Google Drive push from a sticky top **Sage Green `✓ Save Format & Sync`** button.
- **Table of Contents / Outline Drawer (`📑`):** Native PDF outline bookmarks (`pdfDoc.getOutline()`) and reflowed `H1/H2/H3` section jump list inside the Reader rail & HUD.
- **Offline Diagram Caching & Interactive `.ZIP` Review Packs:** Automatically caches clipped diagrams/images for offline flight reading (100% CORS-free in the Android APK), and lets you preview or extract any PDF, image, or text file inside imported `.zip` packs.
- **Enhanced Voice Narration (`🎧`) + *Shruti* Spoken Reflections (`🎙`) + Live *Manthan* Synthesis:** Passage-by-passage Play/Pause/Resume/Prev/Next with active-paragraph tracking, Sarvam Bulbul TTS option, 30-second Shruti voice notes with Sarvam Saaras v4 (`codemix`) / Whisper transcription, and live Kosh Manthan synthesis cards.
- **Zero-CLI Android APK Builder (`workflows-templates/build-android.yml`):** Capacitor 7 Android shell with `CapacitorHttp` (CORS-free clipping) and native Android Share Sheet (`ACTION_SEND`) support—compile and download your sideload-ready APK directly from GitHub Actions.
