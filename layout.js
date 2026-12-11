export const PAGE_MM = Object.freeze({ width: 210, height: 297, marginX: 20, top: 25, bottom: 22, header: 12, footer: 10.6 });
export const CONTENT_MM = PAGE_MM.width - 2 * PAGE_MM.marginX;

export const BANDS = Object.freeze({
  header: { label: 'Header', height: PAGE_MM.top, top: 0 },
  footer: { label: 'Footer', height: PAGE_MM.bottom, top: PAGE_MM.height - PAGE_MM.bottom },
});
export const SLOTS = ['left', 'center', 'right'];

export const TOKENS = {
  title: 'Document title',
  subtitle: 'Subtitle',
  version: 'Version',
  date: 'Document date',
  author: 'Author',
  status: 'Status',
  today: "Today's date",
  file: 'File name',
};

export const PAGE_FORMATS = {
  'page-of': 'Page {n} of {total}',
  page: 'Page {n}',
  number: '{n}',
  slash: '{n} / {total}',
  dash: '– {n} –',
};

export const TEXT_ALIGNS = { left: 'Left', center: 'Center', right: 'Right', justify: 'Justify' };

export const NUMBER_STYLES = {
  decimal: '1, 2, 3',
  'lower-roman': 'i, ii, iii',
  'upper-roman': 'I, II, III',
  'lower-letter': 'a, b, c',
  'upper-letter': 'A, B, C',
};

export const NUMBER_POSITIONS = {
  'header-left': 'Header, left',
  'header-center': 'Header, center',
  'header-right': 'Header, right',
  'footer-left': 'Footer, left',
  'footer-center': 'Footer, center',
  'footer-right': 'Footer, right',
};

export const STATUSES = ['', 'Draft', 'In review', 'Approved', 'Final', 'Superseded'];
export const CLASSIFICATIONS = ['', 'Public', 'Internal', 'Confidential', 'Restricted'];
export const WATERMARK_ANGLES = { '0': 'Horizontal', '-45': 'Diagonal, rising', '45': 'Diagonal, falling', '-90': 'Vertical' };

export const HISTORY_COLUMNS = [['version', 'Version'], ['date', 'Date'], ['author', 'Author'], ['changes', 'Changes']];
export const TEAM_COLUMNS = [['name', 'Name'], ['role', 'Role'], ['contact', 'Contact']];

export const FEATURES = [
  { key: 'toc', label: 'Table of contents', description: 'A contents page with every heading, linked and with page numbers.' },
  { key: 'control', label: 'Document control', description: 'A first-page table with the status, version history and team.' },
  { key: 'watermark', label: 'Watermark', description: 'Text or an image behind the content of every page.' },
];

const FEATURE_DEFAULTS = {
  toc: { enabled: false, title: 'Contents', depth: 3 },
  control: {
    enabled: false, title: 'Document control', id: '', version: '', status: 'Draft', classification: '',
    owner: '', reviewer: '', approver: '', date: '', history: [], team: [],
  },
  watermark: {
    enabled: false, kind: 'text', text: 'CONFIDENTIAL', color: '#9ca3af', opacity: 0.18, size: 72, bold: true,
    angle: -45, image: null, scale: 60,
  },
};

export const DEFAULT_LAYOUT = Object.freeze({
  cover: false,
  sectionBreaks: false,
  textAlign: 'left',
  header: { left: '{title}', center: '', right: 'Version {version} · {date}', size: 8, line: true, images: [] },
  footer: { left: '{author}', center: '', right: '', size: 8, line: true, images: [] },
  pageNumbers: { enabled: true, position: 'footer-right', format: 'page-of', style: 'decimal', start: 1 },
  features: FEATURE_DEFAULTS,
});

const clone = (v) => JSON.parse(JSON.stringify(v));
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v, fallback, max = 200) => (typeof v === 'string' ? v.slice(0, max) : fallback);
const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
const num = (v, fallback, min, max) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Math.min(max, Math.max(min, Number(v))) : fallback);
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
const hex = (v, fallback) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback);
const rows = (v, columns) => (Array.isArray(v) ? v.slice(0, 50).filter(isObject)
  .map((r) => Object.fromEntries(columns.map(([key]) => [key, str(r[key], '', 300)]))) : []);

