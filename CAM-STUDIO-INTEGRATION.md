# Cam Studio combined candidate — local on Elite

**This is a review build, not either GitHub main branch or a released upgrade.**
App Dev Manwill is the primary home. The integration branch preserves both Git histories:
- FEAI CCWS `e24067e` supplied the online classroom, stage, mixer, slide studio, captions, takes and export features.
- App Dev Manwill `51d2d5f` supplied recorder recovery, protection against empty/late encoder output, and explicit Windows display selection. The Windows Electron compatibility shell is available again alongside the FEAI Rust and Kotlin/Compose sources. Existing App Dev releases/tags and the old Android WebView source remain in their original repository/history; no claims of a finished new Android APK or Rust recorder.

## Try on Elite
1. For the web edition, double-click **Start Private Cam Studio.cmd** and open the local address it prints. It only listens on this PC. Close the command window to stop it.
2. For Windows desktop, run `npm run start:desktop` after installing the separate desktop tooling with `npm --prefix desktop ci`. It opens the local studio; for an online classroom use the web edition on its authorized HTTPS server (not desktop offline).
3. Never share a private window or screen with the teleprompter visible. It is not painted into the canvas but screen capture may include it. Select microphone or computer audio explicitly; a failed mixer can fall back only to an enabled source, and an empty/failed encoder take is not saved.
4. Keep changes local until NTK tells you to publish. No cloud classroom, Firebase configuration, or GitHub release was changed during integration. Do not merge or push before hardware and hosted acceptance.

## Reproduce checks
- `npm run lint`, `npm test`, `npm run test:desktop`, `npm run build`, and `npm run test:classroom`. The classroom smoke test starts a loopback-only server and uses separate host/student local sockets. It verifies join, slide sync and ending the class, not Internet/WebRTC media quality.
- Browser check on Elite recorded built-in sample slides with microphone muted, with no screen or camera sources. It saved one take and exported a 3.817-second **1920×1080 H.264 MP4**. Evidence is under WORKING/QA, not tracked by Git. This does not verify real microphone, system audio, screen permissions, or mobile playback.
- Next acceptance: capture a selected window and microphone on Windows, test normal and failed mixer behavior; test two real devices on a private HTTPS classroom, confirm audio/video, notes sharing and disconnect; check Android compat/native recording independently. Then promote a reviewed local branch to App Dev Manwill first, sync the other copy from the same verified commit, and retain old releases.