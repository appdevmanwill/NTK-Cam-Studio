> **Combined edition (local review):** See [Cam Studio integration and acceptance](CAM-STUDIO-INTEGRATION.md). The web classroom and Electron Windows compatibility are distinct; the native Rust/Kotlin recording work remains in progress.

<div align="center">
  <img src="./build-assets/icon.svg" alt="NTK Cam Studio Icon" width="96" height="96" />
  <h1>NTK Cam Studio</h1>
  <p>All-in-one video presentation, screen recording, editing, and zero-login live tutoring studio with Web/PWA, true-native Rust PC (Windows &amp; Linux), and true-native Android (Kotlin + Jetpack Compose) targets.</p>
</div>

---

## Highlights
- **Studio Noir & Daylight Atelier UX**: Calm ~80% stage focus with `Plus Jakarta Sans` + `JetBrains Mono`, 3-mode workspace (**Stage**, **Slide Studio**, **Takes & Export**), Instant-Polish Presets (*Solo Explainer*, *Slide Walkthrough*, *Live Class*, *Cam Only*), and plain-language labels paired alongside exact technical readouts.
- **Stage Layouts, Smart Auto-Zoom & Broadcast Tools**: 4 live layouts (`1–4` hotkeys), `16:9` / `9:16` / `1:1`, `360p–4K`, **Clean Feed** (`F` / `Esc`), **Smart Auto-Zoom** (*Off / Subtle / Dynamic*) with editable keyframes, **Preview vs. Program** staging bar, and **Virtual Camera / Clean Program Output**.
- **Slide Studio & Multi-Format Import**: `.pptx` (with speaker notes extraction), `.pdf`, images, video slides, WYSIWYG 1080p slide creator, per-slide transitions, **Smart Auto-Advance**, and color correction.
- **Pro Audio Mixer & DSP**: Mic, System Audio, and BGM channels, Auto-Ducking, Auto-Normalization (`-3 dB`), Noise Suppression (hardware + 85 Hz HPF), and Noise Gate (`-60` to `-20 dBFS`) with live `OPEN`/`GATED` LED.
- **Post-Recording Takes & Export**: Persistent IndexedDB takes, **Multi-Take Stitcher** with animated intro/outro bumpers, waveform silence/retake cleanup, **Chapters**, **Zoom Keyframes**, **Bubble Reframe**, **Transcript Filler Cleanup**, Karaoke Captions (`.srt`/`.vtt`), Performance Summary, and MP4/WebM/MKV/GIF export.
- **Zero-Login Live Classroom (`/ws/classroom` v1)**: 6-character room code & QR/link join, WebRTC stream + live slide sync, Q&A, raise-hand queue, live polls, reactions, shared slide notes, and server-authorized **Co-Pilot** stage controls.

---

## True-Native Architecture (Zero Electron)

| Target | Path | Stack |
| :--- | :--- | :--- |
| **Web + Installable PWA** | `src/`, `server.ts` | React 19, TypeScript, Tailwind CSS v4, Vite 8, Express + `/ws/classroom` WebSocket signaling |
| **True-Native PC (Windows & Linux)** | `native/desktop-rust/` | Rust workspace (`ntk-core` shared protocol/schema crate + `ntk-desktop` with `wgpu`, `eframe`, `cpal`, Windows Graphics Capture, Linux Wayland `xdg-desktop-portal`/PipeWire & X11) |
| **True-Native Android** | `android/` | Kotlin + Jetpack Compose (Material 3, single-activity ViewModel, CameraX, Android 14+ foreground service for `mediaProjection`/`camera`/`microphone`, Android 10+ `AudioPlaybackCapture`, thermal guardrails) |
| **Protocol & Handoff Spec** | `docs/NATIVE_PROTOCOL_AND_HANDOFF.md` | Versioned `/ws/classroom` v1, `.ntkstudio.json` v1, `TakeMetadata`, module status matrix, and cross-platform parity checklist |
| **Beginner’s Guide** | `docs/BEGINNER_TUTORIAL.md` | Plain-language walkthrough for initial camera/mic setup, the 3 workspaces, first recording, and project backup/export |

---

## Development Commands

| Task | Command |
| :--- | :--- |
| Install dependencies | `npm install` |
| Start local dev server (`:3000`) | `npm run dev` |
| Type-check TypeScript | `npm run lint` |
| Run unit test suite | `npm test` |
| Build production Web/PWA bundle | `npm run build` |
| Build True-Native PC (Rust) | `npm run build:desktop-native` |
| Build True-Native Android (Gradle) | `npm run build:android-native` |

> **Environment & External Services:** Copy `.env.example` for optional WebRTC TURN/SFU scaling (`VITE_WEBRTC_TURN_URL`, `VITE_WEBRTC_TURN_USERNAME`, `VITE_WEBRTC_TURN_CREDENTIAL`, `VITE_WEBRTC_SFU_ENDPOINT`). Firebase Auth/Firestore configuration lives in `firebase-applet-config.json` and `firestore.rules`. See `docs/NATIVE_PROTOCOL_AND_HANDOFF.md` for Linux `v4l2loopback`, Windows WGC/MFVCam, and Android 14+ foreground-capture setup.
