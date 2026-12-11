import { normalizeLayout } from './layout.js';

export const PROJECT_FILE = 'md-to-word.json';
export const PROJECT_FORMAT = 'md-to-word-project';
export const PROJECT_VERSION = 1;

const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/bmp': 'bmp' };
const ASSET_DIR = 'layout-assets/';

export function assetPath(id, type) {
  return `${ASSET_DIR}${id.replace(/[^\w-]/g, '')}.${EXTENSIONS[type] || 'img'}`;
}

export function projectManifest({ document, layout, theme, assets }) {
  return JSON.stringify({
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    document,
    layout,
    theme,
    assets: Object.fromEntries(assets.map(({ id, path }) => [id, path])),
  }, null, 2);
}

export function readManifest(text, hasFile) {
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error('its settings file is not valid JSON'); }
  if (!raw || typeof raw !== 'object' || raw.format !== PROJECT_FORMAT) throw new Error('its settings file is not a Markdown to Word project');
  if (!Number.isInteger(raw.version) || raw.version < 1) throw new Error('its settings file has no valid version');
  if (raw.version > PROJECT_VERSION) throw new Error('it was saved by a newer version of this app');
  const assets = new Map();
  for (const [id, path] of Object.entries(raw.assets && typeof raw.assets === 'object' ? raw.assets : {})) {
    if (typeof path === 'string' && path.startsWith(ASSET_DIR) && !path.includes('..') && hasFile(path)) assets.set(id, path);
  }
  return {
    document: typeof raw.document === 'string' ? raw.document : '',
    layout: normalizeLayout(raw.layout),
    theme: raw.theme && typeof raw.theme === 'object' ? raw.theme : null,
    assets,
  };
}

export function remapLayoutAssets(layout, ids) {
  const next = JSON.parse(JSON.stringify(layout));
  const swap = (id) => (ids.has(id) ? ids.get(id) : null);
  for (const kind of ['header', 'footer']) next[kind].images = next[kind].images.filter((img) => ids.has(img.id)).map((img) => ({ ...img, id: swap(img.id) }));
  next.features.watermark.image = swap(next.features.watermark.image);
  return normalizeLayout(next);
}
