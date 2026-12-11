import {
  FEATURES, TOKENS, PAGE_FORMATS, NUMBER_STYLES, TEXT_ALIGNS, NUMBER_POSITIONS, STATUSES, CLASSIFICATIONS, WATERMARK_ANGLES,
  HISTORY_COLUMNS, TEAM_COLUMNS, BANDS, PAGE_MM, defaultLayout, layoutAssetIds,
} from './layout.js';
import { bandHtml } from './preview.js';
import { addAsset, removeAsset, getAsset, assetUrl, ACCEPT } from './images.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (v) => JSON.parse(JSON.stringify(v));
const round = (v) => Math.round(v * 10) / 10;

const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((o, k) => o[k], obj)[last] = value;
}

const options = (map, current) => Object.entries(map)
  .map(([value, label]) => `<option value="${esc(value)}"${String(current) === String(value) ? ' selected' : ''}>${esc(label)}</option>`).join('');
const listOptions = (list, current, empty) => options(Object.fromEntries(list.map((v) => [v, v || empty])), current);

const toggle = (path, value, label, note = '') => `
  <label class="switch-row"><input type="checkbox" data-path="${path}" data-rerender${value ? ' checked' : ''}>
    <span><strong>${esc(label)}</strong>${note ? `<small>${esc(note)}</small>` : ''}</span></label>`;
const text = (path, value, label, placeholder = '') => `
  <label class="field-row"><span>${esc(label)}</span><input type="text" data-path="${path}" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"></label>`;
const slotField = (path, value, label) => `
  <div class="field-row slot-row"><label for="f-${path}">${esc(label)}</label>
    <input type="text" id="f-${path}" data-path="${path}" value="${esc(value)}" autocomplete="off" spellcheck="false">
    <select data-insert-for="${path}" aria-label="Insert a field into ${esc(label)}">
      <option value="">+ Field</option>${Object.entries(TOKENS).map(([key, name]) => `<option value="${key}">${esc(name)}</option>`).join('')}
    </select></div>`;
const select = (path, html, label, kind = 'text') => `
  <label class="select-row"><span>${esc(label)}</span><select data-path="${path}" data-kind="${kind}" data-rerender>${html}</select></label>`;
const range = (path, value, label, min, max, step, unit = '') => `
  <label class="ie-slider"><span>${esc(label)}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${value}" data-path="${path}" data-kind="number"><output>${esc(value)}${unit}</output></label>`;

/**
 * getLayout() returns the layout; setLayout(layout) applies and saves it.
 * values() gives the header and footer token values of the open document; themeStyle() its CSS variables.
 */
