import { getAsset, wordImage, pdfImage, render, blobToDataUrl } from './images.js';
import { CONTENT_MM, PAGE_MM } from './layout.js';

const PX_PER_MM = 300 / 25.4;
const PX_PER_PT = 300 / 72;
const MAX_SIDE = 3000;

const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
const toPng = (canvas) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('the watermark is too large to draw'))), 'image/png'));

function rotatedBox(w, h, angle) {
  const a = (angle * Math.PI) / 180;
  return { width: Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a)), height: Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a)) };
}

function drawRotated(width, height, angle, opacity, draw) {
  const box = rotatedBox(width, height, angle);
  const scale = Math.min(1, MAX_SIDE / Math.max(box.width, box.height));
  const canvas = canvasOf(box.width * scale, box.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.globalAlpha = opacity;
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.scale(scale, scale);
  draw(ctx);
  return { canvas, width: box.width / PX_PER_MM, height: box.height / PX_PER_MM };
}

async function fadedImage(record, opacity) {
  const source = await render(record);
  const scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height));
  const canvas = canvasOf(source.width * scale, source.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.globalAlpha = opacity;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await toPng(canvas);
  return { data: new Uint8Array(await blob.arrayBuffer()), type: 'png', width: canvas.width, height: canvas.height };
}

async function watermarkCanvas(wm, fontStack) {
  if (wm.kind === 'image') {
    const record = wm.image && getAsset(wm.image);
    if (!record) return null;
    const source = await render(record);
    const width = (CONTENT_MM * wm.scale) / 100 * PX_PER_MM;
    const height = (width * source.height) / source.width;
    return drawRotated(width, height, wm.angle, wm.opacity, (ctx) => {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, -width / 2, -height / 2, width, height);
    });
  }
  const text = wm.text.trim();
  if (!text) return null;
  const font = `${wm.bold ? 700 : 400} ${wm.size * PX_PER_PT}px ${fontStack}`;
  const probe = canvasOf(1, 1).getContext('2d');
  probe.font = font;
  const width = probe.measureText(text).width;
  const height = wm.size * PX_PER_PT * 1.25;
  return drawRotated(width, height, wm.angle, wm.opacity, (ctx) => {
    ctx.font = font;
    ctx.fillStyle = wm.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, 0);
  });
}

let watermarkCache = { key: null, value: null };

async function watermark(layout, fontStack) {
  const wm = layout.features.watermark;
  if (!wm.enabled) return null;
  const key = JSON.stringify([wm, fontStack]);
  if (watermarkCache.key !== key) {
    const drawn = await watermarkCanvas(wm, fontStack);
    watermarkCache = { key, value: drawn && { blob: await toPng(drawn.canvas), width: drawn.width, height: drawn.height } };
  }
  return watermarkCache.value;
}

function bandImages(layout, kind) {
  return layout[kind].images.map((img) => ({ img, record: getAsset(img.id) })).filter(({ record }) => record);
}

export async function exportAssets(layout, fontStack, target) {
  const encode = async (record, opacity) => {
    const word = opacity < 1 ? await fadedImage(record, opacity) : await wordImage(record);
    return target === 'pdf' ? pdfImage(word) : word;
  };
  const out = {};
  for (const kind of ['header', 'footer']) {
    out[kind] = [];
    for (const { img, record } of bandImages(layout, kind)) {
      out[kind].push({ ...(await encode(record, img.opacity)), x: img.x, y: img.y, width: img.width, height: (img.width * record.height) / record.width });
    }
  }
  const wm = await watermark(layout, fontStack);
  out.watermark = wm && {
    width: wm.width,
    height: wm.height,
    ...(target === 'pdf' ? { url: await blobToDataUrl(wm.blob) } : { data: new Uint8Array(await wm.blob.arrayBuffer()) }),
  };
  return out;
}

let tileCache = { key: null, url: null };

export async function previewWatermark(layout, fontStack) {
  const wm = await watermark(layout, fontStack);
  if (!wm) return null;
  if (tileCache.key === watermarkCache.key) return tileCache.url;
  const k = 3;
  const tile = canvasOf(PAGE_MM.width * k, PAGE_MM.height * k);
  const bitmap = await createImageBitmap(wm.blob);
  tile.getContext('2d').drawImage(bitmap, (tile.width - wm.width * k) / 2, (tile.height - wm.height * k) / 2, wm.width * k, wm.height * k);
  bitmap.close();
  if (tileCache.url) URL.revokeObjectURL(tileCache.url);
  tileCache = { key: watermarkCache.key, url: URL.createObjectURL(await toPng(tile)) };
  return tileCache.url;
}
