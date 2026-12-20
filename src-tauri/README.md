# HikaSound Desktop (Tauri v2)

Native desktop client for HikaSound. The same React UI as the web version, plus
a local media engine written in Rust, so the desktop app needs **no HikaSound
server** for YouTube clipping.

## How it works

| Feature | Web version | Desktop version |
| --- | --- | --- |
| YouTube audio | Server downloads it (often blocked by YouTube's anti-bot checks on cloud IPs) | The user's own PC downloads it with a private copy of [yt-dlp](https://github.com/yt-dlp/yt-dlp) (`src/youtube.rs`) |
| Cutting / MP3 | ffmpeg on the server | Pure Rust: Symphonia decodes AAC/MP3, LAME encodes MP3 (`src/audio.rs`) |
| Recordings & local files | Uploaded to the server to be cut | Decoded in the web view, MP3-encoded in Rust (`clip_from_pcm`) |
| Sounds in Discord calls | Virtual cable (VB-Cable) via `setSinkId` | Same, plus global hotkeys and VB-Cable detection |
| Google sign-in | Firebase popup | System browser + loopback OAuth with PKCE (`src/google_auth.rs`), then Firebase `signInWithCredential`: same account and cloud data |
| Discord setup | Manual VB-Cable install + manual Discord settings | One button (`src/discord_setup.rs`): installs VB-Cable (one UAC prompt), routes output + real mic to the cable, sets CABLE Output as the Windows default mic (restored on exit) |
| Account, boards, community | Firebase | Firebase (unchanged) |

### Local media engine

- On first use the app downloads `yt-dlp` and `qjs` (QuickJS-NG, the small
  JavaScript runtime YouTube now requires) from their official GitHub releases
  into `%LOCALAPPDATA%\com.hikasound.desktop\bin`.
- yt-dlp updates itself once a day, and once more whenever an extraction fails.
- Audio-only tracks (AAC `m4a`) are cached in the app cache folder for 3 days,
  so moving the selection and re-cutting is instant.
- Frontend entry point: `src/lib/localMedia.ts`; it is used only when
  `isTauriApp()` is true, so the web version keeps using the server routes.

## Build the Windows installer on GitHub (no tools needed)

The workflow `.github/workflows/build-windows.yml` builds the NSIS `.exe`
installer. It runs on every push to `main`, on `v*` tags, and manually from
**Actions → Build Windows Installer (Tauri) → Run workflow**. The result is
the `HikaSound-Windows-Installers` artifact on the run page.

## Releases and auto-update

Run the workflow manually with **publish** ticked to create the GitHub Release
`v<version>` (version from `tauri.conf.json`, which must be raised first). The
release holds the installer, its `.sig`, a stable `HikaSound-Setup.exe` and
`latest.json`. Installed apps read
`releases/latest/download/latest.json` at startup (tauri-plugin-updater) and
show an "Update now" banner. Updates are signed with the minisign key in the
`TAURI_SIGNING_PRIVATE_KEY` secret (no password); the public key is in
`plugins.updater.pubkey`. Before installing, the app calls
`prepare_for_update` so Windows gets its own default mic back; Discord mode
turns on again when the app reopens.

## Build locally

Prerequisites: Node.js 22+, Rust (`rustup`), and on Windows the Visual Studio
C++ Build Tools ("Desktop development with C++").

```bash
npm ci
npm run tauri:dev    # live desktop preview (starts the web dev server too)
npm run tauri:build  # installers in src-tauri/target/release/bundle/
cd src-tauri && cargo test --lib   # media engine tests
```

## Notes for a public release

- **Code signing**: installers are unsigned, so Windows SmartScreen warns on
  first launch. A code-signing certificate removes the warning.
- **Google sign-in**: needs an OAuth client of type *Desktop app* in the
  Firebase project's Google Cloud project, passed to the build as the
  `HIKASOUND_GOOGLE_CLIENT_ID` / `HIKASOUND_GOOGLE_CLIENT_SECRET` repository
  secrets (see `GUIDA.md`, Parte A). The OAuth consent screen must be
  published for users other than test users.
- **Default microphone switch** uses the undocumented `IPolicyConfig` COM
  interface (as SoundSwitch/NirCmd do). A signed virtual audio driver of our
  own would remove the VB-Cable dependency at scale.
- **Licences**: yt-dlp is Unlicense, QuickJS-NG is MIT, LAME is LGPL (linked
  statically: a public release must follow LGPL terms or link it dynamically),
  VB-Cable cannot be redistributed without a licence from VB-Audio.
- **YouTube Terms of Service** forbid downloading content outside their player.
  Fine for a private tool among friends; a large public release, especially
  through app stores, needs a legal check.
