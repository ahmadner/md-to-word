// Markdown preview that mirrors the Word layout produced by md2docx.js: same parser, same cover page,
// table of contents and heading levels. All text is escaped; only safe link targets are kept.
import { parseInline, plain, isContents, analyzeDocument, imageSources } from './md2docx.js';
import { BANDS, PAGE_MM, normalizeLayout, templateValues, bandSlots, pageLabel, controlTables } from './layout.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeHref = (href) => (/^(https?:|mailto:|tel:|#)/i.test(href) ? href : null);
const safeImageSrc = (src) => (/^(blob:|https?:|data:image\/)/i.test(src) ? src : null);
const pct = (v) => `${Math.round(v * 1000) / 1000}%`;

// Set by renderPreview: src -> { url, docWidth, path } or null when the image is missing.
let imageInfo = () => null;

function imageTag(s) {
  const info = imageInfo(s.src);
  const url = info && safeImageSrc(info.url);
  if (!url) return `<span class="img-missing" title="${esc(s.src)}">Image not found: ${esc(s.src)}</span>`;
  const width = info.docWidth && info.docWidth !== 'auto' ? ` style="width:${Number(info.docWidth)}%"`
    : info.width ? ` width="${Number(info.width)}"` : '';
  return `<img src="${esc(url)}" alt="${esc(s.alt)}"${s.title ? ` title="${esc(s.title)}"` : ''}${info.path ? ` data-path="${esc(info.path)}"` : ''}${width}>`;
}

function inline(text) {
  return parseInline(text).map((s) => {
    if (s.br) return '<br>';
    if (s.image) return imageTag(s);
    let h = esc(s.text);
    if (s.code) h = `<code>${h}</code>`;
    if (s.bold) h = `<strong>${h}</strong>`;
    if (s.italic) h = `<em>${h}</em>`;
    if (s.strike) h = `<del>${h}</del>`;
    if (s.link) {
      const href = safeHref(s.link);
      if (href) h = `<a href="${esc(href)}"${href.startsWith('#') ? '' : ' target="_blank" rel="noopener noreferrer"'}>${h}</a>`;
    }
    return h;
  }).join('');
}

function table(b) {
  const columns = b.header || b.rows[0];
  const keyCol = columns.length === 2;
  const align = (c) => (b.aligns[c] && b.aligns[c] !== 'left' ? ` style="text-align:${b.aligns[c]}"` : '');
  const head = b.header ? `<thead><tr>${b.header.map((h, c) => `<th${align(c)}>${inline(h)}</th>`).join('')}</tr></thead>` : '';
  const rows = b.rows.map((r) => `<tr>${columns.map((_, c) => `<td${align(c)}>${inline(r[c] || '')}</td>`).join('')}</tr>`).join('');
  return `<div class="table-wrap"><table${keyCol ? ' class="kv"' : ''}>${head}<tbody>${rows}</tbody></table></div>`;
}

const alignAttr = (a) => (a ? ` style="text-align:${a}"` : '');

// Items carry a nesting level (0-2) and their own list type, as in the Word numbering.
function list(items, align = '') {
  let html = '';
  const types = []; // ordered flag of each open list
  for (const it of items) {
    const level = Math.min(it.level, types.length);
    const openOrdered = level === 0 && it.number !== 1 ? `<ol start="${Number(it.number)}">` : '<ol>';
    if (level === types.length) {
      html += it.ordered ? openOrdered : '<ul>';
      types.push(it.ordered);
    } else {
      while (types.length > level + 1) html += '</li>' + (types.pop() ? '</ol>' : '</ul>');
      html += '</li>';
      if (types[level] !== it.ordered) {
        html += (types.pop() ? '</ol>' : '</ul>') + (it.ordered ? openOrdered : '<ul>');
        types.push(it.ordered);
      }
    }
    html += `<li${alignAttr(it.align || align)}>${inline(it.text)}`;
  }
  while (types.length) html += '</li>' + (types.pop() ? '</ol>' : '</ul>');
  return html;
}

const codeBlock = (lines) => `<pre class="code"><code>${esc(lines.join('\n'))}</code></pre>`;

