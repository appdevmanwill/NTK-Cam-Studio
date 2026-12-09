const test = require('node:test');
const assert = require('node:assert/strict');
const { createDisplayHandler } = require('./display-picker.cjs');

const screen = { id: 'screen:0:0', name: 'Display A' };
const windowSource = { id: 'window:1:0', name: 'Notes & slides' };
const setup = (platform = 'win32') => {
  const responses = [];
  const frame = {};
  const win = { isDestroyed: () => false, webContents: { mainFrame: frame } };
  const run = createDisplayHandler({
    getWindow: () => win, platform,
    desktopCapturer: { getSources: async () => [screen, windowSource] },
    Menu: { buildFromTemplate(items) {
      return { popup(options) { win.items = items; win.close = options.callback; } };
    } },
  });
  return { win, responses, request: (patch = {}) => run({ frame, userGesture: true, videoRequested: true, audioRequested: true, ...patch }, (result) => responses.push(result)) };
};

test('requires explicit selection; dismissal denies capture', async () => {
  const { win, responses, request } = setup();
  await request();
  assert.deepEqual(responses, []);
  win.close();
  assert.deepEqual(responses, [null]);
});
test('selected screen shares computer audio only after the explicit audio choice', async () => {
  for (const audio of [false, true]) {
    const { win, responses, request } = setup();
    await request();
    win.items[2].submenu[audio ? 1 : 0].click();
    win.close();
    assert.deepEqual(responses, [{ video: screen, ...(audio ? { audio: 'loopback' } : {}) }]);
  }
});
test('selection of a specific window does not grant whole-computer audio', async () => {
  const { win, responses, request } = setup();
  await request();
  win.items[3].click();
  assert.deepEqual(responses, [{ video: windowSource }]);
});
test('new renderer frame or request without a user gesture is denied', async () => {
  const { win, responses, request } = setup();
  await request({ userGesture: false });
  assert.equal(win.items, undefined);
  await request();
  win.webContents.mainFrame = {};
  win.items[3].click();
  assert.deepEqual(responses, [null, null]);
});