function images(v, band) {
  if (!Array.isArray(v)) return [];
  return v.filter((img) => isObject(img) && typeof img.id === 'string' && img.id).slice(0, 8).map((img) => {
    const width = num(img.width, 30, 3, PAGE_MM.width);
    return {
      id: img.id.slice(0, 80),
      width,
      x: num(img.x, PAGE_MM.marginX, 0, PAGE_MM.width - 1),
      y: num(img.y, 3, 0, BANDS[band].height - 1),
      opacity: num(img.opacity, 1, 0.05, 1),
    };
  });
}

function band(raw, fallback, kind) {
  const r = isObject(raw) ? raw : {};
  return {
    left: str(r.left, fallback.left),
    center: str(r.center, fallback.center),
    right: str(r.right, fallback.right),
    size: num(r.size, fallback.size, 6, 14),
    line: bool(r.line, fallback.line),
    images: images(r.images, kind),
  };
}

export function normalizeLayout(raw) {
  const r = isObject(raw) ? raw : {};
  const d = DEFAULT_LAYOUT;
  const n = isObject(r.pageNumbers) ? r.pageNumbers : {};
  const f = isObject(r.features) ? r.features : {};
  const toc = isObject(f.toc) ? f.toc : {};
  const c = isObject(f.control) ? f.control : {};
  const w = isObject(f.watermark) ? f.watermark : {};
  const dc = FEATURE_DEFAULTS.control;
  const dw = FEATURE_DEFAULTS.watermark;
  return {
    cover: bool(r.cover, d.cover),
    sectionBreaks: bool(r.sectionBreaks, d.sectionBreaks),
    textAlign: oneOf(r.textAlign, Object.keys(TEXT_ALIGNS), d.textAlign),
    header: band(r.header, d.header, 'header'),
    footer: band(r.footer, d.footer, 'footer'),
    pageNumbers: {
      enabled: bool(n.enabled, d.pageNumbers.enabled),
      position: oneOf(n.position, Object.keys(NUMBER_POSITIONS), d.pageNumbers.position),
      format: oneOf(n.format, Object.keys(PAGE_FORMATS), d.pageNumbers.format),
      style: oneOf(n.style, Object.keys(NUMBER_STYLES), d.pageNumbers.style),
      start: Math.round(num(n.start, d.pageNumbers.start, 1, 9999)),
    },
    features: {
      toc: {
        enabled: bool(toc.enabled, FEATURE_DEFAULTS.toc.enabled),
        title: str(toc.title, FEATURE_DEFAULTS.toc.title, 80),
        depth: Math.round(num(toc.depth, FEATURE_DEFAULTS.toc.depth, 1, 3)),
      },
      control: {
        enabled: bool(c.enabled, dc.enabled),
        title: str(c.title, dc.title, 80),
        id: str(c.id, dc.id),
        version: str(c.version, dc.version),
        status: str(c.status, dc.status, 60),
        classification: str(c.classification, dc.classification, 60),
        owner: str(c.owner, dc.owner),
        reviewer: str(c.reviewer, dc.reviewer),
        approver: str(c.approver, dc.approver),
        date: str(c.date, dc.date, 60),
        history: rows(c.history, HISTORY_COLUMNS),
        team: rows(c.team, TEAM_COLUMNS),
      },
      watermark: {
        enabled: bool(w.enabled, dw.enabled),
        kind: oneOf(w.kind, ['text', 'image'], dw.kind),
        text: str(w.text, dw.text, 60),
        color: hex(w.color, dw.color),
        opacity: num(w.opacity, dw.opacity, 0.03, 1),
        size: num(w.size, dw.size, 12, 200),
        bold: bool(w.bold, dw.bold),
        angle: Number(oneOf(String(w.angle), Object.keys(WATERMARK_ANGLES), String(dw.angle))),
        image: typeof w.image === 'string' && w.image ? w.image.slice(0, 80) : null,
        scale: num(w.scale, dw.scale, 5, 100),
      },
    },
  };
}

export const defaultLayout = () => clone(normalizeLayout({}));

