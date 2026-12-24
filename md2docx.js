// Markdown to Word (.docx) conversion, running entirely in the browser.
//
// markdownToDocx(markdown, options) returns { doc, notes, hasToc }:
//   docx           the docx library namespace (window.docx in the browser)
//   title          title to use when the Markdown has no single "# Title"
//   renderDiagram  async (mermaidCode) => { data: Uint8Array (PNG), width, height } in CSS pixels
//   theme          element colors and fonts from theme.js resolveTheme(); defaults to the Navy theme
//   loadImage      async (src) => { data, type, width, height, docWidth, fallback? } for each ![image](src)
//   layout         page layout from layout.js normalizeLayout(): header, footer, page numbers and features
//   assets         layout images from layout-assets.js: { header, footer, watermark }
//   fileName       name used by the {file} header and footer token

import { seeThrough } from './theme.js';
import { PAGE_MM, BANDS, normalizeLayout, templateValues, bandSlots, pageLabelParts, formatNumber, controlTables } from './layout.js';

// ---------- Default theme (Navy) ----------
const NAVY = '1F3864';
const ACCENT = '2E5C9A';
const TEXT = '262626';
const MUTED = '6B7280';
const LINK = '1F5FAD';
const RULE = 'C9D2DE';
const CODE_FILL = 'F4F6F8';
const CODE_BORDER = 'D0D7DE';
const INLINE_CODE_FILL = 'EEF1F5';
const BAND = 'F5F7FA';
const KEY_FILL = 'EAF0F7';
const FONT = 'Calibri';
const MONO = 'Consolas';

const PAGE_W = 11906; // A4
const PAGE_H = 16838;
const MARGIN_X = 1134; // 2 cm
export const CONTENT_W = PAGE_W - 2 * MARGIN_X; // 9638
export const CONTENT_PX = Math.floor((CONTENT_W / 1440) * 96); // 642
const MAX_IMAGE_H = 860; // tallest image or diagram that fits on a page, in px

// ---------- Markdown block parser ----------
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (s[i] === '|') { cells.push(cur.trim()); cur = ''; continue; }
    cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

