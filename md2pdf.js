import {
  parseInline, plain, isContents, analyzeDocument, loadResources, themeColors, withoutLightFills, columnWidths, fitImage, fitDiagram,
  CONTENT_W, CONTENT_PX,
} from './md2docx.js';
import { seeThrough } from './theme.js';
import {
  PAGE_MM, BANDS, normalizeLayout, templateValues, bandSlots, pageLabel, formatNumber, controlTables,
} from './layout.js';

const PT = 72 / 25.4;
const PX = 0.75;
const PAGE = { width: PAGE_MM.width * PT, height: PAGE_MM.height * PT };
const MARGIN_X = PAGE_MM.marginX * PT;
const CONTENT = PAGE.width - 2 * MARGIN_X;
const MONO = 'DejaVuSansMono';
const SANS = 'Roboto';
const SYMBOLS = /((?:(?![−∂∆∏∑√∞∫≈≠≤≥■◊○●])[\u2190-\u2BFF])+)/;
const SUBSTITUTES = { '✅': '✔', '❌': '✘', '❎': '✘', '⭐': '★', '\uFE0F': '' };
const SIZES = { body: 10.5, h1: 16, h2: 13, h3: 11, h4: 10.5, table: 9, code: 8.5 };
const BULLETS = ['disc', 'circle', 'square'];
const ORDERED = ['decimal', 'lower-alpha', 'lower-roman'];
const PAGE_BREAK_STYLE = 'page-start';
const MAX_PASSES = 4;

const printable = (text) => text.replace(/[✅❌❎⭐\uFE0F]/g, (c) => SUBSTITUTES[c]);

function symbolRuns(run, font) {
  const base = typeof run === 'string' ? { text: run } : run;
  if (typeof base.text !== 'string') return [withSymbols(base, font)];
  const text = printable(base.text);
  if ((base.font || font) === MONO && !base.italics) return [{ ...base, text }];
  return text.split(SYMBOLS).map((part, i) => ({ ...base, text: part, ...(i % 2 ? { font: MONO, italics: false } : {}) })).filter((part) => part.text);
}

function withSymbols(node, inherited) {
  if (Array.isArray(node)) return node.map((child) => withSymbols(child, inherited));
  if (typeof node === 'string') return printable(node) === node && !SYMBOLS.test(node) ? node : { text: symbolRuns(node, inherited) };
  if (!node) return node;
  const font = node.font || inherited;
  const out = { ...node };
  for (const key of ['stack', 'ul', 'ol', 'columns']) if (node[key]) out[key] = withSymbols(node[key], font);
  if (node.table) out.table = { ...node.table, body: withSymbols(node.table.body, font) };
  if (Array.isArray(node.text)) out.text = node.text.flatMap((run) => symbolRuns(run, font));
  else if (typeof node.text === 'string') {
    const { link, linkToDestination } = node;
    const runs = symbolRuns(node.text, font);
    out.text = runs.length === 1 && !runs[0].font ? runs[0].text : runs.map((run) => ({ ...run, link, linkToDestination }));
  }
  return out;
}

function placeBookmarks({ outline, _root: root }, ids) {
  const pages = root.data.Pages.data.Kids;
  const queue = [...ids];
  const pageOf = new Map();
  const visit = (items) => {
    for (const item of items) {
      const id = queue.shift();
      pageOf.set(id, pages.indexOf(item.outlineData.Dest[0]) + 1);
      item.outlineData.Dest = new String(id);
      visit(item.children);
    }
  };
  visit(outline.children);
  return pageOf;
}

const dataUrl = (bytes, type) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(new Blob([bytes], { type }));
});

