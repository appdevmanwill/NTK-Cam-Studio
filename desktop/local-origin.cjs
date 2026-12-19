const path = require('node:path');

function studioUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'ntkcam:' && url.hostname === 'studio' &&
        !url.port && !url.username && !url.password) return url;
  } catch {}
  return null;
}
function isStudioUrl(raw) {
  return studioUrl(raw) !== null;
}

/** Map only packaged assets; never hand arbitrary local paths to Electron. */
function resolveStudioAsset(root, raw) {
  const url = studioUrl(raw);
  if (!url) return null;
  let decoded;
  try { decoded = decodeURIComponent(url.pathname); } catch { return null; }
  if (!decoded.startsWith('/') || decoded.startsWith('//') || /[\\:\x00-\x1f]/.test(decoded)) return null;
  const parts = decoded.slice(1).split('/');
  if (parts.some(part => part === '.' || part === '..' || /[. ]$/.test(part))) return null;
  return path.join(root, decoded === '/' || decoded.endsWith('/') ? path.join(...parts, 'index.html') : path.join(...parts));
}

module.exports = { isStudioUrl, resolveStudioAsset };