const isSep = (l) => l.includes('-') && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l.trim());
export const listRe = /^(\s*)([*+-]|\d+[.)])\s+(.*)$/;
const MAX_LIST_NUMBER = 999999999;
export const fenceRe = /^\s*(```+|~~~+)\s*([\w+-]*)/;
export const headingRe = /^\s{0,3}(#{1,6})\s+(.*?)(\s+#+)?\s*$/;
const hrRe = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const quoteRe = /^\s{0,3}>/;
const alignMarker = '<!--\\s*align\\s*:?\\s*(left|center|right|justify)\\s*-->';
export const alignRe = new RegExp(`^\\s{0,3}${alignMarker}\\s*$`, 'i');
export const inlineAlignRe = new RegExp(`\\s*${alignMarker}\\s*`, 'gi');
const pageBreakRe = /^\s{0,3}(<!--\s*page\s*-?break\s*-->|\\(newpage|pagebreak))\s*$/i;
const isTableStart = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && isSep(lines[i + 1]);
export const isBlockStart = (lines, i) => fenceRe.test(lines[i]) || pageBreakRe.test(lines[i]) || alignRe.test(lines[i]) || headingRe.test(lines[i]) || hrRe.test(lines[i]) ||
  quoteRe.test(lines[i]) || lines[i].trim().startsWith('|') || isTableStart(lines, i);

export function splitAlign(text) {
  let align;
  const rest = text.replace(inlineAlignRe, (_, a) => { align = a.toLowerCase(); return ' '; }).trim();
  return { text: rest, align };
}

export function stripCustomTags(markdown) {
  let fence = null;
  let dropped = false;
  const out = [];
  for (const line of markdown.split('\n')) {
    const m = fenceRe.exec(line);
    if (fence) { if (line.trim() === fence) fence = null; out.push(line); continue; }
    if (alignRe.test(line) || pageBreakRe.test(line)) { dropped = true; continue; }
    if (dropped && !line.trim() && (!out.length || !out[out.length - 1].trim())) continue;
    dropped = false;
    if (m) fence = m[1];
    out.push(fence ? line : line.replace(inlineAlignRe, (all, _, at, str) => (at > 0 && at + all.length < str.length ? ' ' : '')));
  }
  return out.join('\n');
}

export function parseBlocks(lines) {
  const blocks = [];
  let align = null;
  let alignAt = 0;
  const attachAlign = () => {
    while (alignAt < blocks.length && blocks[alignAt].type === 'pagebreak') alignAt++;
    if (align && alignAt < blocks.length) { blocks[alignAt].align ||= align; align = null; }
  };
  let i = 0;
  while (i < lines.length) {
    attachAlign();
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m;
    if ((m = alignRe.exec(line))) { align = m[1].toLowerCase(); alignAt = blocks.length; i++; continue; }
    if ((m = fenceRe.exec(line))) {
      const fence = m[1];
      const lang = m[2].toLowerCase();
      const body = [];
      i++;
      while (i < lines.length && lines[i].trim() !== fence) body.push(lines[i++]);
      i++;
      blocks.push({ type: lang === 'mermaid' ? 'mermaid' : 'code', lang, lines: body });
      continue;
    }
    if ((m = headingRe.exec(line))) {
      blocks.push({ type: 'heading', level: m[1].length, ...splitAlign(m[2]), line: i });
      i++;
      continue;
    }
    if (hrRe.test(line)) { blocks.push({ type: 'hr' }); i++; continue; }
    if (pageBreakRe.test(line)) { blocks.push({ type: 'pagebreak' }); i++; continue; }
    if (isTableStart(lines, i)) {
      const header = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map((c) =>
        c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left');
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(splitRow(lines[i++]));
      blocks.push({ type: 'table', header, aligns, rows });
      continue;
    }
    if (quoteRe.test(line)) {
      const inner = [];
      while (i < lines.length && quoteRe.test(lines[i])) inner.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
      blocks.push({ type: 'quote', blocks: parseBlocks(inner) });
      continue;
    }
    if (listRe.test(line)) {
      const items = [];
      const indents = []; // indent of each open nesting level
      while (i < lines.length) {
        const l = lines[i];
        if ((m = listRe.exec(l))) {
          const ind = m[1].length;
          while (indents.length && indents[indents.length - 1] > ind) indents.pop();
          if (!indents.length || indents[indents.length - 1] < ind) indents.push(ind);
          items.push({ level: Math.min(2, indents.length - 1), ordered: /\d/.test(m[2]), number: /\d/.test(m[2]) ? Math.min(parseInt(m[2], 10), MAX_LIST_NUMBER) : undefined, ...splitAlign(m[3]) });
          i++;
        } else if (l.trim() && !isBlockStart(lines, i)) {
          const last = items[items.length - 1];
          const more = splitAlign(l);
          last.text += ' ' + more.text; // wrapped continuation line
          last.align = more.align || last.align;
          i++;
        } else if (!l.trim()) {
          let j = i;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && listRe.test(lines[j])) i = j; // loose list: blank lines between items
          else break;
        } else break;
      }
      blocks.push({ type: 'list', items });
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i) && !listRe.test(lines[i])) para.push(lines[i++].trim());
    if (!para.length) para.push(lines[i++].trim()); // stray line that looks like a block start but isn't one
    blocks.push({ type: 'para', ...splitAlign(para.join(' ')) });
  }
  attachAlign();
  return blocks;
}

// ---------- Inline parser ----------
export function parseInline(s, st = {}) {
  const out = [];
  let buf = '';
  const flush = () => { if (buf) { out.push({ ...st, text: buf }); buf = ''; } };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && /[\\`*_[\]()#|>-]/.test(s[i + 1] || '')) { buf += s[i + 1]; i += 2; continue; }
    if (c === '`') {
      const j = s.indexOf('`', i + 1);
      if (j > i) { flush(); out.push({ ...st, code: true, text: s.slice(i + 1, j) }); i = j + 1; continue; }
    }
    if (s.startsWith('**', i)) {
      const j = s.indexOf('**', i + 2);
      if (j > i + 1) { flush(); out.push(...parseInline(s.slice(i + 2, j), { ...st, bold: true })); i = j + 2; continue; }
    }
    if (c === '*' && s[i + 1] && s[i + 1] !== ' ') {
      const j = s.indexOf('*', i + 1);
      if (j > i + 1) { flush(); out.push(...parseInline(s.slice(i + 1, j), { ...st, italic: true })); i = j + 1; continue; }
    }
    if (s.startsWith('~~', i)) {
      const j = s.indexOf('~~', i + 2);
      if (j > i + 1) { flush(); out.push(...parseInline(s.slice(i + 2, j), { ...st, strike: true })); i = j + 2; continue; }
    }
    if (c === '<') {
      const br = /^<br\s*\/?>/i.exec(s.slice(i));
      if (br) { flush(); out.push({ ...st, br: true, text: '' }); i += br[0].length; continue; }
      const auto = /^<(https?:\/\/[^>\s]+)>/.exec(s.slice(i));
      if (auto) { flush(); out.push({ ...st, link: auto[1], text: auto[1] }); i += auto[0].length; continue; }
    }
    if (c === '!' && s[i + 1] === '[') {
      // ![alt](src "title"); the src may be wrapped in <> when it contains spaces.
      const m = /^!\[([^\]]*)\]\(\s*(?:<([^>]*)>|([^)\s]*))(?:\s+["']([^"']*)["'])?\s*\)/.exec(s.slice(i));
      if (m) { flush(); out.push({ ...st, image: true, alt: m[1], src: m[2] ?? m[3], title: m[4] || '', text: m[1] }); i += m[0].length; continue; }
    }
    if (c === '[') {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(s.slice(i));
      if (m) { flush(); out.push(...parseInline(m[1], { ...st, link: m[2] })); i += m[0].length; continue; }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

export const plain = (s) => parseInline(s).map((x) => x.text).join('');

export const isContents = (b) => b.type === 'heading' && /^(table of )?contents$/i.test(plain(b.text).trim());
const baseSlug = (t) => plain(t).trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

export function analyzeDocument(markdown, fallbackTitle = 'Document') {
  const md = markdown.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const blocks = parseBlocks(md.split('\n'));
  const slugCount = new Map();
  for (const b of blocks) {
    if (b.type !== 'heading') continue;
    const base = baseSlug(b.text);
    const n = slugCount.get(base) || 0;
    slugCount.set(base, n + 1);
    b.slug = n ? `${base}-${n}` : base;
  }
  const h1s = blocks.filter((b) => b.type === 'heading' && b.level === 1);
  const titleBlock = h1s.length === 1 ? h1s[0] : null;
  const afterTitle = titleBlock && blocks[blocks.indexOf(titleBlock) + 1];
  const metaBlock = afterTitle && afterTitle.type === 'table' && afterTitle.header.length === 2 ? afterTitle : null;
  const meta = metaBlock ? Object.fromEntries(metaBlock.rows.map((r) => [plain(r[0]).toLowerCase(), plain(r[1] || '')])) : {};
  const metaVal = (...keys) => keys.map((k) => meta[k.toLowerCase()]).find(Boolean) || '';
  const titleText = titleBlock ? plain(titleBlock.text) : fallbackTitle;
  const titleParts = titleText.split(/\s+[-–—]\s+/);
  const handedBy = metaVal('Handed over by');
  const handedTo = metaVal('Handed over to');
  const author = handedBy || metaVal('Author', 'Owner', 'Prepared by');
  const levels = blocks.filter((b) => b.type === 'heading' && b !== titleBlock).map((b) => b.level);
  const baseLevel = levels.length ? Math.min(...levels) : 1;
  const levelOf = (b) => Math.min(4, Math.max(1, b.level - baseLevel + 1));
  return {
    blocks,
    titleBlock,
    metaBlock,
    titleText,
    kicker: titleParts.length > 1 ? titleParts[0] : '',
    mainTitle: titleParts.length > 1 ? titleParts.slice(1).join(' – ') : titleText,
    subtitle: metaVal('Document', 'Description', 'Subtitle', 'Summary'),
    version: metaVal('Version'),
    date: metaVal('Last Update Date', 'Last Updated', 'Document date', 'Date'),
    author,
    footerAuthor: handedBy && handedTo ? `${handedBy} → ${handedTo}` : author,
    levelOf,
    contents: blocks.find(isContents) || null,
    headings: blocks.filter((b) => b.type === 'heading' && b !== titleBlock && !isContents(b))
      .map((b) => ({ slug: b.slug, text: plain(b.text), level: levelOf(b), line: b.line })),
  };
}

export function imageSources(blocks) {
  const found = new Set();
  const collect = (text) => { for (const sg of parseInline(text)) if (sg.image && sg.src) found.add(sg.src); };
  const walk = (list) => {
    for (const b of list) {
      if (b.type === 'para' || b.type === 'heading') collect(b.text);
      else if (b.type === 'list') b.items.forEach((it) => collect(it.text));
      else if (b.type === 'table') [b.header, ...b.rows].forEach((r) => r.forEach(collect));
      else if (b.type === 'quote') walk(b.blocks);
    }
  };
  walk(blocks);
  return [...found];
}

export function themeColors(theme = {}) {
  const hex = (v, fallback) => (typeof v === 'string' && /^#?[0-9a-f]{6}$/i.test(v) ? v.replace('#', '').toUpperCase() : fallback);
  return {
    page: hex(theme.page, 'FFFFFF'), text: hex(theme.text, TEXT), muted: hex(theme.muted, MUTED), link: hex(theme.link, LINK),
    title: hex(theme.title, NAVY), kicker: hex(theme.kicker, ACCENT), subtitle: hex(theme.subtitle, MUTED),
    h1: hex(theme.h1, NAVY), h1Rule: hex(theme.h1Rule, ACCENT), h2: hex(theme.h2, NAVY), h3: hex(theme.h3, ACCENT), h4: hex(theme.h4, '374151'),
    th: hex(theme.tableHeader, NAVY), thText: hex(theme.tableHeaderText, 'FFFFFF'), band: hex(theme.tableBand, BAND),
    rule: hex(theme.tableBorder, RULE), key: hex(theme.keyFill, KEY_FILL),
    noteBar: hex(theme.noteBar, ACCENT), noteFill: hex(theme.noteFill, 'F3F6FA'),
    codeFill: hex(theme.codeFill, CODE_FILL), codeBorder: hex(theme.codeBorder, CODE_BORDER),
    codeText: hex(theme.codeText, '1F2328'), inlineCode: hex(theme.inlineCodeFill, INLINE_CODE_FILL),
    fontHeading: theme.fontHeading || FONT, fontBody: theme.fontBody || FONT,
  };
}

const LIGHT_FILL = 0.3;
const FILLS = ['band', 'key', 'noteFill', 'codeFill', 'inlineCode'];

export function withoutLightFills(colors) {
  const light = FILLS.filter((key) => seeThrough(colors[key], colors.page).opacity <= LIGHT_FILL);
  return { ...colors, ...Object.fromEntries(light.map((key) => [key, undefined])) };
}

function charDxa(ch, code) {
  if (code) return 90;
  if (ch === ' ') return 45;
  if (/[A-Z]/.test(ch)) return 115;
  if (/[0-9]/.test(ch)) return 93;
  if (/[a-z]/.test(ch)) return /[ilfjtr]/.test(ch) ? 50 : 92;
  return 65;
}
const strDxa = (t, code) => [...t].reduce((n, ch) => n + charDxa(ch, code), 0);
const textWidth = (md) => parseInline(md).reduce((n, s) => n + strDxa(s.text, s.code), 0);
const longestWord = (md) => parseInline(md).reduce((n, s) => Math.max(n, ...s.text.split(/\s+/).map((w) => strDxa(w, s.code))), 0);

export function columnWidths(rows, total) {
  const PAD = 280;
  const ncol = rows[0].length;
  const desired = [];
  const minw = [];
  for (let c = 0; c < ncol; c++) {
    const col = rows.map((r) => r[c] || '');
    desired.push(Math.min(total * 0.6, Math.max(...col.map(textWidth)) * 1.05 + PAD));
    minw.push(Math.max(560, Math.min(total * 0.45, Math.max(...col.map(longestWord)) * 1.05 + PAD)));
  }
  let widths;
  const sumD = desired.reduce((a, b) => a + b, 0);
  const sumM = minw.reduce((a, b) => a + b, 0);
  if (sumD <= total) widths = desired.map((d) => (d / sumD) * total);
  else if (sumM >= total) widths = minw.map((m) => (m / sumM) * total);
  else {
    const extra = desired.map((d, c) => Math.max(0, d - minw[c]));
    const sumE = extra.reduce((a, b) => a + b, 0) || 1;
    widths = minw.map((m, c) => m + (extra[c] / sumE) * (total - sumM));
  }
  widths = widths.map(Math.floor);
  widths[ncol - 1] += total - widths.reduce((a, b) => a + b, 0);
  return widths;
}

export function fitImage(img, maxWidth = CONTENT_PX) {
  let w = img.docWidth && img.docWidth !== 'auto' ? (CONTENT_PX * img.docWidth) / 100 : img.width;
  w = Math.min(w, maxWidth);
  let h = (w * img.height) / img.width;
  if (h > MAX_IMAGE_H) { w = (w * MAX_IMAGE_H) / h; h = MAX_IMAGE_H; }
  return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
}

export function fitDiagram(d) {
  const w = Math.min(CONTENT_PX, Math.round(d.width * 0.62));
  const h = Math.round((w * d.height) / d.width);
  const scale = Math.min(1, MAX_IMAGE_H / h);
  return { width: Math.round(w * scale), height: Math.round(h * scale) };
}

export async function loadResources(blocks, { renderDiagram, loadImage, transparent = false }) {
  const notes = [];
  const diagrams = new Map();
  for (const b of blocks) {
    if (b.type !== 'mermaid') continue;
    const code = b.lines.join('\n').trim();
    if (diagrams.has(code)) continue;
    try { diagrams.set(code, await renderDiagram(code, { transparent })); } catch (e) { diagrams.set(code, { error: String(e.message || e).split('\n')[0] }); }
  }
  const images = new Map();
  for (const src of imageSources(blocks)) {
    try { images.set(src, loadImage ? await loadImage(src) : null); } catch (e) { images.set(src, { error: String(e.message || e).split('\n')[0] }); }
    const img = images.get(src);
    if (!img || img.error) notes.push(`Image ${src} could not be added${img && img.error ? ` (${img.error})` : ''}; its description is shown instead.`);
  }
  return { diagrams, images, notes };
}

const MM_TWIPS = 1440 / 25.4;
const MM_PX = 96 / 25.4;
const MM_EMU = 36000;
const WORD_NUMBER_FORMATS = { decimal: 'DECIMAL', 'lower-roman': 'LOWER_ROMAN', 'upper-roman': 'UPPER_ROMAN', 'lower-letter': 'LOWER_LETTER', 'upper-letter': 'UPPER_LETTER' };
const FIELD_NUMBER_FORMATS = { 'lower-roman': 'roman', 'upper-roman': 'ROMAN', 'lower-letter': 'alphabetic', 'upper-letter': 'ALPHABETIC' };

export async function markdownToDocx(markdown, {
  docx, title: fallbackTitle, renderDiagram, theme = {}, loadImage, layout = normalizeLayout({}), assets = {}, fileName = '',
}) {
  const {
    Document, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, ShadingType,
    BorderStyle, AlignmentType, HeadingLevel, TableOfContents, Header, Footer, PageNumber,
    ImageRun, ExternalHyperlink, InternalHyperlink, Bookmark, LevelFormat, TableLayoutType,
    VerticalAlign, TabStopType, Tab, SimpleField, NumberFormat, TextWrappingType,
    HorizontalPositionRelativeFrom, VerticalPositionRelativeFrom, HorizontalPositionAlign, VerticalPositionAlign,
  } = docx;
  const colors = themeColors(theme);
  const T = assets.watermark ? withoutLightFills(colors) : colors;
  const ALIGNMENTS = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED };
  const alignOf = (a) => ALIGNMENTS[a] || AlignmentType.LEFT;
  const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4];
  const info = analyzeDocument(markdown, fallbackTitle || 'Document');
  const { blocks, titleBlock, metaBlock } = info;
  const { diagrams, images, notes } = await loadResources(blocks, { renderDiagram, loadImage, transparent: Boolean(assets.watermark) });
  const features = layout.features;
  const tocDepth = features.toc.depth;

  const bookmarks = new Map();
  const usedNames = new Set();
  for (const b of blocks) {
    if (b.type !== 'heading') continue;
    let name = ('bm_' + b.slug.replace(/[^A-Za-z0-9_]/g, '_')).slice(0, 40);
    for (let k = 2; usedNames.has(name); k++) name = name.slice(0, 36) + '_' + k;
    usedNames.add(name);
    bookmarks.set(b.slug, name);
  }
  const missingLinks = new Set();

  function imageRun(seg, maxWidth = CONTENT_PX) {
    const img = images.get(seg.src);
    if (!img || img.error) return new TextRun({ text: `[Image: ${seg.alt || seg.src}]`, italics: true, color: T.muted });
    return new ImageRun({
      type: img.type,
      data: img.data,
      fallback: img.fallback,
      transformation: fitImage(img, maxWidth),
      altText: { name: seg.src.split('/').pop(), description: seg.alt || '', title: seg.title || seg.alt || '' },
    });
  }

  function runs(text, base = {}) {
    const segs = parseInline(text);
    const out = [];
    let k = 0;
    while (k < segs.length) {
      const seg = segs[k];
      if (seg.br) { out.push(new TextRun({ break: 1 })); k++; continue; }
      if (seg.image) { out.push(imageRun(seg, base.maxImageWidth)); k++; continue; }
      const mk = (sg) => new TextRun({
        text: sg.text,
        bold: sg.bold || base.bold || undefined,
        italics: sg.italic || base.italic || undefined,
        strike: sg.strike || undefined,
        font: sg.code ? MONO : base.font,
        size: sg.code && !base.heading ? (base.size || 21) - 2 : base.size,
        color: sg.link ? T.link : base.color,
        underline: sg.link ? {} : undefined,
        shading: sg.code && !base.noCodeFill ? shadingOf(T.inlineCode) : undefined,
      });
      if (!seg.link) { out.push(mk(seg)); k++; continue; }
      const group = [];
      while (k < segs.length && segs[k].link === seg.link) group.push(mk(segs[k++]));
      if (seg.link.startsWith('#')) {
        const anchor = bookmarks.get(seg.link.slice(1));
        if (anchor) out.push(new InternalHyperlink({ anchor, children: group }));
        else { missingLinks.add(seg.link); out.push(...group); }
      } else {
        out.push(new ExternalHyperlink({ link: seg.link, children: group }));
      }
    }
    return out;
  }

  const shadingOf = (fill) => (fill ? { type: ShadingType.CLEAR, fill, color: 'auto' } : undefined);
  const border = (color = T.rule, size = 4) => ({ style: BorderStyle.SINGLE, size, color });
  const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'auto' };
  const cellBorders = { top: border(), bottom: border(), left: border(), right: border() };

  function buildTable(b, total = CONTENT_W) {
    const all = b.header ? [b.header, ...b.rows] : b.rows;
    const widths = columnWidths(all, total);
    const keyCol = all[0].length === 2;
    const align = (a) => (a === 'center' ? AlignmentType.CENTER : a === 'right' ? AlignmentType.RIGHT : AlignmentType.LEFT);
    const cell = (text, c, opts) => new TableCell({
      width: { size: widths[c], type: WidthType.DXA },
      borders: cellBorders,
      shading: shadingOf(opts.fill),
      margins: { top: 60, bottom: 60, left: 100, right: 100 },
      verticalAlign: VerticalAlign.CENTER,
      children: [new Paragraph({
        alignment: align(b.aligns[c]),
        spacing: { before: 0, after: 0, line: 252 },
        children: runs(text, { size: 18, bold: opts.bold, color: opts.color, noCodeFill: true, maxImageWidth: widths[c] / 15 - 14 }),
      })],
    });
    const headerRows = b.header ? [new TableRow({
      tableHeader: true,
      cantSplit: true,
      children: b.header.map((t, c) => cell(t, c, { fill: T.th, color: T.thText, bold: true })),
    })] : [];
    const bodyRows = b.rows.map((r, ri) => new TableRow({
      cantSplit: true,
      children: all[0].map((_, c) => cell(r[c] || '', c, {
        fill: keyCol && c === 0 ? T.key : ri % 2 === 1 ? T.band : undefined,
        bold: keyCol && c === 0 ? true : undefined,
      })),
    }));
    return new Table({
      width: { size: total, type: WidthType.DXA },
      columnWidths: widths,
      layout: TableLayoutType.FIXED,
      rows: [...headerRows, ...bodyRows],
    });
  }

  function box(children, { fill, borders, total = CONTENT_W, margins, cantSplit = true }) {
    return new Table({
      width: { size: total, type: WidthType.DXA },
      columnWidths: [total],
      layout: TableLayoutType.FIXED,
      borders: { top: NO_BORDER, bottom: NO_BORDER, left: NO_BORDER, right: NO_BORDER, insideHorizontal: NO_BORDER, insideVertical: NO_BORDER },
      rows: [new TableRow({
        cantSplit,
        children: [new TableCell({
          width: { size: total, type: WidthType.DXA },
          borders,
          shading: shadingOf(fill),
          margins,
          children,
        })],
      })],
    });
  }

  const spacer = (after = 120) => new Paragraph({ spacing: { before: 0, after: 0, line: after }, children: [] });

  function codeBlock(lines, total = CONTENT_W) {
    if (!lines.length) lines = [''];
    const paras = lines.map((ln) => new Paragraph({
      spacing: { before: 0, after: 0, line: 240 },
      children: [new TextRun({ text: ln.length ? ln : ' ', font: MONO, size: 17, color: T.codeText })],
    }));
    return box(paras, {
      fill: T.codeFill,
      borders: { top: border(T.codeBorder), bottom: border(T.codeBorder), left: border(T.codeBorder), right: border(T.codeBorder) },
      margins: { top: 100, bottom: 100, left: 160, right: 160 },
      cantSplit: lines.length <= 45,
      total,
    });
  }

  let listInstance = 0;
  const listStarts = new Set([1]);
  function listParas(b, inBox = false) {
    const inst = ++listInstance;
    const start = b.items.find((it) => it.ordered && it.level === 0)?.number ?? 1;
    listStarts.add(start);
    return b.items.map((it, idx) => new Paragraph({
      alignment: alignOf(it.align || b.align || layout.textAlign),
      numbering: { reference: it.ordered ? `numbers-${start}` : 'bullets', level: it.level, instance: it.ordered ? inst : undefined },
      spacing: { before: 0, after: idx === b.items.length - 1 && !inBox ? 140 : 60 },
      children: runs(it.text),
    }));
  }

  let diagramIdx = 0;
  function diagram(b) {
    diagramIdx++;
    const d = diagrams.get(b.lines.join('\n').trim());
    if (!d || d.error) {
      notes.push(`Diagram ${diagramIdx} could not be drawn (${d ? d.error : 'not rendered'}); it is included as code.`);
      return [codeBlock(b.lines), spacer(200)];
    }
    return [new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 200 },
      keepLines: true,
      children: [new ImageRun({
        type: 'png',
        data: d.data,
        transformation: fitDiagram(d),
        altText: { title: `Diagram ${diagramIdx}`, description: `Diagram ${diagramIdx}`, name: `diagram-${diagramIdx}` },
      })],
    })];
  }

  function callout(b, total = CONTENT_W) {
    const inner = total - 220 - 200;
    const children = [];
    for (const ib of b.blocks) {
      if (ib.type === 'para') children.push(new Paragraph({ alignment: alignOf(ib.align || layout.textAlign), spacing: { before: 0, after: 100 }, children: runs(ib.text, { maxImageWidth: inner / 15 }) }));
      else if (ib.type === 'heading') children.push(new Paragraph({ alignment: alignOf(ib.align), spacing: { before: 0, after: 100 }, children: runs(ib.text, { bold: true }) }));
      else if (ib.type === 'list') children.push(...listParas(ib, true));
      else if (ib.type === 'table') { children.push(spacer(80)); children.push(buildTable(ib, inner)); children.push(spacer(60)); }
      else if (ib.type === 'code' || ib.type === 'mermaid') { children.push(codeBlock(ib.lines, inner)); children.push(spacer(60)); }
      else if (ib.type === 'quote') children.push(callout(ib, inner));
    }
    if (!children.length) children.push(new Paragraph({ children: [] }));
    return box(children, {
      fill: T.noteFill,
      borders: { left: { style: BorderStyle.SINGLE, size: 24, color: T.noteBar }, top: NO_BORDER, bottom: NO_BORDER, right: NO_BORDER },
      margins: { top: 140, bottom: 120, left: 220, right: 200 },
      cantSplit: true,
      total,
    });
  }

  function titleParas(onCover) {
    const top = onCover ? 2600 : 0;
    const alignment = titleBlock.align ? alignOf(titleBlock.align) : undefined;
    const out = [];
    if (info.kicker) out.push(new Paragraph({ alignment, spacing: { before: top, after: 120 }, children: [new TextRun({ text: info.kicker.toUpperCase(), bold: true, color: T.kicker, size: 26, characterSpacing: 40, font: T.fontHeading })] }));
    out.push(new Paragraph({ alignment, spacing: { before: info.kicker ? 0 : top, after: 160 }, children: [new TextRun({ text: info.mainTitle, bold: true, color: T.title, size: onCover ? 60 : 48, font: T.fontHeading })] }));
    out.push(new Paragraph({
      alignment,
      spacing: { before: 0, after: onCover ? 600 : 120 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: T.h1Rule, space: 12 } },
      children: info.subtitle ? [new TextRun({ text: info.subtitle, color: T.subtitle, size: 28 })] : [],
    }));
    if (metaBlock) out.push(buildTable(metaBlock));
    if (!onCover && metaBlock) out.push(spacer(240));
    return out;
  }

  const sectionTitle = (text, pageBreakBefore) => new Paragraph({
    pageBreakBefore,
    keepNext: true,
    spacing: { before: 0, after: 240 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: T.h1Rule, space: 4 } },
    children: [new TextRun({ text, bold: true, color: T.h1, size: 32, font: T.fontHeading })],
  });
  const subTitle = (text) => new Paragraph({
    keepNext: true,
    spacing: { before: 280, after: 120 },
    children: [new TextRun({ text, bold: true, color: T.h2, size: 24, font: T.fontHeading })],
  });
  const tocField = () => new TableOfContents('Contents', { hyperlink: true, headingStyleRange: `1-${tocDepth}` });

  function controlBlock(pageBreakBefore) {
    const c = features.control;
    const { details, history, team } = controlTables(c, info);
    const out = [sectionTitle(c.title || 'Document control', pageBreakBefore)];
    if (details) out.push(buildTable(details));
    if (history) out.push(subTitle('Version history'), buildTable(history));
    if (team) out.push(subTitle('Team'), buildTable(team));
    out.push(spacer(200));
    return out;
  }

  const useCover = Boolean(titleBlock) && layout.cover;
  const cover = useCover ? titleParas(true) : [];
  const body = [];
  let pendingBreak = cover.length > 0;
  let contentStarted = false;
  const takeBreak = (extra) => { const brk = pendingBreak || extra; pendingBreak = false; return brk || undefined; };
  function push(...els) {
    if (takeBreak(false)) body.push(new Paragraph({ pageBreakBefore: true, spacing: { before: 0, after: 0 }, children: [] }));
    body.push(...els);
  }

  if (titleBlock && !useCover) body.push(...titleParas(false));
  if (features.control.enabled) {
    body.push(...controlBlock(takeBreak(false)));
    pendingBreak = layout.sectionBreaks;
  }
  if (features.toc.enabled && !info.contents) {
    body.push(sectionTitle(features.toc.title || 'Contents', takeBreak(false)), tocField(), spacer(240));
    pendingBreak = layout.sectionBreaks;
  }

  let skipLevel = 0;
  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi];
    const next = blocks[bi + 1];
    if (b === titleBlock || b === metaBlock) continue;
    if (skipLevel) {
      if (b.type === 'heading' && b.level <= skipLevel) skipLevel = 0;
      else continue;
    }
    if (isContents(b)) {
      skipLevel = b.level;
      body.push(sectionTitle(plain(b.text), takeBreak(layout.sectionBreaks && body.length > 0)), tocField(), spacer(240));
      pendingBreak = layout.sectionBreaks;
      continue;
    }
    switch (b.type) {
      case 'hr':
        break;
      case 'pagebreak':
        pendingBreak = pendingBreak || body.length > 0;
        break;
      case 'heading': {
        const lvl = info.levelOf(b);
        const name = bookmarks.get(b.slug);
        const children = runs(b.text, { noCodeFill: true, heading: true });
        body.push(new Paragraph({
          heading: HEADINGS[lvl - 1],
          alignment: b.align ? alignOf(b.align) : undefined,
          pageBreakBefore: takeBreak(lvl === 1 && layout.sectionBreaks && contentStarted),
          children: name ? [new Bookmark({ id: name, children })] : children,
        }));
        break;
      }
      case 'para': {
        const parts = parseInline(b.text).filter((sg) => sg.image || sg.br || sg.text.trim());
        if (parts.length === 1 && parts[0].image) {
          const fig = parts[0];
          body.push(new Paragraph({
            pageBreakBefore: takeBreak(false), alignment: alignOf(b.align || 'center'), keepLines: true, keepNext: fig.title ? true : undefined,
            spacing: { before: 120, after: fig.title ? 60 : 200 }, children: [imageRun(fig)],
          }));
          if (fig.title) body.push(new Paragraph({ alignment: alignOf(b.align || 'center'), spacing: { before: 0, after: 220 }, children: [new TextRun({ text: fig.title, italics: true, color: T.muted, size: 19 })] }));
          break;
        }
        const leadsIn = /:$/.test(b.text) || (next && ['table', 'code', 'mermaid', 'list'].includes(next.type) && b.text.length < 200);
        body.push(new Paragraph({ pageBreakBefore: takeBreak(false), alignment: alignOf(b.align || layout.textAlign), keepNext: leadsIn || undefined, children: runs(b.text) }));
        break;
      }
      case 'list':
        push(...listParas(b));
        break;
      case 'table':
        push(buildTable(b), spacer(200));
        break;
      case 'code':
        push(codeBlock(b.lines), spacer(200));
        break;
      case 'mermaid':
        push(...diagram(b));
        break;
      case 'quote':
        push(callout(b), spacer(200));
        break;
    }
    if (b.type !== 'hr' && b.type !== 'pagebreak') contentStarted = true;
  }
  if (!body.length) body.push(new Paragraph({ children: [] }));

  const values = templateValues(info, layout, fileName);
  const numbers = layout.pageNumbers;

  function floatingImage(img, top, name) {
    return new ImageRun({
      type: img.type,
      data: img.data,
      fallback: img.fallback,
      transformation: { width: Math.max(1, Math.round(img.width * MM_PX)), height: Math.max(1, Math.round(img.height * MM_PX)) },
      floating: {
        horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: Math.round(img.x * MM_EMU) },
        verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: Math.round((top + img.y) * MM_EMU) },
        allowOverlap: true,
        wrap: { type: TextWrappingType.NONE },
      },
      altText: { name, description: name, title: name },
    });
  }

  function watermarkRun() {
    const wm = assets.watermark;
    if (!wm) return null;
    return new ImageRun({
      type: 'png',
      data: wm.data,
      transformation: { width: Math.max(1, Math.round(wm.width * MM_PX)), height: Math.max(1, Math.round(wm.height * MM_PX)) },
      floating: {
        horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, align: HorizontalPositionAlign.CENTER },
        verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, align: VerticalPositionAlign.CENTER },
        allowOverlap: true,
        behindDocument: true,
        wrap: { type: TextWrappingType.NONE },
      },
      altText: { name: 'Watermark', description: 'Watermark', title: 'Watermark' },
    });
  }

  function pageNumberRuns(size) {
    return pageLabelParts(numbers.format).map((part) => {
      if (part === '{n}') return new TextRun({ children: [PageNumber.CURRENT], size });
      if (part !== '{total}') return new TextRun({ text: part, size });
      if (numbers.style === 'decimal') return new TextRun({ children: [PageNumber.TOTAL_PAGES], size });
      return new SimpleField(`NUMPAGES \\* ${FIELD_NUMBER_FORMATS[numbers.style]} \\* MERGEFORMAT`, formatNumber(1, numbers.style));
    });
  }

  function bandParagraph(kind, { content = true, watermark = false } = {}) {
    const cfg = layout[kind];
    const size = Math.round(cfg.size * 2);
    const slotRuns = content ? bandSlots(layout, kind, values).map(({ parts, text, pageNumber }) => [
      ...parts.map((p) => (p.link
        ? new ExternalHyperlink({ link: p.link, children: [new TextRun({ text: p.text, size, color: T.link, underline: {} })] })
        : new TextRun({ text: p.text, size }))),
      ...(text && pageNumber ? [new TextRun({ text: '  ·  ', size })] : []),
      ...(pageNumber ? pageNumberRuns(size) : []),
    ]) : [[], [], []];
    const hasText = slotRuns.some((r) => r.length);
    const pictures = content ? (assets[kind] || []).map((img, i) => floatingImage(img, BANDS[kind].top, `${kind === 'header' ? 'Header' : 'Footer'} image ${i + 1}`)) : [];
    const mark = watermark ? watermarkRun() : null;
    if (!hasText && !pictures.length && !mark) return null;
    const [left, center, right] = slotRuns;
    const tab = () => new TextRun({ children: [new Tab()], size });
    const rule = { style: BorderStyle.SINGLE, size: 4, color: T.rule, space: 4 };
    return new Paragraph({
      style: kind === 'header' ? 'HeaderBand' : 'FooterBand',
      tabStops: [{ type: TabStopType.CENTER, position: Math.round(CONTENT_W / 2) }, { type: TabStopType.RIGHT, position: CONTENT_W }],
      border: hasText && cfg.line ? (kind === 'header' ? { bottom: rule } : { top: rule }) : undefined,
      children: [
        ...(mark ? [mark] : []),
        ...pictures,
        ...left,
        ...(center.length || right.length ? [tab()] : []),
        ...center,
        ...(right.length ? [tab()] : []),
        ...right,
      ],
    });
  }

  const makeHeader = (opts) => new Header({ children: [bandParagraph('header', { ...opts, watermark: true }) || new Paragraph({ children: [] })] });
  const makeFooter = (opts) => new Footer({ children: [bandParagraph('footer', opts) || new Paragraph({ children: [] })] });

  const heading = (id, name, size, color, before, after, outlineLevel, extra = {}) => ({
    id, name, basedOn: 'Normal', next: 'Normal', quickFormat: true,
    run: { font: T.fontHeading, size, bold: true, color },
    paragraph: { spacing: { before, after }, keepNext: true, keepLines: true, outlineLevel, ...extra },
  });
  const bandStyle = (id, name, kind) => ({
    id, name, basedOn: 'Normal', next: 'Normal',
    run: { size: Math.round(layout[kind].size * 2), color: T.muted, font: T.fontBody },
    paragraph: { spacing: { before: 0, after: 0, line: 240 } },
  });
  const tocStyle = (id, name, run, paragraph) => ({
    id, name, basedOn: 'Normal', next: 'Normal', run,
    paragraph: { ...paragraph, tabStops: [{ type: TabStopType.RIGHT, position: CONTENT_W, leader: 'dot' }] },
  });

  const page = {
    size: { width: PAGE_W, height: PAGE_H },
    margin: {
      top: Math.round(PAGE_MM.top * MM_TWIPS), bottom: Math.round(PAGE_MM.bottom * MM_TWIPS), left: MARGIN_X, right: MARGIN_X,
      header: Math.round(PAGE_MM.header * MM_TWIPS), footer: Math.round(PAGE_MM.footer * MM_TWIPS),
    },
  };
  const sections = [{
    properties: {
      titlePage: cover.length > 0,
      page: { ...page, pageNumbers: { start: numbers.start, formatType: NumberFormat[WORD_NUMBER_FORMATS[numbers.style]] } },
    },
    headers: { default: makeHeader(), first: makeHeader({ content: false }) },
    footers: { default: makeFooter(), first: makeFooter({ content: false }) },
    children: [...cover, ...body],
  }];

  const doc = new Document({
    background: T.page !== 'FFFFFF' ? { color: T.page } : undefined,
    creator: info.author || undefined,
    title: info.titleText,
    subject: info.subtitle || undefined,
    description: info.version ? `Version ${info.version}` : undefined,
    styles: {
      default: {
        document: { run: { font: T.fontBody, size: 21, color: T.text }, paragraph: { spacing: { after: 140, line: 276 } } },
        hyperlink: { run: { color: T.link, underline: { type: 'single', color: T.link } } },
      },
      paragraphStyles: [
        heading('Heading1', 'Heading 1', 32, T.h1, 360, 240, 0, { border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: T.h1Rule, space: 4 } } }),
        heading('Heading2', 'Heading 2', 26, T.h2, 300, 120, 1),
        heading('Heading3', 'Heading 3', 22, T.h3, 240, 100, 2),
        heading('Heading4', 'Heading 4', 21, T.h4, 200, 80, 3),
        bandStyle('HeaderBand', 'Header Band', 'header'),
        bandStyle('FooterBand', 'Footer Band', 'footer'),
        tocStyle('TOC1', 'toc 1', { bold: true, color: T.h1 }, { spacing: { before: 110, after: 20, line: 240 } }),
        tocStyle('TOC2', 'toc 2', {}, { indent: { left: 280 }, spacing: { before: 0, after: 10, line: 240 } }),
        tocStyle('TOC3', 'toc 3', { size: 19, color: T.muted }, { indent: { left: 560 }, spacing: { before: 0, after: 0, line: 240 } }),
      ],
    },
    numbering: {
      config: [
        {
          reference: 'bullets',
          levels: [
            { level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 400, hanging: 260 } } } },
            { level: 1, format: LevelFormat.BULLET, text: '◦', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 800, hanging: 260 } } } },
            { level: 2, format: LevelFormat.BULLET, text: '▪', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 1200, hanging: 260 } } } },
          ],
        },
        ...[...listStarts].map((start) => ({
          reference: `numbers-${start}`,
          levels: [
            { level: 0, start, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 400, hanging: 300 } } } },
            { level: 1, format: LevelFormat.LOWER_LETTER, text: '%2.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 800, hanging: 300 } } } },
            { level: 2, format: LevelFormat.LOWER_ROMAN, text: '%3.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 1200, hanging: 300 } } } },
          ],
        })),
      ],
    },
    sections,
  });

  if (missingLinks.size) notes.push(`Links to missing sections were left as plain text: ${[...missingLinks].join(', ')}`);
  return { doc, notes, hasToc: Boolean(info.contents) || features.toc.enabled };
}