export async function markdownToPdf(markdown, {
  pdfMake, title: fallbackTitle, renderDiagram, theme = {}, loadImage, layout = normalizeLayout({}), assets = {}, fileName = '',
}) {
  const T = Object.fromEntries(Object.entries(themeColors(theme)).map(([k, v]) => [k, /^[0-9A-F]{6}$/.test(v) ? `#${v}` : v]));
  const bodyAlign = (b) => ({ alignment: b.align || layout.textAlign });
  const headingAlign = (b) => (b.align ? { alignment: b.align } : {});
  const info = analyzeDocument(markdown, fallbackTitle || 'Document');
  const { blocks, titleBlock, metaBlock } = info;
  const { diagrams, images, notes } = await loadResources(blocks, { renderDiagram, loadImage, transparent: Boolean(assets.watermark) });
  const features = layout.features;
  const numbers = layout.pageNumbers;
  const values = templateValues(info, layout, fileName);
  const useCover = Boolean(titleBlock) && layout.cover;
  const anchors = new Set(blocks.filter((b) => b.type === 'heading').map((b) => b.slug));
  const missingLinks = new Set();

  const pictures = {};
  const pictureKeys = new Map();
  const picture = (url) => {
    if (!pictureKeys.has(url)) {
      const key = `img${pictureKeys.size}`;
      pictureKeys.set(url, key);
      pictures[key] = url;
    }
    return pictureKeys.get(url);
  };
  for (const img of images.values()) if (img && !img.error && img.url) picture(img.url);
  const diagramUrls = new Map();
  for (const [code, d] of diagrams) if (d && !d.error) diagramUrls.set(code, picture(await dataUrl(d.data, 'image/png')));
  const bandPictures = {};
  for (const kind of ['header', 'footer']) {
    bandPictures[kind] = [];
    for (const img of assets[kind] || []) bandPictures[kind].push({ ...img, key: picture(img.url) });
  }
  const watermark = assets.watermark ? { ...assets.watermark, key: picture(assets.watermark.url) } : null;

  const inlineCodeFill = watermark ? withoutLightFills(T).inlineCode : T.inlineCode;
  const cellFill = (fill, solid = false) => {
    if (!fill || !watermark || solid) return { fillColor: fill };
    const { color, opacity } = seeThrough(fill, T.page);
    return { fillColor: color, fillOpacity: opacity };
  };
  const boxFill = (fill) => {
    const { fillColor, fillOpacity = 1 } = cellFill(fill);
    return { fillColor: () => fillColor, fillOpacity: () => fillOpacity };
  };

  function imageNode(seg, maxWidthPx = CONTENT_PX) {
    const img = images.get(seg.src);
    if (!img || img.error || !img.url) return { text: `[Image: ${seg.alt || seg.src}]`, italics: true, color: T.muted };
    const size = fitImage(img, maxWidthPx);
    return { image: pictureKeys.get(img.url), width: size.width * PX, height: size.height * PX };
  }

  function piece(seg, base) {
    const decoration = [seg.strike && 'lineThrough', seg.link && 'underline'].filter(Boolean);
    const out = {
      text: seg.text,
      bold: seg.bold || base.bold || undefined,
      italics: seg.italic || base.italic || undefined,
      font: seg.code ? MONO : undefined,
      fontSize: seg.code && !base.heading ? (base.fontSize || SIZES.body) - 1 : undefined,
      color: seg.link ? T.link : base.color,
      background: seg.code && !base.noCodeFill ? inlineCodeFill : undefined,
      decoration: decoration.length ? decoration : undefined,
    };
    if (seg.link && seg.link.startsWith('#')) {
      const anchor = seg.link.slice(1);
      if (anchors.has(anchor)) out.linkToDestination = `h-${anchor}`;
      else { missingLinks.add(seg.link); out.color = base.color; out.decoration = seg.strike ? 'lineThrough' : undefined; }
    } else if (seg.link) out.link = seg.link;
    return out;
  }

  function rich(text, base = {}, extra = {}) {
    const segs = parseInline(text);
    const parts = [];
    let line = [];
    const flush = () => { if (line.length) parts.push({ text: line, ...extra }); line = []; };
    for (const seg of segs) {
      if (seg.br) line.push('\n');
      else if (seg.image) { flush(); parts.push({ ...imageNode(seg, base.maxImageWidth), alignment: extra.alignment, margin: [0, 2, 0, 2] }); }
      else line.push(piece(seg, base));
    }
    flush();
    if (!parts.length) return { text: '', ...extra };
    return parts.length === 1 ? parts[0] : { stack: parts };
  }

  const thinLine = (color, width = CONTENT) => ({ canvas: [{ type: 'line', x1: 0, y1: 0, x2: width, y2: 0, lineWidth: 0.5, lineColor: color }] });

  function table(b, total = CONTENT) {
    const all = b.header ? [b.header, ...b.rows] : b.rows;
    const widths = columnWidths(all, Math.round(total * 20)).map((w) => w / 20 - 10.6);
    const keyCol = all[0].length === 2;
    const cell = (text, c, opts) => ({
      ...rich(text, { fontSize: SIZES.table, bold: opts.bold, color: opts.color, noCodeFill: true, maxImageWidth: (widths[c] - 2) / PX }, { alignment: b.aligns[c] || 'left' }),
      ...cellFill(opts.fill, opts.header),
      fontSize: SIZES.table,
    });
    const body = [];
    if (b.header) body.push(b.header.map((t, c) => cell(t, c, { fill: T.th, color: T.thText, bold: true, header: true })));
    b.rows.forEach((r, ri) => body.push(all[0].map((_, c) => cell(r[c] || '', c, {
      fill: keyCol && c === 0 ? T.key : ri % 2 === 1 ? T.band : undefined,
      bold: keyCol && c === 0 ? true : undefined,
    }))));
    return {
      table: { headerRows: b.header ? 1 : 0, keepWithHeaderRows: b.header ? 1 : 0, dontBreakRows: true, widths, body },
      layout: {
        hLineWidth: () => 0.5, vLineWidth: () => 0.5, hLineColor: () => T.rule, vLineColor: () => T.rule,
        paddingLeft: () => 5, paddingRight: () => 5, paddingTop: () => 3, paddingBottom: () => 3,
      },
      margin: [0, 0, 0, 10],
    };
  }

  function codeBlock(lines, total = CONTENT) {
    const list = lines.length ? lines : [''];
    return {
      unbreakable: list.length <= 45 || undefined,
      table: {
        widths: [total - 17],
        body: [[{
          stack: list.map((l) => ({ text: l.length ? l : ' ', preserveLeadingSpaces: true })),
          font: MONO, fontSize: SIZES.code, color: T.codeText, lineHeight: 1,
        }]],
      },
      layout: {
        ...boxFill(T.codeFill),
        hLineWidth: () => 0.5,
        vLineWidth: () => 0.5,
        hLineColor: () => T.codeBorder,
        vLineColor: () => T.codeBorder,
        paddingLeft: () => 8, paddingRight: () => 8,
        paddingTop: () => 5, paddingBottom: () => 5,
      },
      margin: [0, 0, 0, 10],
    };
  }

  function list(b) {
    const roots = [];
    const open = [];
    for (const it of b.items) {
      const level = Math.min(it.level, open.length);
      open.length = Math.min(open.length, level + 1);
      let cur = open[level];
      if (!cur || cur.ordered !== it.ordered) {
        const node = it.ordered ? { ol: [], type: ORDERED[level], start: level === 0 ? it.number : 1 } : { ul: [], type: BULLETS[level] };
        cur = { ordered: it.ordered, node, items: node.ol || node.ul };
        if (level === 0) roots.push(node);
        else open[level - 1].items.push(node);
        open[level] = cur;
        open.length = level + 1;
      }
      cur.items.push({ ...rich(it.text, {}, { alignment: it.align || b.align || layout.textAlign }), margin: [0, 0, 0, 3] });
    }
    return roots.map((node, i) => ({ ...node, margin: [0, 0, 0, i === roots.length - 1 ? 7 : 0] }));
  }

  let diagramIdx = 0;
  let diagramNotes = [];
  function diagram(b) {
    diagramIdx++;
    const code = b.lines.join('\n').trim();
    const d = diagrams.get(code);
    if (!d || d.error) {
      diagramNotes.push(`Diagram ${diagramIdx} could not be drawn (${d ? d.error : 'not rendered'}); it is included as code.`);
      return codeBlock(b.lines);
    }
    const size = fitDiagram(d);
    return { image: diagramUrls.get(code), width: size.width * PX, height: size.height * PX, alignment: 'center', margin: [0, 6, 0, 10] };
  }

  function callout(b, total = CONTENT) {
    const inner = total - 21 - 1.5;
    const children = [];
    for (const ib of b.blocks) {
      if (ib.type === 'para') children.push({ ...rich(ib.text, { maxImageWidth: inner / PX }, bodyAlign(ib)), margin: [0, 0, 0, 5] });
      else if (ib.type === 'heading') children.push({ ...rich(ib.text, { bold: true }, headingAlign(ib)), margin: [0, 0, 0, 5] });
      else if (ib.type === 'list') children.push(...list(ib));
      else if (ib.type === 'table') children.push(table(ib, inner));
      else if (ib.type === 'code' || ib.type === 'mermaid') children.push(codeBlock(ib.lines, inner));
      else if (ib.type === 'quote') children.push(callout(ib, inner));
    }
    return {
      unbreakable: true,
      table: { widths: [inner], body: [[{ stack: children.length ? children : [' '] }]] },
      layout: {
        ...boxFill(T.noteFill),
        hLineWidth: () => 0,
        vLineWidth: (i) => (i === 0 ? 3 : 0),
        vLineColor: () => T.noteBar,
        paddingLeft: () => 11, paddingRight: () => 10, paddingTop: () => 7, paddingBottom: () => 2,
      },
      margin: [0, 0, 0, 10],
    };
  }

  function titleBlockNodes(onCover) {
    const align = headingAlign(titleBlock);
    const out = [];
    if (info.kicker) out.push({ ...align, text: info.kicker.toUpperCase(), bold: true, color: T.kicker, fontSize: 13, characterSpacing: 2, margin: [0, onCover ? 130 : 0, 0, 6] });
    out.push({ ...align, text: info.mainTitle, bold: true, color: T.title, fontSize: onCover ? 30 : 24, margin: [0, info.kicker || !onCover ? 0 : 130, 0, 8] });
    if (info.subtitle) out.push({ ...align, text: info.subtitle, color: T.subtitle, fontSize: 14, margin: [0, 0, 0, 6] });
    out.push({ canvas: [{ type: 'line', x1: 0, y1: 0, x2: CONTENT, y2: 0, lineWidth: 1.5, lineColor: T.h1Rule }], margin: [0, 6, 0, onCover ? 30 : 4] });
    if (metaBlock) out.push(table(metaBlock));
    return out;
  }

  let bookmarkIds = [];
  const bookmark = (id, text, parentId) => {
    bookmarkIds.push(id);
    return { id, outline: true, outlineText: text, outlineParentId: parentId };
  };

  const sectionTitle = (id, text) => ({
    stack: [
      { text, ...bookmark(id, text), bold: true, color: T.h1, fontSize: SIZES.h1, margin: [0, 0, 0, 3] },
      { canvas: [{ type: 'line', x1: 0, y1: 0, x2: CONTENT, y2: 0, lineWidth: 1, lineColor: T.h1Rule }], margin: [0, 0, 0, 12] },
    ],
  });
  const subTitle = (text) => ({ text, bold: true, color: T.h2, fontSize: 12, margin: [0, 10, 0, 6], headlineLevel: 9 });

  function tocNodes(titleText, labels) {
    const entries = info.headings.filter((h) => h.level <= features.toc.depth);
    const style = [
      { bold: true, color: T.h1, margin: [0, 5, 0, 1] },
      { margin: [14, 0, 0, 1] },
      { color: T.muted, fontSize: 9.5, margin: [28, 0, 0, 0] },
    ];
    return [sectionTitle('section-contents', titleText), {
      table: {
        widths: ['*', 'auto'],
        dontBreakRows: true,
        body: entries.length ? entries.map((h) => {
          const s = style[Math.min(h.level, 3) - 1];
          const destination = `h-${h.slug}`;
          return [
            { text: h.text, linkToDestination: destination, ...s },
            { text: labels ? labels.get(destination) || '' : formatNumber(88, numbers.style), linkToDestination: destination, alignment: 'right', ...s, margin: [0, s.margin[1], 0, s.margin[3]] },
          ];
        }) : [[{ text: 'No headings yet.', color: T.muted }, '']],
      },
      layout: 'noBorders',
    }];
  }

  function controlNodes() {
    const c = features.control;
    const { details, history, team } = controlTables(c, info);
    const out = [sectionTitle('section-control', c.title || 'Document control')];
    if (details) out.push(table(details));
    if (history) out.push(subTitle('Version history'), table(history));
    if (team) out.push(subTitle('Team'), table(team));
    return out;
  }

  function build(labels) {
    diagramIdx = 0;
    diagramNotes = [];
    bookmarkIds = [];
    const content = [];
    const ancestors = [];
    const part = (nodes, breakAfter) => {
      if (nodes.length) content.push({ stack: nodes, ...(breakAfter ? { pageBreak: 'after' } : { margin: [0, 0, 0, 14] }) });
    };
    if (useCover) part(titleBlockNodes(true), true);
    if (titleBlock && !useCover) part(titleBlockNodes(false), false);
    if (features.control.enabled) part(controlNodes(), layout.sectionBreaks);
    if (features.toc.enabled && !info.contents) part(tocNodes(features.toc.title || 'Contents', labels), layout.sectionBreaks);

    let skipLevel = 0;
    let contentStarted = false;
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
        const previous = content[content.length - 1];
        if (layout.sectionBreaks && previous && !previous.pageBreak) previous.pageBreak = 'after';
        part(tocNodes(plain(b.text), labels), layout.sectionBreaks);
        continue;
      }
      switch (b.type) {
        case 'heading': {
          const lvl = info.levelOf(b);
          const base = { heading: true, noCodeFill: true, bold: true, fontSize: SIZES[`h${lvl}`], color: T[`h${lvl}`] };
          const node = {
            ...rich(b.text, base, headingAlign(b)),
            headlineLevel: lvl,
            fontSize: base.fontSize,
            bold: true,
            color: base.color,
            style: lvl === 1 && layout.sectionBreaks && contentStarted ? PAGE_BREAK_STYLE : undefined,
            margin: [0, [18, 15, 12, 10][lvl - 1], 0, lvl === 1 ? 3 : [0, 6, 5, 4][lvl - 1]],
          };
          const id = `h-${b.slug}`;
          const title = plain(b.text).trim();
          let line = node.stack ? node.stack.find((part) => part.text) : node.text && node;
          if (title && !line) {
            line = { text: '\u00A0', fontSize: 1, headlineLevel: lvl, style: node.style };
            node.style = undefined;
            content.push(line);
          }
          if (title) {
            ancestors.length = Math.min(ancestors.length, lvl - 1);
            Object.assign(line, bookmark(id, title, ancestors.findLast(Boolean)));
            ancestors[lvl - 1] = id;
          } else node.id = id;
          content.push(node);
          if (lvl === 1) content.push({ canvas: [{ type: 'line', x1: 0, y1: 0, x2: CONTENT, y2: 0, lineWidth: 1, lineColor: T.h1Rule }], margin: [0, 0, 0, 12] });
          break;
        }
        case 'para': {
          const parts = parseInline(b.text).filter((sg) => sg.image || sg.br || sg.text.trim());
          if (parts.length === 1 && parts[0].image) {
            const fig = parts[0];
            const img = imageNode(fig);
            content.push({ ...img, alignment: b.align || 'center', margin: [0, 6, 0, fig.title ? 3 : 10], headlineLevel: fig.title ? 9 : undefined });
            if (fig.title) content.push({ text: fig.title, italics: true, color: T.muted, fontSize: 9.5, alignment: b.align || 'center', margin: [0, 0, 0, 11] });
            break;
          }
          const leadsIn = /:$/.test(b.text) || (next && ['table', 'code', 'mermaid', 'list'].includes(next.type) && b.text.length < 200);
          content.push({ ...rich(b.text, {}, bodyAlign(b)), margin: [0, 0, 0, 7], headlineLevel: leadsIn ? 9 : undefined });
          break;
        }
        case 'list': content.push(...list(b)); break;
        case 'table': content.push(table(b)); break;
        case 'code': content.push(codeBlock(b.lines)); break;
        case 'mermaid': content.push(diagram(b)); break;
        case 'quote': content.push(callout(b)); break;
        case 'pagebreak': {
          const previous = content[content.length - 1];
          if (previous && !previous.pageBreak) previous.pageBreak = 'after';
          break;
        }
        default: break;
      }
      if (b.type !== 'hr' && b.type !== 'pagebreak') contentStarted = true;
    }
    if (!content.length) content.push({ text: '' });
    const lastNode = content[content.length - 1];
    if (lastNode.pageBreak === 'after') delete lastNode.pageBreak;

    const coverPages = useCover ? 1 : 0;
    const band = (kind, currentPage, pageCount) => {
      if (currentPage <= coverPages) return null;
      const cfg = layout[kind];
      const label = pageLabel(currentPage - 1 + numbers.start, pageCount, numbers);
      const slots = bandSlots(layout, kind, values).map(({ parts, text, pageNumber }) => {
        if (!text && !pageNumber) return '';
        const runs = parts.map((p) => (p.link ? { text: p.text, link: p.link, color: T.link, decoration: 'underline' } : p.text));
        return [...runs, ...(text && pageNumber ? ['  ·  '] : []), ...(pageNumber ? [label] : [])];
      });
      if (!slots.some((s) => s.length)) return null;
      const [left, center, right] = slots;
      const columns = center
        ? [{ text: left, width: '*' }, { text: center, width: '*', alignment: 'center' }, { text: right, width: '*', alignment: 'right' }]
        : [{ text: left, width: '*' }, { text: right, width: 'auto', alignment: 'right' }];
      const row = { columns, columnGap: 8, fontSize: cfg.size, color: T.muted, lineHeight: 1 };
      const rule = cfg.line ? thinLine(T.rule) : null;
      const height = cfg.size * 1.25;
      if (kind === 'header') {
        return withSymbols({ margin: [MARGIN_X, PAGE_MM.header * PT, MARGIN_X, 0], stack: [row, rule && { ...rule, margin: [0, 4, 0, 0] }].filter(Boolean) });
      }
      const top = Math.max(2, (PAGE_MM.bottom - PAGE_MM.footer) * PT - height - (rule ? 5 : 0));
      return withSymbols({ margin: [MARGIN_X, top, MARGIN_X, 0], stack: [rule && { ...rule, margin: [0, 0, 0, 4] }, row].filter(Boolean) });
    };

    return {
      pageSize: 'A4',
      pageMargins: [MARGIN_X, PAGE_MM.top * PT, MARGIN_X, PAGE_MM.bottom * PT],
      info: { title: info.titleText, author: info.author || undefined, subject: info.subtitle || undefined, creator: 'Markdown to Word' },
      images: pictures,
      defaultStyle: { font: SANS, fontSize: SIZES.body, lineHeight: 1.12, color: T.text },
      styles: { [PAGE_BREAK_STYLE]: {} },
      background: (currentPage) => {
        const out = [];
        if (T.page !== '#FFFFFF') out.push({ canvas: [{ type: 'rect', x: 0, y: 0, w: PAGE.width, h: PAGE.height, color: T.page }] });
        if (watermark) {
          const w = watermark.width * PT;
          const h = watermark.height * PT;
          out.push({ image: watermark.key, width: w, height: h, absolutePosition: { x: (PAGE.width - w) / 2, y: (PAGE.height - h) / 2 } });
        }
        if (currentPage > coverPages) {
          for (const kind of ['header', 'footer']) {
            for (const img of bandPictures[kind]) {
              out.push({ image: img.key, width: img.width * PT, height: img.height * PT, absolutePosition: { x: img.x * PT, y: (BANDS[kind].top + img.y) * PT } });
            }
          }
        }
        return out;
      },
      header: (currentPage, pageCount) => band('header', currentPage, pageCount),
      footer: (currentPage, pageCount) => band('footer', currentPage, pageCount),
      content: withSymbols(content),
    };
  }

  const pageBreakBefore = (node, { getFollowingNodesOnPage, getNodesOnNextPage, getPreviousNodesOnPage }) => {
    if (node.pageBreak) return false;
    if ([].concat(node.style || []).includes(PAGE_BREAK_STYLE)) return getPreviousNodesOnPage().length > 0;
    if (!node.headlineLevel) return false;
    return getFollowingNodesOnPage().every((n) => n.canvas || n.headlineLevel) && getNodesOnNextPage().length > 0;
  };

  const render = async (labels) => {
    const pdf = pdfMake.createPdf({ ...build(labels), pageBreakBefore });
    const pageOf = placeBookmarks(await pdf.getStream(), bookmarkIds);
    return { blob: await pdf.getBlob(), pageLabels: new Map([...pageOf].map(([id, page]) => [id, formatNumber(page - 1 + numbers.start, numbers.style)])) };
  };
  const hasToc = Boolean(info.contents) || features.toc.enabled;
  let labels = null;
  let { blob, pageLabels } = await render(labels);
  for (let pass = 1; hasToc && pass < MAX_PASSES; pass++) {
    if (labels && [...pageLabels].every(([id, label]) => labels.get(id) === label)) break;
    labels = pageLabels;
    ({ blob, pageLabels } = await render(labels));
  }
  notes.push(...diagramNotes);
  if (missingLinks.size) notes.push(`Links to missing sections were left as plain text: ${[...missingLinks].join(', ')}`);
  return { blob, notes };
}
