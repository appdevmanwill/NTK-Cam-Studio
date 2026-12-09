<div align="center">
  <img src="./build-assets/icon.svg" alt="NTK Cam Studio Icon" width="96" height="96" />
  <h1>NTK Cam Studio</h1>
  <p>Record your screen, webcam, slides, and voiceover together, then trim pauses and export finished videos on Windows, Android, or Web.</p>

</div>

## Builds and downloads

This is the [NTK fork](https://github.com/exponentialdegree/NTK-Cam-Studio). Check the [fork’s Releases page](https://github.com/exponentialdegree/NTK-Cam-Studio/releases) for builds published from this repository. The older [upstream v1.0.0 release](https://github.com/appdevmanwill/NTK-Cam-Studio/releases/tag/v1.0.0) has a Windows installer, a portable Windows EXE, and an Android APK. Those upstream files do not contain the latest changes in this fork. The Windows app uses Electron.

## Share only what you intend to record

Choose the specific window or screen in the capture picker. Where the Windows app supplies its own menu, computer sound is available only when you explicitly choose it for a full screen. The microphone remains a separate input.

Teleprompter text is not drawn into the app’s video canvas, but it **can still appear** if you share a display or window that shows it. Share a different window or close the teleprompter, then play back a short test recording before recording anything private.

## Key Features
- **Live Camera & Screen Studio**: Combine your webcam, shared screen or window, PowerPoint/PDF slides, annotations, lower thirds, and background themes in real time.
- **Smart Framing**: Use circular or rectangular webcam frames, auto-centering, background blur/removal, and corner snapping.
- **Teleprompter & Waveform Monitor**: Read presenter notes and watch real-time microphone audio levels. For private notes, follow the screen-sharing guidance above.
- **Fast Post-Recording Editor**: Automatically detect silent pauses or retakes, trim clips on the timeline, and export MP4, WebM, GIF, or WAV audio.
- **Keyboard Shortcuts**: Press `?` on desktop anytime to view quick hotkeys (`V`, `P`, `H`, `A`, `L`, `1`-`4`, and arrow keys).

---

<details>
<summary><strong>For Developers: Folder Map &amp; Build Commands</strong></summary>

### Folder Map

| Folder | Contents |
| :--- | :--- |
| `DEPLOY_MANUAL/` | Local output folder for built installers (`Windows-Installer/`, `Windows-Portable/`, `Android-APK/`). |
| `src/` | React 19 + TypeScript application source code and unit tests. |
| `public/` | Static web icons (`favicon.ico`, `icon-192.png`, `icon-512.png`). |
| `desktop/` | Windows Electron shell (`main.cjs`, `preload.cjs`) and `electron-builder.json` configuration. |
| `android/` | Capacitor + Gradle Android project (`AndroidManifest.xml`, `MainActivity.java`, mipmap icons). |
| `build-assets/` | Master icon artwork (`icon.svg`, `icon.png`, `icon.ico`). |
| `scripts/` | Build automation (`generate-icons.mjs`, `build-windows.mjs`, `build-android.mjs`). |

### Development Commands

| Task | Command |
| :--- | :--- |
| Install dependencies | `npm ci` |
| Start local dev server | `npm run dev` |
| Type-check source code | `npm run lint` |
| Run unit tests | `npm test` |
| Build web bundle (`dist/`) | `npm run build` |
| Build Windows Installer + Portable | `npm run build:win` |
| Build Android APK | `npm run build:android` |
| Build Windows + Android | `npm run build:all` |

</details>
