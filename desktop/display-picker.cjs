/** Build a fail-closed Electron fallback for systems without a native capture picker. */
function createDisplayHandler({ getWindow, desktopCapturer, Menu, platform }) {
  return async (request, callback) => {
    const win = getWindow();
    const isCurrentWindow = () => win && !win.isDestroyed() &&
      win === getWindow() && win.webContents.mainFrame === request.frame;
    let answered = false;
    const finish = (streams = null) => {
      if (answered) return;
      answered = true;
      try { callback(isCurrentWindow() ? streams : null); } catch {
        // Electron can reject a response if the request's frame closed while the menu was open.
      }
    };
    if (!request.videoRequested || !request.userGesture || !request.frame || !isCurrentWindow()) {
      finish();
      return;
    }
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
      if (!isCurrentWindow() || !sources.length) {
        finish();
        return;
      }
      const items = sources.map((source) => {
        const isScreen = source.id.startsWith('screen:');
        const label = source.name.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120).replaceAll('&', '&&');
        // Windows loopback is device-wide, not scoped to a window. Allow it only as an explicit screen choice.
        const canShareSound = isScreen && request.audioRequested && platform === 'win32';
        const name = `${isScreen ? 'Screen' : 'Window'} · ${label}`;
        return canShareSound ? {
          label: name,
          submenu: [
            { label: 'Share screen without computer audio', click: () => finish({ video: source }) },
            { label: 'Share screen and computer audio', click: () => finish({ video: source, audio: 'loopback' }) },
          ],
        } : { label: name, click: () => finish({ video: source }) };
      });
      const menu = Menu.buildFromTemplate([
        { label: 'Choose what to share', enabled: false },
        { type: 'separator' },
        ...items,
        { type: 'separator' },
        { label: 'Cancel', click: () => finish() },
      ]);
      menu.popup({ window: win, callback: () => finish() });
    } catch {
      finish();
    }
  };
}

module.exports = { createDisplayHandler };
