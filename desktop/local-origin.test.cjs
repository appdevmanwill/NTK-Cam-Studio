const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { isStudioUrl, resolveStudioAsset } = require('./local-origin.cjs');

test('maps the app shell and root-relative assets under dist', () => {
  const root = path.resolve('dist');
  assert.equal(resolveStudioAsset(root, 'ntkcam://studio/'), path.join(root, 'index.html'));
  assert.equal(resolveStudioAsset(root, 'ntkcam://studio/src/assets/image.png'), path.join(root, 'src', 'assets', 'image.png'));
});
test('rejects foreign origins, credentials, encoded traversal and Windows alternate paths', () => {
  for (const url of ['https://studio/', 'ntkcam://other/', 'ntkcam://someone@studio/', 'ntkcam://studio/%2e%2e%2foutside', 'ntkcam://studio/%5cWindows', 'ntkcam://studio/config%3asecret', 'ntkcam://studio//server']) {
    assert.equal(resolveStudioAsset('dist', url), null, url);
  }
  assert.ok(isStudioUrl('ntkcam://studio'));
  assert.equal(isStudioUrl(undefined), false);
});