export function initLayoutPanel({ getLayout, setLayout, values, themeStyle, notify }) {
  const body = $('layoutBody');
  const picker = Object.assign(document.createElement('input'), { type: 'file', accept: ACCEPT, hidden: true });
  document.body.appendChild(picker);
  const selected = { header: -1, footer: -1 };
  let pickFor = null;

  const update = (mutate, rerender = false) => {
    const next = clone(getLayout());
    mutate(next);
    setLayout(next);
    if (rerender) render();
    else renderBands();
  };

  function bandEditor(kind) {
    const cfg = getLayout()[kind];
    const img = cfg.images[selected[kind]];
    const record = img && getAsset(img.id);
    return `
      <div class="doc band-doc" data-band-editor="${kind}"></div>
      <p class="tp-note">Drag an image to move it. Arrow keys move the selected image, Shift moves it faster.</p>
      ${slotField(`${kind}.left`, cfg.left, 'Left')}
      ${slotField(`${kind}.center`, cfg.center, 'Center')}
      ${slotField(`${kind}.right`, cfg.right, 'Right')}
      <div class="band-tools">
        ${select(`${kind}.size`, options(Object.fromEntries([6, 7, 8, 9, 10, 11, 12, 14].map((n) => [n, `${n} pt`])), cfg.size), 'Text size', 'number')}
        ${toggle(`${kind}.line`, cfg.line, 'Divider line')}
        <button type="button" class="btn" data-act="add-image" data-band="${kind}">Add image</button>
      </div>
      ${record ? `
        <div class="band-image" data-band="${kind}">
          <img src="${esc(assetUrl(img.id))}" alt="">
          <div>
            ${range(`${kind}.images.${selected[kind]}.width`, round(img.width), 'Width', 3, Math.min(PAGE_MM.width, Math.floor((BANDS[kind].height * record.width) / record.height)), 0.5, ' mm')}
            ${range(`${kind}.images.${selected[kind]}.opacity`, img.opacity, 'Opacity', 0.05, 1, 0.05)}
            <small>Position ${round(img.x)} × ${round(img.y)} mm from the ${kind === 'header' ? 'top' : 'footer'} left corner</small>
          </div>
          <button type="button" class="el-reset" data-act="remove-image" data-band="${kind}">Remove</button>
        </div>` : ''}`;
  }

  function rowsEditor(path, rows, columns, noun) {
    return `
      <div class="rows-editor" style="--cols:${columns.length}">
        ${rows.length ? `<div class="rows-head">${columns.map(([, label]) => `<span>${esc(label)}</span>`).join('')}<span></span></div>` : ''}
        ${rows.map((row, i) => `<div class="rows-row">${columns.map(([key, label]) =>
          `<input type="text" data-path="${path}.${i}.${key}" value="${esc(row[key])}" aria-label="${esc(label)}" autocomplete="off">`).join('')}
          <button type="button" class="tp-close" data-act="remove-row" data-list="${path}" data-index="${i}" aria-label="Remove ${noun}">×</button></div>`).join('')}
        <button type="button" class="el-reset" data-act="add-row" data-list="${path}">Add ${noun}</button>
      </div>`;
  }

  const featureSettings = {
    toc(f) {
      return `${text('features.toc.title', f.title, 'Title', 'Contents')}
        ${select('features.toc.depth', options({ 1: 'Main sections', 2: 'Two levels', 3: 'Three levels' }, f.depth), 'Headings', 'number')}
        <p class="tp-note">A <code>## Contents</code> heading in the text is used in place of this one.</p>`;
    },
    control(f) {
      return `${text('features.control.title', f.title, 'Title', 'Document control')}
        ${text('features.control.id', f.id, 'Document ID', 'DOC-001')}
        ${text('features.control.version', f.version, 'Version', 'From the cover table')}
        ${select('features.control.status', listOptions(STATUSES, f.status, 'None'), 'Status')}
        ${select('features.control.classification', listOptions(CLASSIFICATIONS, f.classification, 'None'), 'Classification')}
        ${text('features.control.owner', f.owner, 'Owner', 'From the cover table')}
        ${text('features.control.reviewer', f.reviewer, 'Reviewed by')}
        ${text('features.control.approver', f.approver, 'Approved by')}
        ${text('features.control.date', f.date, 'Date', 'From the cover table')}
        <h4>Version history</h4>${rowsEditor('features.control.history', f.history, HISTORY_COLUMNS, 'version')}
        <h4>Team</h4>${rowsEditor('features.control.team', f.team, TEAM_COLUMNS, 'person')}`;
    },
    watermark(f) {
      const kinds = ['text', 'image'].map((k) => `<button type="button" data-act="watermark-kind" data-kind="${k}" aria-pressed="${f.kind === k}">${k === 'text' ? 'Text' : 'Image'}</button>`).join('');
      const own = f.kind === 'text' ? `
        ${text('features.watermark.text', f.text, 'Text', 'CONFIDENTIAL')}
        <label class="color-row"><input type="color" data-path="features.watermark.color" value="${esc(f.color)}"><span><strong>Color</strong></span></label>
        ${range('features.watermark.size', f.size, 'Size', 12, 200, 2, ' pt')}
        ${toggle('features.watermark.bold', f.bold, 'Bold')}` : `
        <div class="band-image">
          ${f.image && assetUrl(f.image) ? `<img src="${esc(assetUrl(f.image))}" alt="">` : '<span class="tp-note">No image yet.</span>'}
          <button type="button" class="btn" data-act="watermark-image">${f.image ? 'Replace image' : 'Choose image'}</button>
        </div>
        ${range('features.watermark.scale', f.scale, 'Width', 5, 100, 1, ' %')}`;
      return `<div class="seg wm-kind" role="group" aria-label="Watermark type">${kinds}</div>${own}
        ${range('features.watermark.opacity', f.opacity, 'Opacity', 0.03, 1, 0.01)}
        ${select('features.watermark.angle', options(WATERMARK_ANGLES, f.angle), 'Direction', 'number')}`;
    },
  };

  function render() {
    const layout = getLayout();
    const n = layout.pageNumbers;
    const scroll = body.scrollTop;
    body.innerHTML = `
      <section>
        <h3>Pages</h3>
        ${toggle('cover', layout.cover, 'Cover page', 'A single # Title and the table under it get a page of their own. Off puts the title at the top of the first page.')}
        ${toggle('sectionBreaks', layout.sectionBreaks, 'Start main sections on a new page', 'Also puts the contents and the document control table on pages of their own. Off keeps everything flowing.')}
        ${select('textAlign', options(TEXT_ALIGNS, layout.textAlign), 'Body text')}
        <p class="tp-note">Sets the alignment of paragraphs and lists. The align buttons in the editor change one block.</p>
      </section>
      <section><h3>Header</h3>${bandEditor('header')}</section>
      <section><h3>Footer</h3>${bandEditor('footer')}
        <p class="tp-note">Pick a field from <strong>+ Field</strong> to insert it at the cursor. A part between · separators is left out when its fields are empty. Write <code>[text](https://…)</code> for a link; <code>mailto:</code> and <code>tel:</code> links work too.</p>
      </section>
      <section>
        <h3>Page numbers</h3>
        ${toggle('pageNumbers.enabled', n.enabled, 'Show page numbers')}
        ${n.enabled ? `
          ${select('pageNumbers.position', options(NUMBER_POSITIONS, n.position), 'Position')}
          ${select('pageNumbers.format', options(Object.fromEntries(Object.entries(PAGE_FORMATS).map(([k, v]) => [k, v.replace('{n}', '1').replace('{total}', '9')])), n.format), 'Format')}
          ${select('pageNumbers.style', options(NUMBER_STYLES, n.style), 'Numerals')}
          <label class="select-row"><span>Start at</span><input type="number" min="1" max="9999" data-path="pageNumbers.start" data-kind="number" value="${n.start}"></label>
          <p class="tp-note">The cover page counts as page one but shows no number.</p>` : ''}
      </section>
      <section>
        <h3>Additional features</h3>
        ${FEATURES.map(({ key, label, description }) => {
          const f = layout.features[key];
          return `<div class="feature${f.enabled ? ' on' : ''}">${toggle(`features.${key}.enabled`, f.enabled, label, description)}
            ${f.enabled ? `<div class="feature-body">${featureSettings[key](f)}</div>` : ''}</div>`;
        }).join('')}
      </section>`;
    body.scrollTop = scroll;
    renderBands();
  }

  function renderBands() {
    const layout = getLayout();
    for (const el of body.querySelectorAll('[data-band-editor]')) {
      const kind = el.dataset.bandEditor;
      el.setAttribute('style', themeStyle());
      el.innerHTML = bandHtml(layout, kind, values(), assetUrl, { editable: true });
      el.querySelector(`.band-img[data-index="${selected[kind]}"]`)?.classList.add('selected');
    }
  }

  function readInput(el) {
    if (el.type === 'checkbox') return el.checked;
    if (el.dataset.kind === 'number' || el.type === 'number' || el.type === 'range') return Number(el.value);
    return el.value;
  }

  body.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.dataset.path || el.tagName === 'SELECT' || el.type === 'checkbox') return;
    if (el.type === 'number' && !(Number(el.value) >= 1)) return;
    const out = el.nextElementSibling;
    if (out && out.tagName === 'OUTPUT') out.textContent = `${el.value}${out.textContent.replace(/^[\d.]+/, '')}`;
    update((l) => setPath(l, el.dataset.path, readInput(el)));
  });
  body.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.insertFor) {
      insertField(el.dataset.insertFor, el.value);
      el.value = '';
      return;
    }
    if (el.dataset.path && el.hasAttribute('data-rerender')) update((l) => setPath(l, el.dataset.path, readInput(el)), true);
  });

  function insertField(path, key) {
    const input = body.querySelector(`input[data-path="${path}"]`);
    if (!input || !key) return;
    const token = `{${key}}`;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    input.setRangeText(token, start, end, 'end');
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function pickImage(target) {
    pickFor = target;
    picker.click();
  }
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file || !pickFor) return;
    const target = pickFor;
    pickFor = null;
    let record;
    try {
      record = await addAsset(file);
    } catch (err) {
      notify('err', `Could not add <strong>${esc(file.name)}</strong>: ${esc(err.message || err)}`);
      return;
    }
    if (target === 'watermark') {
      const old = getLayout().features.watermark.image;
      update((l) => { l.features.watermark.image = record.id; }, true);
      await releaseAssets([old]);
      return;
    }
    const height = BANDS[target].height;
    const width = round(Math.min(40, (Math.min(12, height - 6) * record.width) / record.height));
    const h = (width * record.height) / record.width;
    update((l) => {
      l[target].images.push({ id: record.id, width, x: PAGE_MM.marginX, y: Math.max(0, round((height - h) / 2)), opacity: 1 });
      selected[target] = l[target].images.length - 1;
    }, true);
  });

  async function releaseAssets(ids) {
    const used = new Set(layoutAssetIds(getLayout()));
    for (const id of ids) if (id && !used.has(id)) await removeAsset(id);
  }

  body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const kind = b.dataset.band;
    switch (b.dataset.act) {
      case 'add-image': pickImage(kind); break;
      case 'remove-image': {
        const index = selected[kind];
        const id = getLayout()[kind].images[index]?.id;
        selected[kind] = -1;
        update((l) => { l[kind].images.splice(index, 1); }, true);
        await releaseAssets([id]);
        break;
      }
      case 'add-row': update((l) => { getPath(l, b.dataset.list).push({}); }, true); break;
      case 'remove-row': update((l) => { getPath(l, b.dataset.list).splice(Number(b.dataset.index), 1); }, true); break;
      case 'watermark-kind': update((l) => { l.features.watermark.kind = b.dataset.kind; }, true); break;
      case 'watermark-image': pickImage('watermark'); break;
      default: break;
    }
  });

  function moveImage(kind, index, x, y, rerender) {
    const layout = getLayout();
    const img = layout[kind].images[index];
    const record = getAsset(img.id);
    const h = record ? (img.width * record.height) / record.width : 0;
    const nx = round(Math.min(PAGE_MM.width - img.width, Math.max(0, x)));
    const ny = round(Math.min(Math.max(0, BANDS[kind].height - h), Math.max(0, y)));
    update((l) => { Object.assign(l[kind].images[index], { x: nx, y: ny }); }, rerender);
  }

  body.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.band-img');
    if (!el) return;
    e.preventDefault();
    const editor = el.closest('[data-band-editor]');
    const kind = editor.dataset.bandEditor;
    const index = Number(el.dataset.index);
    const changed = selected[kind] !== index;
    selected[kind] = index;
    const rect = editor.getBoundingClientRect();
    const mm = PAGE_MM.width / rect.width;
    const start = { ...getLayout()[kind].images[index], px: e.clientX, py: e.clientY };
    let moved = false;
    const move = (ev) => {
      moved = true;
      moveImage(kind, index, start.x + (ev.clientX - start.px) * mm, start.y + (ev.clientY - start.py) * mm, false);
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (moved || changed) render();
      body.querySelector(`[data-band-editor="${kind}"] .band-img[data-index="${index}"]`)?.focus({ preventScroll: true });
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });

  body.addEventListener('keydown', (e) => {
    const el = e.target.closest('.band-img');
    if (!el) return;
    const step = e.shiftKey ? 5 : 1;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    const kind = el.closest('[data-band-editor]').dataset.bandEditor;
    const index = Number(el.dataset.index);
    if (e.key === 'Delete' || e.key === 'Backspace') { selected[kind] = index; body.querySelector(`[data-act="remove-image"][data-band="${kind}"]`)?.click(); return; }
    if (!delta) return;
    e.preventDefault();
    selected[kind] = index;
    const img = getLayout()[kind].images[index];
    moveImage(kind, index, img.x + delta[0], img.y + delta[1], true);
    body.querySelector(`[data-band-editor="${kind}"] .band-img[data-index="${index}"]`)?.focus({ preventScroll: true });
  });

  $('layoutReset').addEventListener('click', async () => {
    if (!confirm('Reset the header, footer, page numbers and features to their defaults?')) return;
    const ids = layoutAssetIds(getLayout());
    selected.header = selected.footer = -1;
    setLayout(defaultLayout());
    render();
    await releaseAssets(ids);
  });

  return { render, renderBands };
}