export function bandHtml(layout, kind, values, assetUrl, { editable = false } = {}) {
  const cfg = layout[kind];
  const label = pageLabel(layout.pageNumbers.start, layout.pageNumbers.start, layout.pageNumbers);
  const texts = bandSlots(layout, kind, values).map(({ slot, parts, text, pageNumber }) => ({
    slot,
    html: [
      parts.map((p) => (p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener noreferrer">${esc(p.text)}</a>` : esc(p.text))).join(''),
      pageNumber ? esc(label) : '',
    ].filter(Boolean).join('  ·  '),
  }));
  const hasText = texts.some((t) => t.html);
  const slots = texts.map(({ slot, html }) => `<span class="s-${slot}">${html}</span>`);
  const images = cfg.images.map((img, i) => {
    const url = safeImageSrc(assetUrl(img.id) || '');
    if (!url) return '';
    return `<img class="band-img" src="${esc(url)}" alt="" data-index="${i}"${editable ? ' tabindex="0" draggable="false"' : ''} style="left:${pct((img.x / PAGE_MM.width) * 100)};top:${pct((img.y / BANDS[kind].height) * 100)};width:${pct((img.width / PAGE_MM.width) * 100)}${img.opacity < 1 ? `;opacity:${Number(img.opacity)}` : ''}">`;
  }).join('');
  if (!editable && !hasText && !images) return '';
  return `<div class="page-band page-band-${kind}${cfg.line && hasText ? ' ruled' : ''}" data-band="${kind}" style="--band-size:${Number(cfg.size)}">` +
    `<div class="band-text">${slots.join('')}</div>${images}</div>`;
}

/**
 * Renders Markdown to preview HTML.
 * Returns { html, headings: [{ id, text, level, line }], diagrams: [mermaid source], images: [src], title }.
 * Each diagram is an empty <figure class="diagram" data-diagram="i"> for the caller to fill.
 * `image(src)` gives { url, docWidth, path } for an image, or null when it is missing.
 */
export function renderPreview(markdown, { image = () => null, layout = normalizeLayout({}), assetUrl = () => null, fileName = '' } = {}) {
  imageInfo = image;
  const info = analyzeDocument(markdown, fileName || 'Document');
  const { blocks, titleBlock, metaBlock, levelOf } = info;
  const features = layout.features;
  const headings = info.headings.map((h) => ({ id: h.slug, text: h.text, level: h.level, line: h.line }));
  const diagrams = [];
  const bodyAlign = (b) => b.align || (layout.textAlign === 'left' ? '' : layout.textAlign);

  const block = (b, inQuote = false) => {
    switch (b.type) {
      case 'heading': {
        if (inQuote) return `<p${alignAttr(b.align)}><strong>${inline(b.text)}</strong></p>`;
        const lvl = levelOf(b);
        return `<h${lvl + 1} id="${esc(b.slug)}" class="wl${lvl}"${alignAttr(b.align)}>${inline(b.text)}</h${lvl + 1}>`;
      }
      case 'para': {
        const parts = parseInline(b.text).filter((s) => s.image || s.br || s.text.trim());
        if (parts.length === 1 && parts[0].image) {
          const f = parts[0];
          return `<figure class="figure"${alignAttr(b.align)}>${imageTag(f)}${f.title ? `<figcaption>${esc(f.title)}</figcaption>` : ''}</figure>`;
        }
        return `<p${alignAttr(bodyAlign(b))}>${inline(b.text)}</p>`;
      }
      case 'list': return list(b.items, bodyAlign(b));
      case 'table': return table(b);
      case 'code': return codeBlock(b.lines);
      case 'mermaid': {
        if (inQuote) return codeBlock(b.lines);
        const i = diagrams.push(b.lines.join('\n').trim()) - 1;
        return `<figure class="diagram" data-diagram="${i}"></figure>`;
      }
      case 'quote': return `<div class="callout">${b.blocks.map((x) => block(x, true)).join('')}</div>`;
      case 'pagebreak': return inQuote ? '' : '<div class="page-break" role="separator" aria-label="Page break"><span>Page break</span></div>';
      default: return '';
    }
  };

  const toc = (title) => {
    const items = headings.filter((h) => h.level <= features.toc.depth)
      .map((h) => `<li class="t${h.level}"><a href="#${esc(h.id)}">${esc(h.text)}</a></li>`).join('');
    return `<nav class="toc"><div class="toc-title">${esc(title)}</div><ul>${items}</ul></nav>`;
  };

  const values = templateValues(info, layout, fileName);
  const out = [bandHtml(layout, 'header', values, assetUrl)];
  if (titleBlock) {
    const titleAlign = alignAttr(titleBlock.align);
    out.push(`<header class="cover${layout.cover ? '' : ' inline'}">` +
      (info.kicker ? `<div class="kicker"${titleAlign}>${esc(info.kicker)}</div>` : '') +
      `<h1 id="${esc(titleBlock.slug)}"${titleAlign}>${esc(info.mainTitle)}</h1>` +
      (info.subtitle ? `<p class="subtitle"${titleAlign}>${esc(info.subtitle)}</p>` : '') +
      (metaBlock ? table(metaBlock) : '') +
      '</header>');
    if (layout.cover) out.push('<div class="page-break" role="separator" aria-label="End of the cover page"><span>End of the cover page</span></div>');
  }
  if (features.control.enabled) {
    const { details, history, team } = controlTables(features.control, info);
    out.push('<section class="doc-control">' +
      `<div class="toc-title">${esc(features.control.title || 'Document control')}</div>` +
      (details ? table(details) : '') +
      (history ? `<div class="sub-title">Version history</div>${table(history)}` : '') +
      (team ? `<div class="sub-title">Team</div>${table(team)}` : '') +
      '</section>');
  }
  if (features.toc.enabled && !info.contents) out.push(toc(features.toc.title || 'Contents'));

  let skipLevel = 0;
  for (const b of blocks) {
    if (b === titleBlock || b === metaBlock) continue;
    if (skipLevel) {
      if (b.type === 'heading' && b.level <= skipLevel) skipLevel = 0;
      else continue;
    }
    if (isContents(b)) {
      skipLevel = b.level;
      out.push(toc(plain(b.text)));
      continue;
    }
    out.push(block(b));
  }
  out.push(bandHtml(layout, 'footer', values, assetUrl));

  return {
    html: out.filter(Boolean).join('\n'),
    headings,
    diagrams,
    images: imageSources(blocks),
    title: titleBlock ? info.titleText : null,
  };
}