export function layoutAssetIds(layout) {
  const ids = [...layout.header.images, ...layout.footer.images].map((img) => img.id);
  if (layout.features.watermark.image) ids.push(layout.features.watermark.image);
  return [...new Set(ids)];
}

export function fillTemplate(template, values) {
  return String(template || '').split(/\s*·\s*/).map((part) => {
    let tokens = 0;
    let filled = 0;
    const text = part.replace(/\{(\w+)\}/g, (all, key) => {
      if (!(key in values)) return all;
      tokens++;
      if (values[key]) filled++;
      return values[key] || '';
    });
    return tokens && !filled ? '' : text.trim();
  }).filter(Boolean).join('  ·  ');
}

export function templateValues(info, layout, fileName = '') {
  const control = layout.features.control.enabled ? layout.features.control : null;
  return {
    title: info.kicker ? `${info.kicker} – ${info.mainTitle}` : info.mainTitle,
    subtitle: info.subtitle,
    version: (control && control.version) || info.version,
    date: info.date || (control && control.date) || '',
    author: info.footerAuthor || (control && control.owner) || '',
    status: control ? control.status : '',
    today: new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }),
    file: fileName,
  };
}

const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];

export function formatNumber(n, style = 'decimal') {
  if (!(n >= 1) || style === 'decimal') return String(n);
  if (style.endsWith('roman')) {
    let rest = n;
    let out = '';
    for (const [value, letters] of ROMAN) while (rest >= value) { out += letters; rest -= value; }
    return style === 'upper-roman' ? out.toUpperCase() : out;
  }
  const letter = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.ceil(n / 26));
  return style === 'upper-letter' ? letter.toUpperCase() : letter;
}

export const pageLabelParts = (format) => PAGE_FORMATS[format].split(/(\{n\}|\{total\})/).filter(Boolean);

export function pageLabel(n, total, { format, style }) {
  return pageLabelParts(format).map((p) => (p === '{n}' ? formatNumber(n, style) : p === '{total}' ? formatNumber(total, style) : p)).join('');
}

export const safeLink = (url) => (/^(https?:|mailto:|tel:)/i.test(url) ? url : null);

export function linkParts(text) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(/\[([^\]]+)\]\(([^)]*)\)/g)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    const url = m[2].trim();
    parts.push({ text: m[1], link: safeLink(/^tel:/i.test(url) ? url.replace(/\s/g, '') : url.replace(/\s/g, '%20')) || undefined });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

export function bandSlots(layout, kind, values) {
  const numbers = layout.pageNumbers;
  return SLOTS.map((slot) => {
    const parts = linkParts(fillTemplate(layout[kind][slot], values));
    return {
      slot,
      parts,
      text: parts.map((p) => p.text).join(''),
      pageNumber: numbers.enabled && numbers.position === `${kind}-${slot}`,
    };
  });
}

export const escapeMarkdown = (s) => String(s).replace(/[\\`*_[\]()#|>-]/g, '\\$&');

export function controlRows(control, info) {
  return [
    ['Document', info.kicker ? `${info.kicker} – ${info.mainTitle}` : info.mainTitle],
    ['Document ID', control.id],
    ['Version', control.version || info.version],
    ['Status', control.status],
    ['Classification', control.classification],
    ['Owner', control.owner || info.author],
    ['Reviewed by', control.reviewer],
    ['Approved by', control.approver],
    ['Date', control.date || info.date],
  ].filter(([, value]) => value && value.trim()).map(([key, value]) => [key, escapeMarkdown(value.trim())]);
}

export function controlTable(list, columns) {
  const filled = list.filter((r) => columns.some(([key]) => r[key] && r[key].trim()));
  if (!filled.length) return null;
  return {
    header: columns.map(([, label]) => label),
    aligns: columns.map(() => 'left'),
    rows: filled.map((r) => columns.map(([key]) => escapeMarkdown((r[key] || '').trim()))),
  };
}

export function controlTables(control, info) {
  const details = controlRows(control, info);
  return {
    details: details.length ? { header: null, aligns: ['left', 'left'], rows: details } : null,
    history: controlTable(control.history, HISTORY_COLUMNS),
    team: controlTable(control.team, TEAM_COLUMNS),
  };
}
