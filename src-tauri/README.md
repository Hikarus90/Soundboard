# HikaSound Desktop (Tauri v2 · Windows)

This directory contains the native Windows desktop wrapper for **HikaSound**.

## Included features
- Lightweight Windows installers (`.exe` NSIS & `.msi`) using WebView2
- Native persistent audio routing config (`hikasound-desktop.json` inside `%APPDATA%`) that restores your saved output device (e.g. VB-Cable) even if Windows changes device IDs
- System-wide global hotkeys while gaming (`Ctrl+Shift + key`, `Alt + key`, or `F1–F12` directly)
- One-click launcher for Windows Sound settings (`ms-settings:sound`) and OS-level VB-Cable detection

## Option 1 — Build `.exe` / `.msi` automatically via GitHub Actions (no Rust needed)
1. Push this project to GitHub.
2. On GitHub, create `.github/workflows/build-windows.yml` pasting the contents of `src-tauri/build-windows.yml.template` (this avoids needing the `workflows` OAuth scope during initial sync).
3. Open **Actions → Build Windows Installer (Tauri) → Run workflow** (or push a tag like `v0.1.0`).
4. Download `HikaSound-Windows-Installers` containing the `.exe` and `.msi` installers.

## Option 2 — Build locally on Windows
Prerequisites: Node.js 22+, Rust (`rustup`), Visual Studio C++ Build Tools (Desktop development with C++), and WebView2 Runtime.

```bash
npm install
npm run tauri:dev    # live desktop preview
npm run tauri:build  # produces .exe and .msi in src-tauri/target/release/bundle/
```

## Notes on API routes
For YouTube audio extraction and Discord bot uploads inside the standalone desktop binary, set `VITE_API_BASE_URL` to your deployed HikaSound server URL when running `npm run tauri:build`.
