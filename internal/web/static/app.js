'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const saved = {
  get(k, d) { try { const v = localStorage.getItem('pt.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('pt.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const state = {
  period: saved.get('period', 'session'),
  bits: saved.get('bits', true),
  theme: saved.get('theme', 'system'),
  // ?tab=system opens a tab directly (links and screenshots); otherwise the last one used
  tab: ['apps', 'ips', 'asns', 'peering', 'monitors', 'tools', 'system'].find(t => t === new URLSearchParams(location.search).get('tab')) || saved.get('tab', 'apps'),
  hidePrivate: saved.get('hidePrivate', false),
  app: null,
  appName: '',
  status: null,
  pendingExpand: null,
};

// ---------------------------------------------------------------- formatting

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function scaled(n, units, base) {
  let i = 0;
  while (n >= base && i < units.length - 1) { n /= base; i++; }
  const s = i === 0 ? n.toFixed(0) : n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : n.toFixed(0);
  return s + ' ' + units[i];
}
function fmtBytes(n) { return n ? scaled(n, ['B', 'kB', 'MB', 'GB', 'TB', 'PB'], 1000) : '0 B'; }
const fmtBytesCell = n => n ? fmtBytes(n) : '–';
// Rates arrive in bytes per second.
function fmtRateAlways(bps) {
  bps = bps || 0;
  return state.bits ? scaled(bps * 8, ['bps', 'kbps', 'Mbps', 'Gbps', 'Tbps'], 1000) : scaled(bps, ['B/s', 'kB/s', 'MB/s', 'GB/s'], 1000);
}
function fmtRate(bps) { return bps >= 0.5 ? fmtRateAlways(bps) : ''; }
const pad = n => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtTime(t) {
  if (!t) return '';
  const d = new Date(t * 1000), now = new Date();
  const hms = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  if (d.toDateString() === now.toDateString()) return hms;
  return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function isoTime(t) {
  if (!t) return '';
  const d = new Date(t * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function stamp() {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
// Sort key that orders IPv4 numerically and IPv6 after IPv4.
function ipKey(ip) {
  if (ip.includes('.') && !ip.includes(':')) return '4' + ip.split('.').map(o => o.padStart(3, '0')).join('.');
  const parts = ip.split('::');
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
  const full = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  return '6' + full.map(h => h.padStart(4, '0')).join(':');
}
// Country flag from an ISO code. Rendered with the embedded Twemoji flag
// font, because Windows has no colour flag emoji of its own.
function flag(cc) {
  if (!cc || !/^[A-Za-z]{2}$/.test(cc)) return '';
  const e = String.fromCodePoint(...[...cc.toUpperCase()].map(c => 0x1f1e6 + c.charCodeAt(0) - 65));
  return `<span class="flag" aria-hidden="true">${e}</span>`;
}
function place(r) {
  return [r.city, r.region, r.country].filter((v, i, a) => v && a.indexOf(v) === i).join(', ');
}

// Resolve a colour token (tokens use light-dark(), which only a real
// element can resolve) for the canvas charts.
let colorProbe;
function cssColor(name) {
  if (!colorProbe) {
    colorProbe = document.createElement('i');
    colorProbe.style.display = 'none';
    document.body.appendChild(colorProbe);
  }
  colorProbe.style.color = `var(${name})`;
  return getComputedStyle(colorProbe).color;
}
// Dark mode only: chart lines get a soft halo in their own colour so they read
// at a glance. Light mode stays flat.
function isDark() {
  return state.theme === 'dark' || (state.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
}
function strokeGlow(g, col, blur = 7) {
  if (isDark() && state.glow !== false) { g.shadowColor = withAlpha(col, 0.55); g.shadowBlur = blur; }
  g.stroke();
  g.shadowBlur = 0;
  g.shadowColor = 'rgba(0, 0, 0, 0)';
}
function withAlpha(rgb, a) {
  const m = rgb.match(/[\d.]+/g);
  return m ? `rgba(${m[0]}, ${m[1]}, ${m[2]}, ${a})` : rgb;
}
// App identity: the executable's own icon when the OS provides one, a
// lettered tile in a stable colour otherwise.
// Curated, deep tones (blue, cyan, teal, green, olive, amber, red, slate) that
// all keep white letters above 4.5:1 contrast.
const TILE_TONES = [[255, 0.1], [225, 0.09], [195, 0.08], [160, 0.09], [130, 0.08], [70, 0.09], [35, 0.1], [250, 0.02]];
function toneOf(s) {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const [hue, chroma] = TILE_TONES[h % TILE_TONES.length];
  return `--h:${hue};--c:${chroma}`;
}
function initials(name) {
  const m = String(name || '').match(/[A-Za-z0-9]/);
  return m ? m[0].toUpperCase() : '?';
}
function appIcon(key, name, size, id) {
  return `<span class="appicon${size ? ' ' + size : ''}"${id ? ` id="${id}"` : ''}><span class="mono" style="${toneOf(key || name)}">${esc(initials(name))}</span>`
    + `<img src="/api/icon?app=${encodeURIComponent(key)}" alt="" loading="lazy" decoding="async" onload="this.parentNode.classList.add('has-img')" onerror="this.remove()"></span>`;
}
function appCell(key, name) {
  return `<span class="appcell">${appIcon(key, name)}<span class="nm">${esc(name)}</span></span>`;
}

// ---------------------------------------------------------------- API

async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).error || msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return r.json();
}
const post = (path, body, type = 'text/plain') => api(path, { method: 'POST', headers: { 'X-PacketTrail': '1', 'Content-Type': type }, body });
function openLink(url) { post('/api/open?url=' + encodeURIComponent(url)).catch(e => toast('Could not open link: ' + e.message)); }

let toastTimer;
function toast(text, actionLabel, action) {
  const el = $('#toast');
  $('#toastText').textContent = text;
  const b = $('#toastAction');
  b.hidden = !actionLabel;
  b.textContent = actionLabel || '';
  b.onclick = () => { action && action(); el.classList.remove('show'); };
  el.classList.toggle('ok', /^(Copied|Saved)/.test(text));
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), actionLabel ? 9000 : 2600);
}

// ---------------------------------------------------------------- clipboard

const ICON_COPY = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 3.2V3a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHEVRON = '<svg class="chev-ic" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function copyBtn(value, label) {
  const l = esc(label || 'Copy ' + value);
  return `<button type="button" class="copy" data-copy="${esc(value)}" title="${l}" aria-label="${l}"><span class="ic ic-copy">${ICON_COPY}</span><span class="ic ic-done">${ICON_CHECK}</span></button>`;
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* unsupported */ }
    ta.remove();
    return ok;
  }
}
function flashDone(btn) {
  btn.classList.add('done');
  const label=btn.querySelector('span:not(.ic)');
  if(label && !label.querySelector('svg')){
    label.dataset.normal ||= label.textContent;
    label.textContent='✓ Copied';
  }
  clearTimeout(btn._t);
  btn._t = setTimeout(() => {btn.classList.remove('done'); if(label?.dataset.normal) label.textContent=label.dataset.normal;}, 1400);
}

// ---------------------------------------------------------------- tables

const allTables = [];

// Keep identity and sort visible. Optional fields return as the panel grows.
const fitOrder = {
  apps: 'name rateSum rateIn rateOut total spark ips pids rtt lossInPct uploadRule',
  flows: '_x ip proto port total rateIn rateOut host rtt lossInPct',
  ips: '_x ip total host rateIn rateOut apps country rtt lossInPct asn ports',
  asns: '_x asn org total ips rateIn rateOut countries apps rtt lossInPct',

};
const columnWidths = { _x:30,name:210,ip:180,host:180,org:180,pids:116,ptr:160,city:120,country:126,
  uploadRule:112,rateSum:110,rateIn:100,rateOut:100,total:98,in:106,out:106,apps:158,asn:106,
  spark:92,port:78,rtt:90,share:136,common:150,countries:136,policy:124,ports:94 };
const columnWidth = col => col.width ?? columnWidths[col.key] ?? Math.max(72,col.label.length * 7 + 30);
class Table {
  constructor(id, cols, opts = {}) {
    Object.assign(this, { id, cols, opts });
    this.el = $('#t-' + id);
    this.wrap = $('#wrap-' + id);
    this.rows = [];
    this.filter = '';
    this.limit = 500;
    this.ents = new Map();
    this.expanded = null;
    this.weights = saved.get('widths.' + id, {});
    this.manualWidths = saved.get('pixels.' + id, {});
    this.headSig = '';
    this.pending = false;
    this.holding = false;
    const defSort = opts.sort || { key: (cols.find(c => c.num) || cols[0]).key, dir: -1 };
    this.sort = saved.get('sort.' + (id === 'apps' ? 'apps.v2' : id), defSort);
    if (!cols.some(c => c.key === this.sort.key && !c.hidden && !c.nosort)) this.sort = defSort;
    this.el.innerHTML = '<thead></thead><tbody></tbody>';
    this.thead = this.el.tHead;
    this.tbody = this.el.tBodies[0];
    this.el.addEventListener('click', e => this.onClick(e));
    this.el.addEventListener('keydown', e => this.onKey(e));
    this.el.addEventListener('pointerdown', e => { if (e.button === 0 && this.tbody.contains(e.target)) this.holding = true; });
    new ResizeObserver(() => {
      const width = this.wrap.clientWidth;
      if (!width || width === this.layoutWidth) return;
      this.layoutWidth = width;
      this.wrap.style.setProperty('--vw', width + 'px');
      if (this.fit) this.render(true);
      this.layoutColumns?.();
    }).observe(this.wrap);
    if (this.sheetMode()) this.el.classList.add('sheet-rows');
    allTables.push(this);
  }
  // Details open in the right-hand inspector instead of under the row.
  sheetMode() { return !!(this.opts.expand && this.opts.expand.sheet); }
  visible(fit = this.fit) {
    const cols = this.cols.filter(c => !c.hidden);
    if (!fit) return cols.filter(c => !c.omitted);
    const order = fitOrder[this.id].split(' ');
    const keep = new Set(['_x', order.find(k => k !== '_x'), this.sort.key]);
    let room = (this.layoutWidth || 800) - 16;
    for (const c of cols) if (keep.has(c.key)) room -= columnWidth(c);
    for (const key of order) {
      const col = cols.find(c => c.key === key);
      if (!col || keep.has(key) || columnWidth(col) > room) continue;
      room -= columnWidth(col);
      keep.add(key);
    }
    return this.id === 'asns' ? order.filter(k=>keep.has(k)).map(k=>cols.find(c=>c.key===k)).filter(Boolean) : cols.filter(c => keep.has(c.key));
  }
  key(r) { return this.opts.rowKey ? this.opts.rowKey(r) : JSON.stringify(r); }
  // Snapshot only the view. Keep one incoming batch so Resume catches up
  // immediately without replaying polls or interrupting capture and diagnostics.
  addPauseControl(title) {
    this.pauseLabel = title;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn sm table-pause';
    button.setAttribute('aria-controls', this.el.id);
    button.onclick = () => this.setPause(this.pauseReason ? '' : 'manual');
    $('#count-' + this.id).before(button);
    this.pauseButton = button;
    this.setPause('');
    // Give the pointer time to reach a row or its copy button between polls.
    this.tbody.addEventListener('pointermove', () => {
      if (this.pauseReason) return;
      clearTimeout(this.aimTimer);
      this.aimTimer = setTimeout(() => {
        this.aimTimer = null;
        this.flushRows();
      }, 1800);
    }, {passive:true});
    this.tbody.addEventListener('focusout', () => queueMicrotask(() => this.flushRows()));
  }
  setPause(reason) {
    if (!this.pauseButton) return;
    if (this.id === 'ips' && !reason) clearPinnedAddress();
    this.pauseReason = reason;
    const b = this.pauseButton;
    b.textContent = reason ? 'Resume' : 'Pause';
    b.setAttribute('aria-label', b.textContent + ' ' + this.pauseLabel + ' table updates');
    b.classList.toggle('paused', !!reason);
    b.title = (reason === 'details' ? 'Table paused while details are open. Close details or resume to see live rows.' :
      reason ? 'Resume table updates.' : 'Pause this table to inspect, copy or export rows.') +
      ' Capture and diagnostics continue.';
    clearTimeout(this.aimTimer);
    this.aimTimer = null;
    if (!reason) this.flushRows();
  }
  holdDetails() {
    if (!this.pauseReason) this.setPause('details');
  }
  releaseDetails() {
    if (this.pauseReason === 'details') this.setPause('');
  }
  flushRows() {
    if (!this.nextRows || this.pauseReason || this.aimTimer || this.frozen() ||
        this.tbody.querySelector(':focus-visible')) return;
    this.rows = this.nextRows;
    this.nextRows = null;
    this.render();
  }
  setRows(rows) {
    if (!this.pauseButton) {
      this.rows = rows || [];
      this.render();
      return;
    }
    this.nextRows = rows || [];
    this.flushRows();
  }
  value(c, r) { return c.sortVal ? c.sortVal(r) : r[c.key]; }
  filtered(rows = this.rows) {
    if (this.opts.prefilter) rows = rows.filter(this.opts.prefilter);
    const terms = this.filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
    // Match network tokens before sorting and pagination, including CSV exports.
    if (this.id === 'ips' || this.id === 'asns') {
      const i = terms.findIndex(t => /^as\d+$/.test(t));
      if (i !== -1) {
        const asn = Number(terms.splice(i, 1)[0].slice(2));
        rows = rows.filter(r => r.asn === asn);
      }
    }
    if (terms.length) {
      rows = rows.filter(r => {
        const hay = this.cols.map(c => (c.text ? c.text(r) : r[c.key]) ?? '').join(' ').toLowerCase();
        return terms.every(t => hay.includes(t));
      });
    }
    return this.sorted(rows);
  }
  sorted(rows) {
    const col = this.cols.find(c => c.key === this.sort.key) || this.cols[0];
    const dir = this.sort.dir;
    const empty = v => v === undefined || v === null || v === '';
    return rows.slice().sort((a, b) => {
      const x = this.value(col, a), y = this.value(col, b);
      if (empty(x) || empty(y)) return empty(x) === empty(y) ? 0 : empty(x) ? 1 : -1; // blanks last
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
      return String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' }) * dir;
    });
  }
  // While the user is pressing in the table or has text selected in it, the
  // DOM is left alone so the selection survives the live refresh.
  frozen() {
    if (this.holding) return true;
    const s = window.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return false;
    return this.el.contains(s.getRangeAt(0).commonAncestorContainer);
  }
  cellHtml(c, r) { return c.html ? c.html(r) : esc(c.fmt ? c.fmt(r[c.key], r) : r[c.key]); }
  makeEnt(k) {
    const tr = document.createElement('tr');
    tr.dataset.key = k;
    if (this.opts.onSelect || this.opts.expand) {
      tr.className = 'clickable';
      tr.tabIndex = 0;
    }
    if (this.opts.expand) tr.setAttribute('aria-expanded', 'false');
    this.fillCells(tr, this.visible());
    return { tr, html: [], tips: [], sel: false, xr: null, row: null };
  }
  fillCells(tr, cols) {
    tr.replaceChildren();
    for (const c of cols) {
      const td = tr.insertCell();
      td.className = ((c.cls || '') + (c.num ? ' num' : '')).trim();
    }
  }
  render(force) {
    if (this.id === 'asns') exchangeMap();
    const filtered = this.filtered();
    if (this.id === "apps") updateRateScale(filtered);
    const rows = this.opts.displayRows ? this.opts.displayRows(filtered, this.rows) : filtered;
    this.pending = !force && this.frozen();
    this.updateCount(this.opts.displayRows ? filtered : rows);
    if (this.pending) return;
    const cols = this.visible();
    const arrow = `<span class="arrow">${this.sort.dir > 0 ? '▲' : '▼'}</span>`;
    const head = '<tr>' + cols.map(c => {
      const sorted = this.sort.key === c.key;
      const cls = [c.num ? 'num' : '', sorted ? 'sorted' : '', c.nosort ? 'nosort' : '', c.cls && c.cls.includes('chev') ? 'chev' : ''].join(' ').trim();
      const title = c.nosort ? '' : esc(c.title || 'Sort by ' + c.label);
      const sortState = sorted ? ` aria-sort="${this.sort.dir > 0 ? 'ascending' : 'descending'}"` : '';
      return `<th class="${cls}" data-key="${c.key}" title="${title}"${sortState}>${esc(c.label)}${sorted ? arrow : ''}</th>`;
    }).join('') + '</tr>';
    if (head !== this.headSig) {
      this.thead.innerHTML = head;
      this.headSig = head;
      if (this.el.classList.contains('fitted-table')) {
        const signature = cols.map(c => c.key).join('|');
        if (signature !== this.columnSignature) {
          this.columnSignature = signature;
          // Keep expanded diagnostics and their event streams mounted.
          for (const ent of this.ents.values()) {
            if (!ent.html) continue;
            this.fillCells(ent.tr, cols);
            ent.html = [];
            ent.tips = [];
            if (ent.xr) ent.xr.cells[0].colSpan = cols.length;
          }
        }
        this.setupWidths(cols);
      }

    }
    const seen = new Set();
    let cursor = this.tbody.firstChild;
    const skipClosing = () => { while (cursor && cursor.classList.contains('closing')) cursor = cursor.nextSibling; };
    let displayed = 0;
    for (const r of rows) {
      if (displayed >= this.limit) break;
      if (r.section) {
        const key = 'section:' + r.section;
        seen.add(key);
        let ent = this.ents.get(key);
        if (!ent) {
          const tr = document.createElement('tr');
          tr.className = 'process-section';
          const th = document.createElement('th');
          const label = document.createElement('button');
          label.className = 'process-section-label';
          const name = r.section;
          label.onclick = () => {
            if (closedSections.has(name)) closedSections.delete(name);
            else closedSections.add(name);
            this.render(true);
          };
          const count = document.createElement('span');
          count.className = 'process-section-count';
          label.append(r.section + ' ', count);
          th.append(label);
          tr.append(th);
          ent = {tr, count};
          this.ents.set(key, ent);
        }
        ent.tr.firstChild.colSpan = cols.length;
        ent.count.parentElement.setAttribute('aria-expanded', !closedSections.has(r.section));
        ent.count.title = 'Sum of process memory. Shared pages may be counted more than once.';
        ent.count.textContent = '(' + r.count + ')　' + (r.filtered ? 'Filtered · ' : '') + r.cpu.toFixed(1) + '% CPU　' + fmtBytes(r.mem);
        skipClosing();
        if (cursor === ent.tr) cursor = cursor.nextSibling;
        else this.tbody.insertBefore(ent.tr, cursor);
        continue;
      }
      displayed++;
      const k = this.key(r);
      if (seen.has(k)) continue;
      seen.add(k);
      let ent = this.ents.get(k);
      if (!ent) { ent = this.makeEnt(k); this.ents.set(k, ent); }
      ent.row = r;
      if (this.id === 'ips') ent.tr.classList.toggle('pinned-ip', r.ip === pinnedAddress);
      cols.forEach((c, i) => {
        const h = this.cellHtml(c, r);
        if (ent.html[i] !== h) { ent.tr.cells[i].innerHTML = h; ent.html[i] = h; }
        if (c.tip) {
          const t = c.tip(r) || '';
          if (ent.tips[i] !== t) { ent.tr.cells[i].title = t; ent.tips[i] = t; }
        }
      });
      const sel = !!(this.opts.selected && this.opts.selected(r));
      if (sel !== ent.sel) { ent.tr.classList.toggle('sel', sel); ent.sel = sel; }
      skipClosing();
      if (cursor === ent.tr) cursor = cursor.nextSibling;
      else this.tbody.insertBefore(ent.tr, cursor);
      if (ent.xr) {
        skipClosing();
        if (cursor === ent.xr) cursor = cursor.nextSibling;
        else this.tbody.insertBefore(ent.xr, cursor);
      }
    }
    for (const [k, ent] of this.ents) {
      if (seen.has(k)) continue;
      ent.tr.remove();
      if (ent.xr) { stopDiag(ent.xr); ent.xr.remove(); }
      this.ents.delete(k);
      if (this.expanded === k) this.collapse();
    }
  }
  updateCount(rows) {
    const c = $('#count-' + this.id);
    if (!c) return;
    let count = `${rows.length.toLocaleString()} ${rows.length === 1 ? 'row' : 'rows'}`;
    if (rows.length !== this.rows.length) count += ` of ${this.rows.length.toLocaleString()}`;
    if (rows.length > this.limit) count += ` · first ${this.limit} shown; export includes all`;
    if (this.pending) count += ' · updates paused while text is selected';
    c.textContent = !rows.length && this.filter ? 'No matches · clear the filter' : count;
  }
  // Allocate the automatic widths first. Manual changes grow or shrink the table itself.
  setupWidths(cols) {
    const group = document.createElement('colgroup');
    this.el.querySelector(':scope > colgroup')?.remove();
    this.el.prepend(group);
    const fields = cols.map(c => {
      const col = document.createElement('col');
      group.append(col);
      const weight = this.weights[c.key];
      return { col, key: c.key, width: Number.isFinite(weight) && weight > 0 ? weight : columnWidth(c) };
    });
    const minimum = cols.reduce((sum,c) => sum + columnWidth(c),0);
    const total = fields.reduce((sum,f) => sum + f.width,0);
    const grips = [];
    this.layoutColumns = () => {
      const style = getComputedStyle(this.wrap);
      // A hidden tab can rebuild its columns (e.g. after a limit reset).
      // Reuse its last visible width since showing it at the same size skips resize.
      const widthPx = this.wrap.clientWidth || this.layoutWidth || 0;
      const available = widthPx - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const base = Math.max(minimum,available);
      let width = 0;
      for (const f of fields) {
        const px = this.manualWidths[f.key];
        f.pixels = Number.isFinite(px) ? px : base * f.width / total;
        f.col.style.width = f.pixels + 'px';
        width += f.pixels;
      }
      this.el.style.width = width + 'px';
      for (const update of grips) update();
    };
    this.layoutColumns();
    for (const [i,c] of cols.entries()) {
      if (!c.label) continue;
      const th = this.thead.rows[0].cells[i];
      const grip = document.createElement('span');
      grip.className = 'column-grip';
      grip.tabIndex = 0;
      grip.setAttribute('role','separator');
      grip.setAttribute('aria-orientation','vertical');
      grip.setAttribute('aria-label','Resize ' + c.label);
      grip.title = 'Drag or use arrow keys to resize · Double-click to reset this column';
      th.append(grip);
      const field = fields[i];
      grip.setAttribute('aria-valuemin','54');
      grip.setAttribute('aria-valuemax','2400');
      const announce = () => {
        grip.setAttribute('aria-valuenow',Math.round(field.pixels));
        grip.setAttribute('aria-valuetext',Math.round(field.pixels)+' pixels');
      };
      grips.push(announce);
      announce();
      const save = () => saved.set('pixels.' + this.id,this.manualWidths);
      const resize = width => {
        if (width == null) delete this.manualWidths[c.key];
        else this.manualWidths[c.key] = Math.min(2400,Math.max(54,width));
        this.layoutColumns();
      };
      grip.ondblclick = () => { resize(null); save(); };
      grip.onkeydown = e => {
        if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        resize(field.pixels + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 24 : 8));
        save();
      };
      grip.onpointerdown = e => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
        grip.classList.add('dragging');
        const original = this.manualWidths[c.key], start = field.pixels;
        grip.onpointermove = ev => {
          if (ev.pointerId === e.pointerId) resize(start + ev.clientX - e.clientX);
        };
        grip.onpointercancel = () => resize(original);
        grip.onlostpointercapture = () => {
          grip.classList.remove('dragging');
          grip.onpointermove = grip.onlostpointercapture = grip.onpointercancel = null;
          save();
        };
      };
    }
  }
  onClick(e) {
    if (e.target.closest('.column-grip')) return;
    const th = e.target.closest('th');
    if (th && this.thead.contains(th)) {
      const col = this.cols.find(c => c.key === th.dataset.key);
      if (!col || col.nosort) return;
      if (this.sort.key === col.key) this.sort.dir *= -1;
      else this.sort = { key: col.key, dir: col.num ? -1 : 1 };
      saved.set('sort.' + (this.id === 'apps' ? 'apps.v2' : this.id), this.sort);
      this.render(true);
      return;
    }
    if (e.target.closest('button, a, input, .xrow')) return;
    const tr = e.target.closest('tbody tr[data-key]');
    if (!tr || e.detail > 1) return; // a double-click is for selecting text
    const s = window.getSelection();
    if (s && !s.isCollapsed && tr.contains(s.anchorNode)) return; // the user was selecting text
    this.activate(tr.dataset.key);
  }
  onKey(e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tbody tr[data-key]')) {
      e.preventDefault();
      this.activate(e.target.dataset.key);
    }
  }
  activate(k) {
    if (this.id === "asns") networkSection = networkView === "peering" ? "peering" : "overview";
    const ent = this.ents.get(k);
    if (!ent) return;
    if (this.opts.onSelect) this.opts.onSelect(ent.row);
    else if (this.opts.expand) this.toggle(k);
  }
  async toggle(k) {
    if (this.sheetMode()) return this.toggleSheet(k);
    if (this.expanded === k) return this.collapse();
    this.collapse();
    const ent = this.ents.get(k);
    if (!ent) return;
    this.holdDetails();
    this.expanded = k;
    ent.tr.classList.add('open');
    ent.tr.setAttribute('aria-expanded', 'true');
    const xr = document.createElement('tr');
    xr.className = 'xrow';
    const td = xr.insertCell();
    td.colSpan = this.visible().length;
    td.innerHTML = '<div class="xwrap"><div class="xclip"><div class="xpanel"><div class="xloading">Loading…</div></div></div></div>';
    ent.xr = xr;
    // Give the (local, fast) request a moment so the panel opens at its
    // final height instead of growing after it lands.
    await Promise.race([this.loadPanel(ent.row, xr.querySelector('.xpanel')), sleep(160)]);
    if (this.expanded !== k || ent.xr !== xr) return;
    ent.tr.after(xr);
    xr.getBoundingClientRect(); // commit the collapsed state before opening
    xr.classList.add('open');
    xr.querySelectorAll('.seg').forEach(seg => { placeThumb(seg); setTimeout(() => { placeThumb(seg); seg.classList.add('ready'); }, 60); });
  }
  // Inspector version of toggle: the row is marked open and its details fill
  // the panel on the right. Clicking another row swaps the content in place;
  // clicking the open row again closes the panel.
  async toggleSheet(k) {
    if (this.expanded === k) return this.collapse();
    const ent = this.ents.get(k);
    if (!ent) return;
    this.markOpen(this.expanded, false);
    this.holdDetails();
    this.expanded = k;
    this.markOpen(k, true);
    const panel = document.createElement('div');
    panel.className = 'xpanel in-sheet';
    panel.innerHTML = '<div class="xloading">Loading…</div>';
    this.sheetPanel = panel;
    // Give the local request a moment so the panel opens with its content.
    await Promise.race([this.loadPanel(ent.row, panel), sleep(160)]);
    if (this.expanded !== k || this.sheetPanel !== panel) { if (panel._diag) panel._diag.stop(true); return; }
    inspector.show(this, panel);
  }
  markOpen(k, on) {
    const ent = k != null && this.ents.get(k);
    if (!ent) return;
    ent.tr.classList.toggle('open', on);
    ent.tr.setAttribute('aria-expanded', String(on));
  }
  collapse() {
    if (this.expanded == null) return;
    // A direct switch to another row must keep the current snapshot.
    queueMicrotask(() => { if (this.expanded == null) this.releaseDetails(); });
    if (this.sheetMode()) {
      this.markOpen(this.expanded, false);
      this.expanded = null;
      this.sheetPanel = null;
      inspector.close(this);
      return;
    }
    const k = this.expanded;
    this.expanded = null;
    const ent = this.ents.get(k);
    if (!ent) return;
    ent.tr.classList.remove('open');
    ent.tr.setAttribute('aria-expanded', 'false');
    const xr = ent.xr;
    ent.xr = null;
    if (xr) stopDiag(xr);
    if (!xr || !xr.isConnected) return;
    xr.classList.add('closing');
    xr.classList.remove('open');
    const done = () => xr.remove();
    xr.addEventListener('transitionend', e => { if (e.target.classList.contains('xwrap')) done(); });
    setTimeout(done, 400);
  }
  async loadPanel(row, panel) {
    try {
      const ex = this.opts.expand;
      const d = ex.url ? await api(ex.url(row)) : row;
      this.fillPanel(panel, d, row);
    } catch (e) {
      panel.innerHTML = `<div class="xloading">Could not load details: ${esc(e.message)}</div>`;
      panel._built = false;
    }
  }
  fillPanel(panel, d, row) {
    const ex = this.opts.expand;
    if (!panel._built) {
      panel.innerHTML = ex.skeleton;
      panel._built = true;
      if (ex.init) ex.init(panel, d, row);
    }
    if (ex.update) ex.update(panel,d,row);
    const out = ex.render(d,row);
    for (const [name, html] of Object.entries(out.sections)) {
      const el = panel.querySelector(`[data-sec="${name}"]`);
      if (el && el._h !== html) { el.innerHTML = html; el._h = html; }
    }
    panel._text = out.text;
  }
  refreshExpanded() {
    if (this.expanded == null || this.pauseReason || this.frozen()) return Promise.resolve();
    const ent = this.ents.get(this.expanded);
    if (this.sheetMode()) {
      const p = this.sheetPanel;
      if (!ent || !p || !p.isConnected || selectionIn(p)) return Promise.resolve();
      return this.loadPanel(ent.row, p);
    }
    if (!ent || !ent.xr) return Promise.resolve();
    return this.loadPanel(ent.row, ent.xr.querySelector('.xpanel'));
  }
  expandKey(k) {
    if (this.ents.has(k) && this.expanded !== k) {
      this.toggle(k);
      const ent = this.ents.get(k);
      ent.tr.scrollIntoView({ block: 'nearest' });
    }
  }
  csv(sep) {
    const cols = (this.id==='asns' ? this.visible() : this.cols).filter(c => c.csv !== false);
    const q = v => {
      if (typeof v === 'number') return String(v);
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keep spreadsheets from evaluating text as formulas
      return /[",;\r\n]/.test(s) || s.includes(sep) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [cols.map(c => q(c.csvLabel || c.label)).join(sep)];
    for (const r of this.filtered()) lines.push(cols.map(c => q(c.csv ? c.csv(r) : r[c.key])).join(sep));
    return lines.join('\r\n') + '\r\n';
  }
}

function releaseTablePointer() {
  for (const t of allTables) {
    if (!t.holding) continue;
    t.holding = false;
    setTimeout(() => { t.flushRows(); if (t.pending) t.render(); }, 0);
  }
}
window.addEventListener('pointerup', releaseTablePointer);
window.addEventListener('pointercancel', releaseTablePointer);
document.addEventListener('selectionchange', () => {
  for (const t of allTables) {
    t.flushRows();
    if (t.pending && !t.frozen()) t.render();
  }
});

// ---------------------------------------------------------------- columns

function spark(values) {
  if (!values || !values.length) return '<svg class="spark" width="64" height="18"></svg>';
  const max = Math.max(...values, 1);
  const w = 64, h = 18, n = values.length;
  const pts = values.map((v, i) => `${(i * (w - 1) / (n - 1)).toFixed(1)},${(h - 1 - (v / max) * (h - 3)).toFixed(1)}`).join(' ');
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline points="${pts}" fill="none" stroke="var(--accent)" stroke-width="1.3" stroke-linejoin="round"/></svg>`;
}
function countryHtml(r) {
  if (r.scope) return `<span class="tag">${esc(r.scope)}</span>`;
  if (!r.country) return '';
  return `${flag(r.cc)}<span>${esc(r.country)}</span>`;
}
const countryText = r => r.scope ? r.scope : `${r.cc || ''} ${r.country || ''}`;
const countrySort = r => r.scope ? '~' + r.scope : (r.country || '');
const asnText = r => r.asn ? 'AS' + r.asn : '';
let pinnedAddress = '';
function pinnableIPCell(r) {
  const label = r.ip === pinnedAddress ? 'Unpin' : 'Pin';
  return ipCell(r) + `<button class="pin-ip" title="${label} address" aria-label="${label} ${esc(r.ip)}" data-pin-ip="${esc(r.ip)}">${label}</button>`;
}
function clearPinnedAddress() {
  if (!pinnedAddress) return;
  pinnedAddress = '';
  $('#ipActions')?.remove();
  tables.ips.render(true);
}
function unpinAddress() {
  const ip = pinnedAddress;
  clearPinnedAddress();
  if (tables.ips.pauseReason === 'pin') tables.ips.setPause('');
  $('#t-ips [data-pin-ip="' + CSS.escape(ip) + '"]')?.focus({preventScroll:true});
}
function pinAddress(button) {
  const ip = button.dataset.pinIp;
  if (ip === pinnedAddress) return unpinAddress();
  $('#ipActions')?.remove();
  pinnedAddress = ip;
  if (!tables.ips.pauseReason) tables.ips.setPause('pin');
  tables.ips.render(true);
  const bar = document.createElement('div');
  bar.id = 'ipActions';
  bar.className = 'caption-row';
  bar.innerHTML = `<strong>Pinned · ${esc(ip)}</strong><button class="btn sm" data-copy="${esc(ip)}">Copy IP</button>
    <button class="btn sm" data-test="ping">Ping</button><button class="btn sm" data-test="mtr">MTR</button>
    <button class="btn sm" data-monitor>Monitor</button><button class="btn sm" data-unpin>Unpin</button>`;
  $('#tab-ips .toolbar').after(bar);
  bar.onclick = e => {
    const action = e.target.closest('button');
    if (!action) return;
    if (action.dataset.test) testTarget(ip, action.dataset.test);
    if (action.hasAttribute('data-monitor')) addMonitor({target:ip,name:ip,method:'icmp',interval:2});
    if (action.hasAttribute('data-unpin')) unpinAddress();
  };
}
$('#t-ips').addEventListener('click', e => {
  const button = e.target.closest('[data-pin-ip]');
  if (button) pinAddress(button);
});

function ipCell(r) {
  return `<span class="ipv">${esc(r.ip)}</span>${copyBtn(r.ip, 'Copy IP address')}`;
}
const chevCol = () => ({ key: '_x', label: '', nosort: true, csv: false, cls: 'chev', html: () => CHEVRON });
const rateCols = () => [
  // Download + upload together, first: sort by it to catch whatever is using
  // the most bandwidth right now (the table re-sorts as rates change).
  { key: 'rateSum', label: 'Total rate', num: true, fmt: (v, r) => fmtRate((r.rateIn || 0) + (r.rateOut || 0)), sortVal: r => (r.rateIn || 0) + (r.rateOut || 0), cls: 'rate-sum', title: 'Current download + upload rate combined. Click to sort: whatever is using the most bandwidth right now goes to the top.', csvLabel: 'Total rate (bytes/s)', csv: r => Math.round((r.rateIn || 0) + (r.rateOut || 0)) },
  { key: 'rateIn', label: '↓ Rate', num: true, fmt: fmtRate, cls: 'rate-rx', title: 'Current download rate', csvLabel: 'Down rate (bytes/s)', csv: r => Math.round(r.rateIn) },
  { key: 'rateOut', label: '↑ Rate', num: true, fmt: fmtRate, cls: 'rate-tx', title: 'Current upload rate', csvLabel: 'Up rate (bytes/s)', csv: r => Math.round(r.rateOut) },
];
const byteCols = () => [
  { key: 'in', label: 'Downloaded', num: true, fmt: fmtBytesCell, csvLabel: 'Bytes down' },
  { key: 'out', label: 'Uploaded', num: true, fmt: fmtBytesCell, csvLabel: 'Bytes up' },
  { key: 'total', label: 'Total', num: true, fmt: fmtBytesCell, csvLabel: 'Bytes total' },
];
const timeCols = () => [
  { key: 'first', label: 'First seen', num: true, fmt: fmtTime, tip: r => isoTime(r.first), csv: r => isoTime(r.first) },
  { key: 'last', label: 'Last seen', num: true, fmt: fmtTime, tip: r => isoTime(r.last), csv: r => isoTime(r.last) },
];
// Passive path quality from the OS TCP stack: average smoothed RTT and the
// share of sent bytes TCP had to retransmit (a loss signal).
function fmtRTT(v) {
  if (v === undefined || v === null || v < 0) return '–';
  return v < 1 ? '<1 ms' : v < 100 ? v.toFixed(1) + ' ms' : Math.round(v) + ' ms';
}
function retransHtml(r) {
  if (!r.retrans) return '<span class="dim">–</span>';
  const p = r.retransPct;
  const cls = p >= 5 ? 'bad' : p >= 1 ? 'warn' : '';
  return `<span class="q ${cls}" title="${esc(fmtBytes(r.retrans))} retransmitted">${p < 0.01 ? '<0.01' : p.toFixed(2)}%</span>`;
}
function lossHtml(r) {
  const p = r.lossInPct;
  if (p === undefined || p === null || p < 0) return '<span class="dim">–</span>';
  const cls = p >= 2 ? 'bad' : p >= 0.5 ? 'warn' : '';
  return `<span class="q ${cls}">${p === 0 ? '0' : p < 0.01 ? '<0.01' : p.toFixed(2)}%</span>`;
}
const qualityCols = () => [
  { key: 'rtt', label: 'RTT', num: true, fmt: fmtRTT, sortVal: r => (r.rtt >= 0 ? r.rtt : ''), title: 'Average TCP round-trip time, measured passively by the OS', csvLabel: 'Avg RTT (ms)', csv: r => (r.rtt >= 0 ? r.rtt : '') },
  { key: 'lossInPct', label: 'Loss ↓', num: true, html: lossHtml, sortVal: r => (r.lossInPct >= 0 ? r.lossInPct : ''), title: 'Download side: gaps your PC detected in data it received (loss or reordering on the way to you). Windows, admin mode.', csvLabel: 'Download loss estimate (%)', csv: r => (r.lossInPct >= 0 ? r.lossInPct : '') },
  { key: 'retransPct', label: 'Retrans ↑', num: true, html: retransHtml, sortVal: r => r.retransPct || 0, title: 'Upload side: share of bytes your PC sent that TCP had to retransmit', csvLabel: 'Retransmitted (% of sent)', csv: r => r.retransPct || 0 },
  { key: 'retrans', label: 'Retransmitted bytes', hidden: true, csvLabel: 'Bytes retransmitted' },
];
const geoCols = () => [
  { key: 'country', label: 'Country', cls: 'country', html: countryHtml, text: countryText, sortVal: countrySort, csv: r => r.scope ? '(' + r.scope + ')' : r.country },
  { key: 'cc', label: 'CC', hidden: true },
  { key: 'city', label: 'City', cls: 'trunc', tip: r => r.region ? `${r.city}, ${r.region}` : r.city },
  { key: 'region', label: 'Region', hidden: true },
  { key: 'asn', label: 'ASN', cls: 'mono-sm', fmt: (v, r) => asnText(r), text: asnText, sortVal: r => r.asn || '', csv: r => r.asn || '' },
  { key: 'asOrg', label: 'AS organisation', cls: 'trunc', tip: r => r.asOrg },
  { key: 'network', label: 'Network', hidden: true },
];

// ---------------------------------------------------------------- detail panels

const IP_SKELETON = `
  <div class="xgrid">
    <div class="xtop" data-sec="head"></div>
    <div class="xkpis" data-sec="stats"></div>
    <div class="xcol" data-sec="facts"></div>
    <div class="xcol"><div class="xtitle">Applications talking to this IP</div><div data-sec="apps"></div></div>
    <div class="xdiag"></div>
  </div>`;

function kpi(label, value, rate, cls) {
  return `<div class="kpi"><span class="lbl">${label}</span><span class="val">${value}</span>${rate !== undefined ? `<span class="rate ${cls || ''}">${rate || '&nbsp;'}</span>` : ''}</div>`;
}

function renderIP(d) {
  const where = place(d);
  const loc = d.scope
    ? `<span class="tag">${esc(d.scope)}</span><span class="muted">address, not looked up</span>`
    : where ? `${flag(d.cc)}${esc(where)}` : '<span class="muted">Unknown location</span>';
  const org = d.asn ? `<span class="dot">·</span><span>AS${d.asn} ${esc(d.asOrg)}</span>` : '';
  const head = `
    <div class="xid">
      <div class="xip"><span class="mono">${esc(d.ip)}</span>${copyBtn(d.ip, 'Copy IP address')}</div>
      <div class="xsub">${loc}${org}</div>
    </div>
    <button type="button" class="btn sm" data-copy-details>${ICON_COPY}<span>Copy details</span></button>`;
  const stats = kpi('Downloaded', fmtBytes(d.in), fmtRate(d.rateIn), 'rx') + kpi('Uploaded', fmtBytes(d.out), fmtRate(d.rateOut), 'tx')
    + kpi('Avg RTT', fmtRTT(d.rtt)) + kpi('Loss ↓ (est.)', d.lossInPct >= 0 ? `${d.lossInPct.toFixed(2)}%` : '–', d.lossInPct >= 0 ? 'download side' : '', d.lossInPct >= 2 ? 'bad' : d.lossInPct >= 0.5 ? 'warn' : '') + kpi('Retrans ↑', d.retrans ? `${d.retransPct.toFixed(2)}%` : '–', d.retrans ? fmtBytes(d.retrans) : '', d.retransPct >= 5 ? 'bad' : d.retransPct >= 1 ? 'warn' : '')
    + kpi('First seen', fmtTime(d.first)) + kpi('Last seen', fmtTime(d.last));
  const none = t => `<span class="muted">${t}</span>`;
  const hosts = d.hosts && d.hosts.length
    ? `<div class="chips">${d.hosts.map(h => `<span class="chip"><span>${esc(h)}</span>${copyBtn(h)}</span>`).join('')}</div>`
    : none(d.scope ? 'none seen' : 'none seen; the app may use its own DNS (DoH)');
  const facts = [
    ['Hostnames (DNS)', hosts],
    ['Reverse DNS', d.ptr ? `<span class="mono">${esc(d.ptr)}</span>${copyBtn(d.ptr)}` : none(d.scope ? 'not looked up' : 'no PTR record')],
    ['Network', d.network ? `<span class="mono">${esc(d.network)}</span>${copyBtn(d.network)}` : none('–')],
    ['ASN', d.asn ? `<span class="mono">AS${d.asn}</span>${copyBtn('AS' + d.asn)}<span class="muted">${esc(d.asOrg)}</span>` : none('–')],
    ['Location', d.scope ? none('–') : where ? `${flag(d.cc)}${esc(where)}${d.cc ? ` <span class="muted">(${esc(d.cc)})</span>` : ''}` : none('unknown')],
  ];
  const factsHtml = '<dl class="xfacts">' + facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('') + '</dl>';
  const apps = d.apps.length ? `<table class="mini"><thead><tr><th>Application</th><th class="num">Port</th><th class="num">↓ Rate</th><th class="num">↑ Rate</th><th class="num">Down</th><th class="num">Up</th><th class="num">Last seen</th></tr></thead><tbody>${
    d.apps.map(a => `<tr><td class="trunc" title="${esc(a.name)}">${appCell(a.key, a.name)}</td><td class="num dim">${a.proto} ${a.dir === 'in' ? '←' : '→'} ${a.port}</td><td class="num rate-rx">${fmtRate(a.rateIn)}</td><td class="num rate-tx">${fmtRate(a.rateOut)}</td><td class="num">${fmtBytesCell(a.in)}</td><td class="num">${fmtBytesCell(a.out)}</td><td class="num" title="${isoTime(a.last)}">${fmtTime(a.last)}</td></tr>`).join('')
  }</tbody></table>` : none('No traffic in this period');
  const text = [
    `IP: ${d.ip}`,
    `Hostnames (DNS): ${(d.hosts || []).join(', ') || '-'}`,
    `Reverse DNS: ${d.ptr || '-'}`,
    `Location: ${d.scope ? d.scope + ' address' : (where || '-') + (d.cc ? ` (${d.cc})` : '')}`,
    `ASN: ${d.asn ? `AS${d.asn} ${d.asOrg}` : '-'}`,
    `Network: ${d.network || '-'}`,
    `Path quality: avg RTT ${fmtRTT(d.rtt)}, download loss ${d.lossInPct >= 0 ? d.lossInPct.toFixed(2) + '%' : 'n/a'}, retransmitted ${d.retrans ? d.retransPct.toFixed(2) + '% (' + fmtBytes(d.retrans) + ')' : 'none'}`,
    `Traffic (${periodLabel().toLowerCase()}): down ${fmtBytes(d.in)}, up ${fmtBytes(d.out)}, first seen ${isoTime(d.first)}, last seen ${isoTime(d.last)}`,
    `Applications: ${d.apps.map(a => `${a.name} ${a.proto}/${a.port} (${fmtBytes(a.total)})`).join('; ') || '-'}`,
  ].join('\r\n');
  return { sections: { head, stats, facts: factsHtml, apps }, text };
}

const ASN_SKELETON = `
  <div class="network-inspector">
    <div class="xtop" data-sec="head"></div>
    <div class="network-bar">
      <button class="btn sm" data-network-section="overview">Overview</button>
      <button class="btn sm" data-network-section="ips">Remote IPs</button>
      <button class="btn sm" data-network-section="peering">Peering</button>
      <div class="spacer"></div>
      <button class="btn sm" data-step="-1">↑ Previous</button>
      <button class="btn sm" data-step="1">↓ Next</button>
    </div>
    <div data-pane="overview">
      <div data-sec="metrics"></div>
      <div class="xtitle">Prefixes carrying your traffic</div>
      <div data-sec="prefixes"></div>
    </div>
    <div data-pane="ips" hidden>
      <div class="network-bar"><input type="search" class="field" id="networkIPSearch" placeholder="Filter IP, hostname, app or location" aria-label="Search network IPs"><span data-sec="openIPs"></span></div>
      <div data-sec="ips"></div>
    </div>
    <div data-pane="peering" hidden>
      <div data-sec="facts"></div>
      <div class="xtitle">Internet exchanges · shared first</div>
      <div data-sec="ixes"></div>
      <p class="muted">Shared presence does not confirm a direct peering relationship.</p>
    </div>
  </div>`;

function renderASN(d,r) {
  const title = d.asn ? `<span class="mono">AS${d.asn}</span>${copyBtn('AS' + d.asn)}<span class="org">${esc(d.org)}</span>` : `<span class="org">${esc(d.org || d.key)}</span>`;
  const head = `<div class="xid"><div class="xip">${title}</div><div class="xsub">${d.ips.length} IP${d.ips.length === 1 ? '' : 's'} · ${d.prefixes.length} prefix${d.prefixes.length === 1 ? '' : 'es'} in this period</div></div>
    <button type="button" class="btn sm" data-copy-details>${ICON_COPY}<span>Copy details</span></button>`;
  const prefixes = d.prefixes.length ? `<table class="mini"><thead><tr><th>Network</th><th>Location</th><th class="num">IPs</th><th class="num">RTT</th><th class="num">Retrans</th><th class="num">Down</th><th class="num">Up</th></tr></thead><tbody>${
    d.prefixes.slice(0, 40).map(p => `<tr><td class="mono-sm">${esc(p.network)}${p.network.includes('/') ? copyBtn(p.network) : ''}</td><td class="trunc">${flag(p.cc)}${esc(p.city || p.cc || '')}</td><td class="num">${p.ips}</td><td class="num">${fmtRTT(p.rtt)}</td><td class="num">${retransHtml(p)}</td><td class="num">${fmtBytesCell(p.in)}</td><td class="num">${fmtBytesCell(p.out)}</td></tr>`).join('')
  }</tbody></table>` : '<span class="muted">No prefixes</span>';
  const peer = r.share == null ? {sections:{facts:peerState.data?.unavailable ? 'Peering information unavailable.' : 'Peering data is available for external ASNs only.',ixes:'–'}} : renderPeer(r);
  const metrics = '<div class="xkpis">'+kpi('Total traffic',fmtBytes(r.total))+kpi('Downloaded',fmtBytes(r.in),fmtRate(r.rateIn),'rx')+
    kpi('Uploaded',fmtBytes(r.out),fmtRate(r.rateOut),'tx')+kpi('Avg RTT',fmtRTT(r.rtt))+
    kpi('Loss ↓',lossHtml(r))+kpi('Retrans ↑',retransHtml(r))+'</div><div data-chart>'+networkChart(r)+'</div>'+
    `<p>Applications · ${esc(r.apps||'–')}</p><p>Countries · ${esc(r.countries||'–')}</p>`;
  const openIPs = r.asn ? `<button class="btn primary sm" data-peer-ips="${r.asn}">Open filtered list ↗</button>` : '';
  const text = [
    d.asn ? `AS${d.asn} ${d.org}` : d.org,
    'Prefixes: ' + d.prefixes.map(p => `${p.network} (${p.ips} IPs, ${fmtBytes(p.total)})`).join('; '),
    'IPs: ' + d.ips.map(i => `${i.ip}${i.host ? ' ' + i.host : ''} (${fmtBytes(i.total)})`).join('; '),
  ].join('\r\n');
  return { sections: { head, prefixes, metrics, openIPs, ...peer.sections }, text: peer.text ? text+"\r\n"+peer.text : text };
}

// ---------------------------------------------------------------- path visualisation

const trimTo = (s, n) => (s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s);
// Exchange peering LANs are often not announced, so they have no ASN; the
// reverse DNS usually gives them away.
const isIX = h => /(^|[.-])(ixp?|napafrica|dinx|jinx|cinx|linx|decix|de-cix|ams-ix|equinix-ix)([.-]|$)/i.test(h.host || '') || /exchange|napafrica/i.test(h.asOrg || '');
// A private address is "your LAN" only until the path first leaves it. Past
// that point the server marks the hop zone "provider": a provider's router
// answering from a private address, with inAsn set when the public hops on
// both sides of it are in one network.
const PROVIDER_PRIVATE = 'Routers that answer from private addresses after the path has left your LAN. They are inside a provider\'s network; the addresses don\'t say whose.';
// lastNet is the last public hop before this one on its path (route map only).
function hopKind(h, own, lastNet) {
  if (!h.addr) return 'none';
  if (h.scope) {
    if (h.zone !== 'provider') return 'local';
    const asn = h.inAsn || (lastNet && lastNet.asn);
    return own && own.has(asn) ? 'own' : 'net';
  }
  if (own && own.has(h.asn)) return 'own';
  if (isIX(h)) return 'ix';
  return 'net';
}
function segKey(h) {
  if (!h.addr) return null;
  if (h.inAsn) return 'as:' + h.inAsn;
  if (h.zone === 'provider') return 'provider';
  if (h.scope) return 'scope:' + h.scope;
  if (!h.asn && isIX(h)) return 'ix';
  return h.asn ? 'as:' + h.asn : 'unknown';
}
function segLabel(h) {
  if (h.inAsn) return `AS${h.inAsn} ${h.inOrg || ''}`;
  if (h.zone === 'provider') return 'Private IPs';
  if (h.scope === 'private') return 'Your LAN';
  if (h.scope === 'cgnat') return 'Carrier NAT';
  if (h.scope) return h.scope;
  if (!h.asn && isIX(h)) return 'Internet exchange';
  return h.asn ? `AS${h.asn} ${h.asOrg || ''}` : 'Unknown network';
}
function hopNetwork(h) {
  if (h.asn) return `AS${h.asn} ${h.asOrg}`;
  if (h.inAsn) return `private address inside AS${h.inAsn} ${h.inOrg || ''}`;
  if (h.zone === 'provider') return 'private address inside a provider\'s network';
  if (h.zone === 'lan') return 'private address on your LAN';
  return h.scope;
}
function shortHost(h) {
  if (!h.addr) return 'no reply';
  if (!h.host) return h.addr;
  const p = h.host.split('.');
  return p.length > 3 ? p.slice(0, 2).join('.') : h.host;
}
function hopTitle(h) {
  return [`Hop ${h.ttl}: ${h.host ? h.host + ' ' : ''}${h.addr || 'no reply'}`, hopNetwork(h),
    h.recv ? `avg ${fmtMs(h.avg)} ms (best ${fmtMs(h.best)}, worst ${fmtMs(h.worst)})` : '', h.sent ? `${h.loss.toFixed(1)}% loss` : ''].filter(Boolean).join('\n');
}

// A left-to-right diagram of one traced path, grouped into network bands.
function pathStrip(d) {
  const hops = d.hops || [];
  if (!hops.length) return '';
  const nodeW = 116, padL = 74, H = 128, cy = 66;
  const W = padL + hops.length * nodeW + 16;
  const segs = [];
  let cur = null;
  hops.forEach((h, i) => {
    const k = segKey(h) || (cur ? cur.key : 'unknown');
    if (!cur || cur.key !== k) {
      cur = { key: k, label: h.addr ? segLabel(h) : '', from: i, to: i };
      segs.push(cur);
    } else {
      cur.to = i;
      if (!cur.label && h.addr) cur.label = segLabel(h);
    }
  });
  const X = i => padL + i * nodeW + nodeW / 2;
  let svg = '';
  segs.forEach((s, si) => {
    const x0 = padL + s.from * nodeW + 4, x1 = padL + (s.to + 1) * nodeW - 4;
    const local = s.key.startsWith('scope:') || s.key === 'provider';
    // Keep narrow network bands readable; the complete organisation stays on hover.
    const label = s.key.startsWith('as:') ? `AS${s.key.slice(3)}` : s.label;
    const title = s.key === 'provider' ? PROVIDER_PRIVATE : s.label || '';
    svg += `<g class="path-band"><title>${esc(title)}</title>`
      + `<rect x="${x0}" y="12" width="${x1 - x0}" height="${H - 22}" rx="12" class="band ${local ? 'local' : 'b' + (si % 6)}"/>`
      + `<text x="${x0 + 10}" y="29" class="band-label">${esc(trimTo(label, Math.floor((x1 - x0 - 16) / 6.4)))}</text></g>`;
  });
  svg += `<line x1="52" y1="${cy}" x2="${X(0)}" y2="${cy}" class="edge"/>`;
  for (let i = 1; i < hops.length; i++) {
    const dashed = !hops[i].addr || !hops[i - 1].addr;
    svg += `<line x1="${X(i - 1)}" y1="${cy}" x2="${X(i)}" y2="${cy}" class="edge${dashed ? ' dashed' : ''}"/>`;
  }
  svg += `<g class="pc-node"><rect x="12" y="${cy - 15}" width="40" height="30" rx="8"/><text x="32" y="${cy + 4}">PC</text></g>`;
  hops.forEach((h, i) => {
    const last = i === hops.length - 1 && d.reached;
    const cls = !h.addr ? 'none' : h.loss >= 50 ? 'bad' : h.loss > 0 ? 'warn' : 'ok';
    svg += `<g class="hop-node ${cls}${last ? ' dest' : ''}"><title>${esc(hopTitle(h))}</title>`
      + `<text x="${X(i)}" y="${cy - 16}" class="node-ttl">${h.ttl}</text>`
      + `<circle cx="${X(i)}" cy="${cy}" r="${last ? 9 : 7}"/>`
      + `<text x="${X(i)}" y="${cy + 25}" class="node-label">${esc(trimTo(shortHost(h), 17))}</text>`
      + `<text x="${X(i)}" y="${cy + 39}" class="node-ms">${h.recv ? fmtMs(h.avg) + ' ms' : ''}</text></g>`;
  });
  return `<div class="path-strip"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Path to ${esc(d.target)}">${svg}</svg></div>`;
}

// ---- route map: traces to the top networks merged into one tree

const routeState = { es: null, targets: [], routes: [], running: false };

function routeTreeSVG(routes, own) {
  const nodes = new Map();
  const edges = new Map();
  routes.forEach((r, ri) => {
    let prev = 'PC', gap = false, lastNet = null;
    for (const h of r.path.hops) {
      if (!h.addr) { gap = true; continue; }
      let n = nodes.get(h.addr);
      if (!n) { n = { key: h.addr, h, col: h.ttl, rows: [], kind: hopKind(h, own, lastNet) }; nodes.set(h.addr, n); }
      if (!h.scope) lastNet = h;
      n.col = Math.min(n.col, h.ttl);
      if (!n.rows.includes(ri)) n.rows.push(ri);
      const ek = prev + '>' + h.addr;
      if (!edges.has(ek)) edges.set(ek, { a: prev, b: h.addr, dashed: gap, rows: [] });
      edges.get(ek).rows.push(ri);
      prev = h.addr;
      gap = false;
    }
    r.lastKey = prev;
  });
  const rowH = 54, colW = 122, padT = 30, padL = 70;
  let maxCol = 1;
  for (const n of nodes.values()) maxCol = Math.max(maxCol, n.col);
  // y = average row of the routes through the node; then de-overlap per column
  const cols = new Map();
  for (const n of nodes.values()) {
    n.y = padT + (n.rows.reduce((a, b) => a + b, 0) / n.rows.length) * rowH;
    if (!cols.has(n.col)) cols.set(n.col, []);
    cols.get(n.col).push(n);
  }
  for (const list of cols.values()) {
    list.sort((a, b) => a.y - b.y);
    for (let i = 1; i < list.length; i++) if (list[i].y - list[i - 1].y < rowH * 0.9) list[i].y = list[i - 1].y + rowH * 0.9;
  }
  const pcY = padT + ((routes.length - 1) / 2) * rowH;
  const X = c => padL + c * colW;
  const H = Math.max(...[...nodes.values()].map(n => n.y), pcY, padT + (routes.length - 1) * rowH) + 40;
  const labelX = X(maxCol) + 34; // destination names line up in one column
  const W = labelX + 290;
  const pos = k => (k === 'PC' ? { x: 34, y: pcY } : { x: X(nodes.get(k).col), y: nodes.get(k).y });
  let svg = '';
  for (const e of edges.values()) {
    const a = pos(e.a), b = pos(e.b);
    const mx = (a.x + b.x) / 2;
    svg += `<path d="M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}" class="tree-edge${e.dashed ? ' dashed' : ''}" style="stroke-width:${Math.min(4, 1.2 + e.rows.length * 0.35)}"/>`;
  }
  svg += `<g class="pc-node"><rect x="14" y="${pcY - 15}" width="40" height="30" rx="8"/><text x="34" y="${pcY + 4}">PC</text></g>`;
  const exits = new Set(routes.map(r => {
    const first = r.path.hops.find(h => h.addr && !h.scope && !own.has(h.asn));
    return first && first.addr;
  }).filter(Boolean));
  for (const n of nodes.values()) {
    const kind = n.kind;
    const cls = n.h.loss >= 50 ? ' bad' : n.h.loss > 0 ? ' warn' : '';
    svg += `<g class="tree-node ${kind}${cls}${exits.has(n.key) ? ' exit' : ''}"><title>${esc(hopTitle(n.h))}</title>`
      + `<circle cx="${X(n.col)}" cy="${n.y}" r="7"/>`
      + `<text x="${X(n.col)}" y="${n.y - 12}" class="node-label">${esc(trimTo(shortHost(n.h), 18))}</text>`
      + `<text x="${X(n.col)}" y="${n.y + 20}" class="node-ms">${n.h.recv ? fmtMs(n.h.avg) + ' ms' : ''}</text></g>`;
  }
  routes.forEach(r => {
    if (!r.lastKey || r.lastKey === 'PC') return;
    const p = pos(r.lastKey);
    if (labelX - p.x > 30) svg += `<line x1="${p.x + 11}" y1="${p.y}" x2="${labelX - 8}" y2="${p.y}" class="leader"/>`;
    svg += `<text x="${labelX}" y="${p.y + 4}" class="dest-label">${esc(trimTo(r.target.org, 26))} <tspan class="muted-t">AS${r.target.asn} · ${r.target.share.toFixed(1)}%</tspan></text>`;
  });
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Route map">${svg}</svg>`;
}

function routeSummary(routes, own) {
  const rows = routes.slice().sort((a, b) => b.target.share - a.target.share).map(r => {
    const hops = r.path.hops;
    let exitHop = null, next = null;
    for (const h of hops) {
      if (!h.addr) continue;
      if (h.scope || own.has(h.asn)) { exitHop = h; continue; }
      next = h;
      break;
    }
    const ix = hops.some(h => hopKind(h, own) === 'ix');
    const last = hops[hops.length - 1];
    return `<tr><td class="trunc">${flag(r.target.cc)}<b>${esc(r.target.org)}</b> <span class="muted">AS${r.target.asn}</span></td><td class="mono-sm">${esc(r.target.ip)}</td>`
      + `<td class="trunc">${exitHop ? esc(shortHost(exitHop)) : '–'}</td><td class="trunc">${next ? esc(next.asn ? `AS${next.asn} ${next.asOrg}` : next.addr) : '<span class="muted">–</span>'}</td>`
      + `<td>${ix ? '<span class="pol open">via IX</span>' : '<span class="muted">no</span>'}</td><td class="num">${hops.length}</td>`
      + `<td class="num">${last && last.recv ? fmtMs(last.avg) + ' ms' : '–'}</td><td class="num">${r.path.reached ? '' : '<span class="q warn">not reached</span>'}</td></tr>`;
  }).join('');
  return `<table class="mini"><thead><tr><th>Network</th><th>Traced IP</th><th>Leaves your network at</th><th>Next network</th><th>Exchange</th><th class="num">Hops</th><th class="num">RTT</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderRoutes() {
  const own = new Set(((peerState.data && peerState.data.own.asns) || []));
  const done = routeState.routes.filter(Boolean);
  const body = $('#routeBody');
  if (!done.length) {
    body.innerHTML = `<div class="diag-empty">${routeState.running ? `Tracing ${routeState.targets.length} networks…` : 'Press <b>Map routes</b> to trace the path to the busiest IP of each of your top networks. Probes go only to those IPs.'}</div>`;
    return;
  }
  body.innerHTML = `<div class="route-legend"><span class="lg own"></span>Your network<span class="lg local"></span>LAN / carrier NAT<span class="lg ix"></span>Internet exchange<span class="lg net"></span>Other networks<span class="lg exitk"></span>Where each route leaves your network</div>`
    + `<div class="route-tree">${routeTreeSVG(done, own)}</div><div class="xtitle">Per destination</div>${routeSummary(done, own)}`;
}

function runRoutes() {
  const token = state.status && state.status.token;
  if (!token) return;
  if (routeState.es) routeState.es.close();
  routeState.targets = [];
  routeState.routes = [];
  routeState.running = true;
  $('#routeRun').textContent = 'Tracing…';
  $('#routeRun').disabled = true;
  $('#routeStatus').textContent = '';
  renderRoutes();
  const es = new EventSource(`/api/routes?n=8&period=${state.period}&token=${encodeURIComponent(token)}`);
  routeState.es = es;
  const finish = msg => {
    es.close();
    routeState.es = null;
    routeState.running = false;
    $('#routeRun').textContent = 'Map again';
    $('#routeRun').disabled = false;
    $('#routeStatus').textContent = msg || '';
    renderRoutes();
  };
  es.addEventListener('targets', e => { routeState.targets = JSON.parse(e.data) || []; renderRoutes(); $('#routeStatus').textContent = `0 of ${routeState.targets.length} traced`; });
  es.addEventListener('route', e => {
    const d = JSON.parse(e.data);
    routeState.routes[d.index] = { target: d.target, path: d.path };
    $('#routeStatus').textContent = `${routeState.routes.filter(Boolean).length} of ${routeState.targets.length} traced`;
    renderRoutes();
  });
  es.addEventListener('failure', e => finish(JSON.parse(e.data).error));
  es.addEventListener('done', () => finish(`Traced ${routeState.routes.filter(Boolean).length} networks · ${fmtTime(Math.floor(Date.now() / 1000))}`));
  es.onerror = () => { if (routeState.running) finish('Stopped'); };
}

function openRouteSheet() {
  if (inspector.owner) inspector.owner.collapse();
  const sheet = $('#routeSheet');
  sheet.classList.add('open');
  sheet.setAttribute('aria-hidden', 'false');
  renderRoutes();
  if (!routeState.routes.length && !routeState.running) runRoutes();
}
function closeRouteSheet() {
  const sheet = $('#routeSheet');
  sheet.classList.remove('open');
  sheet.setAttribute('aria-hidden', 'true');
}

// ---------------------------------------------------------------- diagnostics (MTR, traceroute, ping, TCP)

const TOOL_LABEL = { mtr: 'MTR', trace: 'Traceroute', ping: 'Ping', tcp: 'TCP ping' };
const fmtMs = v => (v === undefined || v === null || v < 0) ? '–' : v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.round(v).toString();

function selectionIn(el) {
  const s = window.getSelection();
  return !!(s && !s.isCollapsed && s.rangeCount && el.contains(s.getRangeAt(0).commonAncestorContainer));
}

class Diag {
  constructor(el, ip, port, options = {}) {
    this.fixedKind = options.kind;
    this.count = options.count;
    this.el = el;
    this.ip = ip;
    this.port = port || 443;
    this.kind = this.fixedKind || saved.get('diagKind', 'mtr');
    this.es = null;
    this.data = null;
    this.running = false;
    this.pending = false;
    el.innerHTML = `
      <div class="diag-head">
        <div class="diag-context"><span class="diag-title">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1.5 8h3l2-5 3 10 2-5h3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Diagnostics
        </span>
        </div>
        <div class="diag-controls">
        <div class="seg sm" role="radiogroup" aria-label="Diagnostic tool">
          <span class="seg-thumb" aria-hidden="true"></span>
          ${Object.entries(TOOL_LABEL).map(([k, l]) => `<button type="button" role="radio" data-value="${k}">${l}</button>`).join('')}
        </div>
        <label class="port-field"><span>Port</span><input type="number" min="1" max="65535" value="${this.port}" aria-label="TCP port"></label>
        <button type="button" class="btn primary sm diag-run">Start</button>
        <span class="diag-status"></span>
        </div>
        <div class="diag-actions">
        <button type="button" class="btn sm diag-pin" title="Keep pinging this IP in the background (Monitors tab)">
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M1.5 8h3l2-5 3 10 2-5h3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Monitor</span></button>
        <button type="button" class="btn sm diag-format" hidden></button>
        <button type="button" class="btn sm diag-copy" hidden>${ICON_COPY}<span>Copy results</span></button>
        </div>
      </div>
      <div class="diag-body"><div class="diag-empty"></div></div>`;
    this.seg = $('.seg', el);
    this.portField = $('.port-field', el);
    this.portInput = $('.port-field input', el);
    this.runBtn = $('.diag-run', el);
    this.statusEl = $('.diag-status', el);
    this.copyBtn = $('.diag-copy', el);
    this.formatBtn = $('.diag-format',el);
    // Side panels start with the table, the Tools tab with the terminal. Each
    // remembers its own choice; one made before they were separate still counts.
    this.viewKey = this.fixedKind ? 'diagTerminal.tools' : 'diagTerminal.panel';
    this.terminal = saved.get(this.viewKey,saved.get('diagTerminal',!!this.fixedKind));
    this.formatBtn.onclick = () => {
      this.terminal = !this.terminal;
      saved.set(this.viewKey,this.terminal);
      this.render(true);
    };
    this.body = $('.diag-body', el);
    if (this.fixedKind) {
      this.seg.hidden = true;
      $('.diag-title', el).lastChild.textContent = TOOL_LABEL[this.fixedKind];
    }
    initSeg(this.seg, k => this.setKind(k));
    this.runBtn.addEventListener('click', () => (this.running ? this.stop() : this.start()));
    this.copyBtn.addEventListener('click', async () => {
      if (await copyText(this.text())) { flashDone(this.copyBtn); toast('Copied results'); }
    });
    this.portInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); this.start(); } });
    $('.diag-pin', el).addEventListener('click', () => {
      const tcp = this.kind === 'tcp';
      addMonitor({ target: this.ip, name: this.ip, method: tcp ? 'tcp' : 'icmp', port: tcp ? parseInt(this.portInput.value, 10) || 0 : 0, interval: 2 });
    });
    this.setKind(this.kind);
  }
  setKind(k) {
    if (this.running) this.stop();
    this.kind = k;
    if (!this.fixedKind) saved.set('diagKind', k);
    setSeg(this.seg, k);
    this.portField.hidden = k !== 'tcp';
    this.routeView = 'path';
    this.routeMap = null;
    this.data = null;
    this.formatBtn.hidden = this.copyBtn.hidden = true;
    this.statusEl.textContent = '';
    const hint = {
      mtr: 'Continuous traceroute: probes every hop each second and builds loss and latency statistics per hop.',
      trace: 'Three probes per hop to map the path once.',
      ping: 'ICMP echo every second, with loss, latency and jitter.',
      tcp: 'Check whether the port accepts a connection, then time repeated TCP handshakes.',
    }[k];
    this.body.innerHTML = `<div class="diag-empty">${esc(this.count && k !== 'tcp' ? 'Runs '+this.count+' '+(k === 'mtr' ? 'rounds' : 'probes')+' from this PC.' : hint)} Results stay on this PC.</div>`;
  }
  start() {
    this.stop(true);
    const token = state.status && state.status.token;
    if (!token) { toast('Not ready yet, try again in a moment'); return; }
    let port = 0;
    if (this.kind === 'tcp') {
      port = parseInt(this.portInput.value, 10);
      if (!(port >= 1 && port <= 65535)) { toast('Enter a port between 1 and 65535'); return; }
    }
    this.data = null;
    this.running = true;
    this.started = Date.now();
    this.runBtn.textContent = 'Stop';
    this.runBtn.classList.remove('primary');
    this.formatBtn.hidden = this.copyBtn.hidden = true;
    this.status(this.kind === 'tcp' ? 'Checking port '+port+'…' : 'Starting…', 'live');
    this.body.textContent = this.kind === 'tcp' ? 'Trying to connect to the destination before measuring latency.' : 'Waiting for the first results…';
    const url = `/api/tool?kind=${this.kind}&ip=${encodeURIComponent(this.ip)}&port=${port}&token=${encodeURIComponent(token)}` + (this.count ? '&count='+this.count : '');
    const es = new EventSource(url);
    this.es = es;
    es.onmessage = e => {
      this.data = JSON.parse(e.data);
      this.render();
    };
    es.addEventListener('port-open', () => {
      this.status('Port '+port+' open', 'live');
      this.body.textContent = 'Measuring TCP handshake latency…';
    });
    es.addEventListener('done', e => {
      const d = JSON.parse(e.data || '{}');
      this.finish(d.reason || (this.kind === 'trace' || this.count ? 'Completed' : 'Stopped'));
    });
    es.addEventListener('failure', e => this.finish(JSON.parse(e.data || '{}').error || 'Failed', true));
    es.onerror = () => {
      if (!this.running) return;
      this.finish(this.data ? 'Connection closed' : 'Could not start. Too many diagnostics may be running.', !this.data);
    };
  }
  stop(silent) {
    if (this.es) { this.es.close(); this.es = null; }
    if (this.running) this.finish(silent ? '' : 'Stopped');
  }
  finish(msg, isErr) {
    if (this.es) { this.es.close(); this.es = null; }
    this.running = false;
    this.runBtn.textContent = this.data ? 'Run again' : 'Start';
    this.runBtn.classList.add('primary');
    if (this.data) { this.data.running = false; this.render(true); }
    else this.body.textContent = isErr ? msg : '';
    this.copyBtn.hidden = !this.data;
    this.status(msg, isErr ? 'bad' : '');
  }
  status(text, cls) {
    this.statusEl.className = 'diag-status' + (cls ? ' ' + cls : '');
    this.statusEl.textContent = text;
  }
  render(force) {
    const d = this.data;
    if (!d) return;
    updateToolReading(this);
    if (!force && selectionIn(this.body)) { this.pending = true; return; } // don't wipe a selection
    this.pending = false;
    const route = d.kind === 'mtr' || d.kind === 'trace';
    this.formatBtn.hidden = false;
    this.formatBtn.textContent = this.terminal ? (route ? 'Show table' : 'Show chart') : 'Show terminal';
    if (route) this.renderPath(d);
    else if (this.terminal) this.renderTerminal(d,this.body);
    else this.renderSeries(d);
    this.copyBtn.hidden = false;
    if (this.running) {
      const what = d.kind === 'mtr' || d.kind === 'trace' ? `round ${d.rounds}` : `${d.sent} sent`;
      this.status(d.kind === 'tcp' ? `TCP latency · ${what}` : `Running · ${what}`, 'live');
    }
  }
  renderPath(d) {
    const max = Math.max(1, ...d.hops.map(h => h.worst || 0));
    const locations = routeLocations(d.hops);
    const rows = this.terminal ? null : d.hops.map((h, index) => {
      const lossCls = h.sent === 0 ? '' : h.loss >= 100 ? 'bad' : h.loss > 0 ? 'warn' : 'ok';
      const location = locations[index];
      const where = `<span title="${esc(location.reason)}">${location.status==='database' && h.cc ? flag(h.cc) : ''}${esc(location.label)}</span>`;
      const host = h.addr
        ? `<span class="hop-host">${esc(h.host || h.addr)}</span>${h.host ? `<span class="hop-ip">${esc(h.addr)}</span>` : ''}${(h.others || []).length ? `<span class="hop-ip" title="Other addresses seen at this hop (ECMP): ${esc(h.others.join(', '))}">+${h.others.length}</span>` : ''}`
        : '<span class="muted">No reply</span>';
      const range = h.recv ? rangeBar(h.best, h.avg, h.worst, max) : '';
      return `<tr><td class="num dim">${h.ttl}</td><td class="hop">${host}</td><td class="trunc">${h.asn ? `<span class="mono-sm">AS${h.asn}</span> <span class="muted">${esc(h.asOrg)}</span>` : ''}</td>`
        + `<td class="trunc">${where}</td><td class="num loss ${lossCls}"><span>${h.sent ? h.loss.toFixed(1) + '%' : '–'}</span></td><td class="num dim">${h.sent}</td>`
        + `<td class="num">${fmtMs(h.recv ? h.last : -1)}</td><td class="num strong">${fmtMs(h.recv ? h.avg : -1)}</td><td class="num">${fmtMs(h.recv ? h.best : -1)}</td><td class="num">${fmtMs(h.recv ? h.worst : -1)}</td><td class="num dim">${fmtMs(h.recv ? h.stdev : -1)}</td><td class="rangecell">${range}</td></tr>`;
    }).join('');
    // Keep scroll owners alive across updates, including trackpad momentum.
    if (!this.body.querySelector('.diag-scroll')) {
      this.body.innerHTML = '<div class="diag-note" hidden></div><div class="route-views" role="group" aria-label="Route view"><button class="btn sm" data-route-view="path" aria-pressed="true">Path</button><button class="btn sm" data-route-view="map" aria-pressed="false">Map</button></div><div class="path-strip"></div><div class="route-map" hidden></div><div class="diag-scroll"></div>';
      this.routeMap = null;
      this.body.querySelectorAll('[data-route-view]').forEach(button => button.addEventListener('click', () => {
        this.routeView = button.dataset.routeView;
        this.updateRouteView(d);
      }));
    }
    const noteEl = this.body.querySelector('.diag-note');
    noteEl.hidden = !d.note;
    noteEl.textContent = d.note || '';
    const path = this.body.querySelector('.path-strip');
    const nextPath = document.createElement('template');
    nextPath.innerHTML = pathStrip(d);
    patchChildren(path, nextPath.content.firstElementChild || nextPath.content);
    const scroll = $('.diag-scroll',this.body);
    if (this.terminal) this.renderTerminal(d,scroll);
    else patchHtml(scroll, `<table class="mini hops"><thead><tr><th class="num">#</th><th>Host</th><th>Network</th><th>Location</th><th class="num">Loss</th><th class="num">Sent</th><th class="num">Last</th><th class="num">Avg</th><th class="num">Best</th><th class="num">Worst</th><th class="num">StDev</th><th>Latency (ms)</th></tr></thead><tbody>${rows}</tbody></table>`);
    this.updateRouteView(d);
  }
  updateRouteView(fallback) {
    const d = this.data || fallback;
    const map = this.body.querySelector('.route-map');
    const active = this.routeView === 'map';
    map.hidden = !active;
    this.body.querySelector('.path-strip').hidden = active;
    this.body.querySelectorAll('[data-route-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.routeView === (active ? 'map' : 'path'))));
    if (active) {
      if (!this.routeMap) this.routeMap = new RouteMap(map);
      this.routeMap.update(d);
    }
  }
  renderSeries(d) {
    const tiles = [
      ['Sent', d.sent], ['Received', d.recv], ['Loss', d.sent ? d.loss.toFixed(1) + '%' : '–'],
      ['Min', fmtMs(d.recv ? d.min : -1) + ' ms'], ['Avg', fmtMs(d.recv ? d.avg : -1) + ' ms'], ['Max', fmtMs(d.recv ? d.max : -1) + ' ms'], ['Jitter', fmtMs(d.recv > 1 ? d.jitter : -1) + ' ms'],
    ].map(([k, v]) => `<div class="kpi"><span class="lbl">${k}</span><span class="val">${v}</span></div>`).join('');
    const last = d.samples[d.samples.length - 1];
    let lastLine = '';
    if (last) {
      lastLine = last.rtt >= 0
        ? (d.kind === 'tcp' ? `Port ${d.port} open · handshake ${fmtMs(last.rtt)} ms` : `Reply from ${esc(last.from || d.target)} · ${fmtMs(last.rtt)} ms${last.ttl ? ` · TTL ${last.ttl}` : ''}`)
        : (d.kind === 'tcp' ? `Port ${d.port}: ${esc(last.status)}` : `No reply (${esc(last.status)})`);
    }
    patchHtml(this.body, `<div class="xkpis">${tiles}</div>${seriesBars(d.samples)}<div class="diag-last">${lastLine}</div>`);
  }
  renderTerminal(d, container) {
    let terminal = $('.diag-terminal',container);
    if (!terminal) {
      terminal = document.createElement('div');
      terminal.className = 'probe-result diag-terminal';
      terminal.innerHTML = '<div class="probe-prompt"><span></span></div><pre></pre>';
      container.replaceChildren(terminal);
    }
    const name = {trace:'traceroute',tcp:'tcping'}[d.kind] || d.kind;
    $('.probe-prompt span',terminal).textContent = '$ ' + name + ' ' + d.target + (d.port ? ' ' + d.port : '') + (d.hops ? '  ·  RTT in ms' : '');
    const output = $('pre',terminal);
    const lines = this.reportLines(d);
    const fragment = document.createDocumentFragment();
    for (const [i,[text,style]] of lines.entries()) {
      const row = document.createElement('span');
      row.className = style;
      row.textContent = (i ? '\n' : '') + text;
      fragment.append(row);
    }
    output.replaceChildren(fragment);
  }
  reportLines(d) {
    if (d.kind === 'mtr' || d.kind === 'trace') {
      const width = Math.max(15,...d.hops.map(h => h.addr?.length || 0));
      const sentWidth = Math.max(5,...d.hops.map(h => String(h.sent).length));
      const format = (hop, host, loss, sent, times, network) => [
        hop.padStart(3), host.padEnd(width), loss.padStart(6), String(sent).padStart(sentWidth),
        ...times.map(value => value.padStart(7)), ' ' + network
      ].join(' ').trimEnd();
      const header = format('# ', 'Host', 'Loss%', 'Snt', ['Last','Avg','Best','Worst','StDev'], 'Hostname / Network');
      const lines = [[header, 'term-info']];
      for (const h of d.hops) {
        const times = [h.last,h.avg,h.best,h.worst,h.stdev].map(v => h.recv ? fmtMs(v) : '–');
        const loss = h.sent ? h.loss.toFixed(1)+'%' : '–';
        const network = [h.host !== h.addr && h.host, h.asn && 'AS'+h.asn, h.asOrg || h.scope].filter(Boolean).join(' ');
        const line = format(h.ttl+'.', h.addr || '???', loss, h.sent, times, network);
        lines.push([line, !h.sent ? 'term-info' : h.loss >= 100 ? 'term-error' : h.loss > 0 ? 'term-warn' : 'term-reply']);
      }
      return lines;
    }
    const lines = d.samples.map(s => {
      const seq = 'seq='+s.seq;
      if (s.rtt < 0) return [seq+'  '+(s.status || 'No reply'),'term-error'];
      const reply = d.kind === 'tcp' ? 'Port '+d.port+' open · handshake' : 'Reply from '+(s.from || d.target);
      return [reply+'  '+seq+(s.ttl ? '  ttl='+s.ttl : '')+'  time='+fmtMs(s.rtt)+' ms','term-reply'];
    });
    lines.push(['', ''],[d.sent+' sent, '+d.recv+' received, '+d.loss.toFixed(1)+'% loss',d.loss ? 'term-error' : 'term-info']);
    if (d.recv) lines.push(['rtt min/avg/max/stdev = '+[d.min,d.avg,d.max,d.stdev].map(fmtMs).join('/')+' ms'+(d.recv>1 ? ', jitter '+fmtMs(d.jitter)+' ms' : ''),'term-info']);
    return lines;
  }
  text() {
    const d = this.data;
    if (!d) return '';
    const head = `${TOOL_LABEL[d.kind]} to ${d.target}${d.port ? ':' + d.port : ''} · ${isoTime(Math.floor(Date.now() / 1000))}`;
    return [head + (d.rounds ? ' · '+d.rounds+' rounds' : ''), ...this.reportLines(d).map(([text]) => text)].join('\r\n');
  }
}

// A best–worst range with the average marked, scaled to the slowest hop.
function rangeBar(best, avg, worst, max) {
  const W = 120, x = v => 2 + (Math.min(v, max) / max) * (W - 4);
  return `<svg class="range" width="${W}" height="12" viewBox="0 0 ${W} 12" aria-hidden="true"><rect x="2" y="5" width="${W - 4}" height="2" rx="1" class="track"/><rect x="${x(best).toFixed(1)}" y="3.5" width="${Math.max(2, x(worst) - x(best)).toFixed(1)}" height="5" rx="2.5" class="span"/><circle cx="${x(avg).toFixed(1)}" cy="6" r="3" class="avg"/></svg>`;
}

// Bars for the last 60 samples; lost probes show as short red ticks.
// Update results in place. Replacing the whole block on every reply makes WebKit
// scroll the panel up when the block is in view.
function patchHtml(el, html) {
  const next = document.createElement('template');
  next.innerHTML = html;
  patchChildren(el, next.content);
}
function patchChildren(from, to) {
  const old = [...from.childNodes], fresh = [...to.childNodes];
  fresh.forEach((n, i) => {
    const o = old[i];
    if (!o) from.append(n);
    else if (o.nodeName !== n.nodeName) o.replaceWith(n);
    else if (n.nodeType !== 1) { if (o.data !== n.data) o.data = n.data; }
    else {
      for (const a of [...o.attributes]) if (!n.hasAttribute(a.name)) o.removeAttribute(a.name);
      for (const a of n.attributes) if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
      patchChildren(o, n);
    }
  });
  old.slice(fresh.length).forEach(o => o.remove());
}

function seriesBars(samples) {
  const s = samples.slice(-60);
  if (!s.length) return '';
  const max = Math.max(1, ...s.map(x => x.rtt));
  const W = 600, H = 56, bw = W / 60;
  const bars = s.map((x, i) => {
    const xpos = (i + 60 - s.length) * bw + 1;
    if (x.rtt < 0) return `<rect x="${xpos.toFixed(1)}" y="${H - 6}" width="${(bw - 2).toFixed(1)}" height="6" rx="1.5" class="lost"><title>seq ${x.seq}: ${esc(x.status)}</title></rect>`;
    const h = Math.max(2, (x.rtt / max) * (H - 4));
    return `<rect x="${xpos.toFixed(1)}" y="${(H - h).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" class="ok"><title>seq ${x.seq}: ${fmtMs(x.rtt)} ms</title></rect>`;
  }).join('');
  return `<svg class="bars" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Round-trip times">${bars}</svg>`;
}

document.addEventListener('selectionchange', () => {
  for (const p of $$('.xpanel')) if (p._diag && p._diag.pending && !selectionIn(p._diag.body)) p._diag.render();
});

function stopDiag(xr) {
  const p = xr.querySelector('.xpanel');
  if (p && p._diag) p._diag.stop(true);
}

const ipExpand = {
  url: r => `/api/ip?period=${state.period}&ip=${encodeURIComponent(r.ip)}`,
  skeleton: IP_SKELETON,
  render: renderIP,
  init(panel, d, row) {
    const out = (d.apps || []).find(a => a.dir === 'out');
    const port = row && row.dir === 'out' && row.port ? row.port : out ? out.port : 443;
    panel._diag = new Diag(panel.querySelector('.xdiag'), d.ip, port);
    panel.querySelector('.diag-title').insertAdjacentHTML('afterend',
      `<span class="diag-target mono">${esc(d.ip)}${copyBtn(d.ip, 'Copy diagnostic IP address')}</span>`);
  },
};
const asnExpand = {
  url: r => `/api/asn?period=${state.period}&key=${encodeURIComponent(r.key)}`,
  skeleton: ASN_SKELETON,
  init: networkInspector,
  update: (panel,d)=>panel.updateIPs(d.ips),
  render: renderASN,
};

// ---------------------------------------------------------------- tables

const tables = {};
const uploadLimits = new Map();
const limitPathKey = path => (path || '').replaceAll('\\', '/').toLowerCase();
const limitKey = app => state.status?.appLimits ? 'app:' + app?.key : limitPathKey(app?.path);
const uploadLimitRate = kbps => (kbps / 1000).toLocaleString(undefined, {maximumFractionDigits:3}) + ' Mbps';
// A Mac app with helper processes opens to show the traffic of each.
const openAppRows = new Set();
function appNameCell(r) {
  if (r.part) return `<span class="proc-child"><span class="nm">${esc(r.name)}</span></span>`;
  const cell = appCell(r.key, r.name);
  if (!r.parts) return cell;
  const open = openAppRows.has(r.key);
  return `<button type="button" class="proc-toggle" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} the processes of ${esc(r.name)}" title="${open ? 'Hide' : 'Show'} processes"></button>${cell}`;
}
function appDisplayRows(apps) {
  return apps.flatMap(r => !r.parts || !openAppRows.has(r.key) ? [r] : [r, ...tables.apps.sorted(r.parts.map(p =>
    ({...p, key: r.key + '\n' + p.name, part: r, rtt: -1, lossInPct: -1})))]);
}
tables.apps = new Table('apps', [
  { key: 'spark', label: 'Last 60 s', csv: false, html: r => spark(r.spark), sortVal: r => r.rateIn + r.rateOut, num: true, title: 'Traffic over the last 60 seconds (sort = current rate)' },
  { key: 'name', label: 'Application', cls: 'trunc strong', html: appNameCell, tip: r => r.path || r.name, text: r => [r.name, r.path, ...(r.parts || []).map(p => p.name)].join(' ') },
  { key: 'pids', label: 'PID', cls: 'dim mono-sm', title: 'Process IDs seen in the last 10 minutes' },
  ...rateCols(),
  { key: 'uploadRule', label: 'Upload limit', nosort: true, csv: false, html: r => {
    if (r.part) return '';
    if (appLimits()) {
      const limit = uploadLimits.get(limitKey(r));
      const text = limit ? limitText(limit) : '';
      return '<button type="button" class="btn upload-rule" data-upload-rule'+(limit ? ' data-active' : '')+' title="'+esc(text || 'No limits')+
        '" aria-label="'+esc(limit ? 'Edit limits for '+r.name+' · '+text : 'Set bandwidth limits for '+r.name)+'">'+(limit ? '<span class="upload-rule-status">Active</span>Edit' : 'Set limit')+'</button>';
    }
    if (!r.path || !/\.exe$/i.test(r.path)) return '';
    const kbps = uploadLimits.get(limitKey(r));
    const label = kbps ? uploadLimitRate(kbps) : 'Set limit';
    const status = kbps ? '<span class="upload-rule-status">Active</span>' : '';
    return '<button type="button" class="btn upload-rule" data-upload-rule'+(kbps ? ' data-active' : '')+
      ' aria-label="'+esc(kbps ? 'Edit active upload limit for '+r.name+' · '+label : 'Set upload limit for '+r.name)+
      '">'+status+esc(label)+'</button>';
  } },
  ...byteCols(), ...qualityCols(),
  { key: 'ips', label: 'Remote IPs', num: true },
  { key: 'flows', label: 'Endpoints', num: true, title: 'Distinct protocol / IP / port combinations' },
  ...timeCols(),
  { key: 'path', label: 'Path', hidden: true },
], {
  sort: { key: 'rateSum', dir: -1 },
  rowKey: r => r.key,
  displayRows: appDisplayRows,
  onSelect: r => selectApp(r.part || r),
  selected: r => r.key === state.app,
});

tables.apps.el.addEventListener('click', e => {
  const key = e.target.closest('.proc-toggle')?.closest('tr').dataset.key;
  if (!key) return;
  if (!openAppRows.delete(key)) openAppRows.add(key);
  tables.apps.render(true);
});

let rateScale = 0, scaleUntil = 0;
function updateRateScale(rows) {
  const peak = rows.reduce((v,r) => Math.max(v, r.rateIn + r.rateOut), 0);
  if (peak > rateScale || performance.now() >= scaleUntil) {
    rateScale = peak;
    scaleUntil = performance.now() + 3000;
  }
}
tables.apps.cols.find(c => c.key === 'rateSum').html = r => {
  const rate = r.rateIn + r.rateOut;
  const width = rateScale ? 100 * rate / rateScale : 0;
  return '<span class="rate-bar" style="--share:' + width + '%">' + fmtRate(rate) + '</span>';
};
$('#activeApps').onclick = e => {
  const active = e.currentTarget.getAttribute('aria-pressed') !== 'true';
  e.currentTarget.setAttribute('aria-pressed', active);
  tables.apps.opts.prefilter = active ? r => r.rateIn + r.rateOut > 0 : null;
  tables.apps.render(true);
};
tables.apps.cols.find(col => col.key === 'uploadRule').hidden = true;
{
  // The limit stays in view beside the name when its own column does not.
  const col = tables.apps.cols.find(c => c.key === 'name');
  const nameHtml = col.html;
  col.html = r => {
    const limit = uploadLimits.get(limitKey(r));
    if (!limit) return nameHtml(r);
    const text = appLimits() ? limitText(limit) : '↑ ' + uploadLimitRate(limit);
    return `<span class="limited-app">${nameHtml(r)}<span class="limit-badge" title="Limited to ${esc(text)}">${esc(text)}</span></span>`;
  };
}

function columnPreference(table, col) {
  if (table.id==='asns') return 'omit.asns.'+networkView+'.'+col.key;
  return (table.id === 'apps' ? 'omit.' : 'omit.' + table.id + '.') + col.key;
}
function optionalColumns(table) {
  const visible = table.cols.filter(col => !col.hidden && col.label);
  const identity = visible.find(col => ['name','ip','asn','mount','drive'].includes(col.key)) || visible[0];
  return visible.filter(col => col !== identity);
}
function setColumnVisibility(table, col, visible) {
  col.omitted = !visible;
  saved.set(columnPreference(table,col), col.omitted);
}
function refreshColumns(table) {
  if (!table.visible().some(col => col.key === table.sort.key)) {
    const fallback = table.visible().find(col => !col.nosort && col.label);
    if (fallback) table.sort = {key:fallback.key,dir:1};
  }
  table.headSig = "";
  table.render(true);
}
function openColumns(table, title) {

  $('#columnsTitle').textContent = title+' columns';
  const choices = $('#columnChoices');
  choices.replaceChildren();
  let fit = table.fit;
  const auto = fitOrder[table.id] ? table.visible(true) : [];
  for (const col of optionalColumns(table)) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = fit ? auto.includes(col) : !col.omitted;
    const mark = document.createElement('span');
    mark.className = 'column-check';
    mark.setAttribute('aria-hidden','true');
    label.append(box,mark,col.label);
    choices.append(label);
    box.onchange = () => { fit = false; updateCount(); };
  }
  const fields = optionalColumns(table);
  const boxes = $$('input',choices);
  function updateCount() {
    presets.querySelector('[data-fit]')?.setAttribute('aria-pressed',String(fit));
    $('#columnCount').textContent = boxes.filter(b=>b.checked).length+' of '+fields.length+' optional';
  }
  const presets = $('#columnPresets');
  presets.replaceChildren();
  if (auto.length) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn sm';
    b.dataset.fit = '';
    b.textContent = 'Fit to width';
    b.onclick = () => {
      fit = true;
      boxes.forEach((box,i) => box.checked = auto.includes(fields[i]));
      updateCount();
    };
    presets.append(b);
  }
  for (const [name,keys] of Object.entries({All:null,Traffic:['spark','rateSum','rateIn','rateOut','in','out','total','uploadRule'],Latency:['host','rtt','lossInPct','retransPct']})) {
    if (keys && !fields.some(col=>keys.includes(col.key) && col.key!=='host' && col.key!=='total')) continue;
    const b=document.createElement('button');
    b.type='button'; b.className='btn sm'; b.textContent=name;
    b.onclick=()=>{ fit=false; boxes.forEach((box,i)=>box.checked=!keys || keys.includes(fields[i].key)); updateCount(); };
    presets.append(b);
  }
  updateCount();
  const reset = $('#resetColumns');
  let resetWidths = false;
  reset.disabled = !Object.keys(table.weights).length && !Object.keys(table.manualWidths).length;
  reset.onclick = () => {
    resetWidths = true;
    reset.disabled = true;
  };
  $('#cancelColumns').onclick=()=>$('#columnsDialog').close();
  $('#columnsDialog form').onsubmit=e=>{
    e.preventDefault();
    if (resetWidths) {
      table.weights = {};
      table.manualWidths = {};
      saved.set('pixels.'+table.id,{});
      saved.set('widths.'+table.id,{});
    }
    table.fit = fit;
    if (auto.length) saved.set('fit.'+table.id+(table.id==='asns'?'.'+networkView:''),fit);
    if (!fit) boxes.forEach((box,i)=>setColumnVisibility(table,fields[i],box.checked));
    refreshColumns(table);
    $('#columnsDialog').close();
  };
  if (!$('#columnsDialog').open) $('#columnsDialog').showModal();
}


tables.flows = new Table('flows', [
  chevCol(),
  { key: 'proto', label: 'Proto', cls: 'dim' },
  { key: 'ip', label: 'Remote IP', cls: 'ipcell', html: ipCell, sortVal: r => ipKey(r.ip) },
  { key: 'port', label: 'Port', num: true, fmt: (v, r) => (r.dir === 'in' ? '← ' : '→ ') + v, title: '→ remote port (we connected out)   ← local port (they connected in)' },
  { key: 'dir', label: 'Direction', hidden: true },
  { key: 'host', label: 'Hostname (DNS)', cls: 'trunc', tip: r => r.host, title: 'The name the app looked up that resolved to this IP' },
  ...rateCols(), ...byteCols(), ...qualityCols(), ...geoCols(),
  { key: 'ptr', label: 'Reverse DNS', cls: 'trunc dim', tip: r => r.ptr },
  ...timeCols(),
], { sort: { key: 'total', dir: -1 }, rowKey: r => `${r.proto}|${r.ip}|${r.port}|${r.dir}`, expand: ipExpand });

tables.ips = new Table('ips', [
  chevCol(),
  { key: 'ip', label: 'Remote IP', cls: 'ipcell', html: pinnableIPCell, sortVal: r => ipKey(r.ip) },
  { key: 'host', label: 'Hostname (DNS)', cls: 'trunc', tip: r => r.host },
  ...rateCols(), ...byteCols(), ...qualityCols(), ...geoCols(),
  { key: 'apps', label: 'Applications', cls: 'trunc', tip: r => r.apps },
  { key: 'ports', label: 'Ports', cls: 'trunc dim', tip: r => r.ports },
  { key: 'ptr', label: 'Reverse DNS', cls: 'trunc dim', tip: r => r.ptr },
  ...timeCols(),
], { sort: { key: 'total', dir: -1 }, rowKey: r => r.ip, expand: { ...ipExpand, sheet: true }, prefilter: r => !(state.hidePrivate && r.scope) });

const networkViews = {
  overview: '_x org asn total share ips rtt lossInPct shared',
  performance: '_x org asn rateIn rateOut rtt lossInPct retransPct ips total',
  peering: '_x org asn share type policy ixCount common ips total',
};
let networkView = state.tab === 'peering' ? 'peering' : saved.get('networkView','overview');
if (!Object.hasOwn(networkViews,networkView)) networkView = 'overview';
let networkSection = 'overview', networkReturn = null;
const networkSamples = new Map();

function setNetworkView(view) {
  const t = tables.asns;
  networkView = view;
  saved.set('networkView',view);
  setSeg($('#networkViews'),view);
  fitOrder.asns = networkViews[view];
  t.fit = saved.get('fit.asns.'+view,true);
  for (const col of optionalColumns(t)) col.omitted = saved.get(columnPreference(t,col),false);
  if (!fitOrder.asns.split(' ').includes(t.sort.key)) t.sort = {key:'total',dir:-1};
  refreshColumns(t);
  if (peerState.data) renderPeerEmpty(peerState.data);
}

function exchangeMap() {
  const map = $('#exchangeMap');
  if (map.hidden) return;
  const links = new Map();
  for (const r of tables.asns.filtered()) for (const x of r.common) {
    if (!links.has(x.id)) links.set(x.id,{name:x.name,networks:[]});
    links.get(x.id).networks.push(r);
  }
  patchHtml(map,'<div class="muted">Shared exchange presence · Use Route map to trace actual paths</div>'+
    ([...links.values()].map(x=>`<div class="exchange-line"><strong>${esc(x.name)}</strong>→ ${x.networks.map(r=>`<button class="btn sm" data-exchange-asn="${r.asn}">${esc(r.org)} · AS${r.asn}</button>`).join('')}</div>`).join('') || '<p>No shared exchanges for these networks.</p>'));
}

function networkChart(row) {
  const samples = networkSamples.get(row.key) || [];
  if (state.period !== 'session' || samples.length < 2) return '';
  const max = Math.max(1,...samples.flatMap(p=>[p.rateIn,p.rateOut]));
  const line = (key,color) => `<polyline fill="none" stroke="var(--${color})" stroke-width="1.6" vector-effect="non-scaling-stroke" points="${samples.map((p,i)=>[600*i/(samples.length-1),90-85*p[key]/max].join(',')).join(' ')}"/>`;
  return `<div class="xtitle">Recent traffic · peak ${fmtRateAlways(max)}</div><svg viewBox="0 0 600 94" width="100%" height="94" preserveAspectRatio="none" role="img" aria-label="Download and upload rates">${line('rateIn','rx')}${line('rateOut','tx')}</svg>`;
}

function networkInspector(panel,d,row) {
  const buttons = [...panel.querySelectorAll('[data-network-section]')];
  const search = $('#networkIPSearch',panel);
  function select(section) {
    networkSection = section;
    buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.networkSection===section)));
    for (const pane of panel.querySelectorAll('[data-pane]')) pane.hidden = pane.dataset.pane !== section;
  }
  buttons.forEach(b=>b.onclick=()=>select(b.dataset.networkSection));
  select(networkSection);
  let addresses=[];
  panel.updateIPs=items=>{ addresses=items; search.oninput(); };
  search.oninput=()=>{
    const query=search.value.trim().toLowerCase();
    const items=addresses.filter(i=>[i.ip,i.host,i.ptr,i.apps,i.city,i.country].join(' ').toLowerCase().includes(query));
    const body=$('[data-sec="ips"]',panel);
    body.innerHTML=items.length ? `<table class="mini"><thead><tr><th>Remote IP</th><th>Hostname</th><th>Applications</th><th>Location</th><th class="num">Traffic</th></tr></thead><tbody>${items.map(i=>`<tr><td><button class="btn sm mono" data-goto-ip="${esc(i.ip)}">${esc(i.ip)}</button>${copyBtn(i.ip)}</td><td>${esc(i.host||i.ptr||'–')}</td><td>${esc(i.apps)}</td><td>${flag(i.cc)}${esc(i.city||i.country||i.scope||'–')}</td><td class="num">${fmtBytesCell(i.total)}</td></tr>`).join('')}</tbody></table>` : 'No matching IPs';
  };
  const keys=$$('tr[data-key]',tables.asns.tbody).map(tr=>tr.dataset.key);
  const i=keys.indexOf(row.key);
  for(const b of panel.querySelectorAll('[data-step]')){
    const next=keys[i+Number(b.dataset.step)];
    b.disabled=!next;
    b.onclick=()=>tables.asns.toggle(next);
  }
}

function networkShortcut(row, section, value) {
  return `<button class="btn sm" data-network-open="${section}" aria-label="Open ${section==='ips'?'remote IPs':'peering'} for ${esc(row.org)}">${value}</button>`;
}

tables.asns = new Table('asns', [
  chevCol(),
  { key: 'asn', label: 'ASN', cls: 'mono-sm', fmt: (v, r) => asnText(r), text: asnText, sortVal: r => r.asn || '', csv: r => r.asn || '' },
  { key: 'org', label: 'Network', cls: 'trunc strong', tip: r => r.org },
  { key: 'share', label: 'Share', num: true, html: shareHtml, title: "This network's part of all the traffic this PC exchanged with networks outside your own (off-net) in the selected period. Traffic to your own network (on-net) and LAN addresses isn't counted.", csvLabel: 'Share of off-net (%)' },
  { key:'shared',label:'Shared IXs',num:true,html:r=>r.shared==null?'–':networkShortcut(r,'peering',r.shared) },
  { key:'rank',label:'Rank',num:true },
  { key: 'type', label: 'Type', cls: 'dim', fmt: (v, r) => (r.pdb && r.pdb.found ? r.pdb.type : ''), sortVal: r => (r.pdb && r.pdb.type) || '', csv: r => (r.pdb && r.pdb.type) || '' },
  { key: 'policy', label: 'Policy', html: policyHtml, sortVal: r => (r.pdb && r.pdb.policy) || '', text: r => (r.pdb && r.pdb.policy) || '', csv: r => (r.pdb && r.pdb.policy) || '' },
  { key: 'ixCount', label: 'IXes', num: true, fmt: (v, r) => (r.pdb && r.pdb.found ? r.pdb.ixes.length : ''), sortVal: r => (r.pdb && r.pdb.found ? r.pdb.ixes.length : ''), title: 'Internet exchanges where this network peers (PeeringDB)', csv: r => (r.pdb && r.pdb.found ? r.pdb.ixes.length : '') },
  { key: 'common', label: 'Shared IXes', cls: 'trunc', html: commonHtml, sortVal: r => r.common.length, text: r => r.common.map(x => x.name).join(' '), csv: r => r.common.map(x => x.name).join('; '), title: 'Exchanges where both you and this network are present' },
  { key: 'candidate', label: 'Peering hint', html: candidateHtml, text: r => r.candidate },
  ...rateCols(), ...byteCols(), ...qualityCols(),
  { key: 'ips', label: 'IPs', num: true, html:r=>networkShortcut(r,'ips',r.ips) },
  { key: 'countries', label: 'Countries', cls: 'trunc dim', html: r => r.countries ? r.countries.split(', ').map(c => /^[A-Z]{2}$/.test(c) ? `${flag(c)}${c}` : esc(c)).join('<span class="sep"></span>') : '', text: r => r.countries },
  { key: 'apps', label: 'Applications', cls: 'trunc', tip: r => r.apps },
  ...timeCols(),
], { sort: { key: 'total', dir: -1 }, rowKey: r => r.key, prefilter:r=>networkView!=='peering'||r.share!=null, expand: { ...asnExpand, sheet: true } });

// ---------------------------------------------------------------- peering view

const peerState = { data: null, editing: false };

function policyHtml(r) {
  const p = r.pdb && r.pdb.found ? r.pdb.policy : '';
  if (!p) return r.pending ? '<span class="dim">…</span>' : '';
  const cls = /open/i.test(p) ? 'open' : /restrict|no/i.test(p) ? 'closed' : 'sel';
  return `<span class="pol ${cls}">${esc(p)}</span>`;
}
// What to say while a PeeringDB record is still missing: the actual problem
// when the lookups are failing, not an endless "Looking up".
function pdbWaiting() {
  const e = peerState.data && peerState.data.pdbError;
  return e ? esc(e) : 'Looking up PeeringDB…';
}
function commonHtml(r) {
  if (!r.pdb) {
    if (!r.pending) return '';
    const e = peerState.data && peerState.data.pdbError;
    return e ? `<span class="dim" title="${esc(e)}">Unavailable</span>` : '<span class="dim">Looking up…</span>';
  }
  if (!r.common.length) return '<span class="dim">–</span>';
  return r.common.map(x => `<span class="ixchip">${esc(x.name.split(':')[0])}</span>`).join('');
}
function candidateHtml(r) {
  if (!r.candidate) return '';
  const good = /common IX/.test(r.candidate);
  return `<span class="cand ${good ? 'good' : ''}">${esc(r.candidate)}</span>`;
}
function shareHtml(r) {
  if (r.share == null) return '–';
  return `<span class="sharecell"><span class="sharebar"><i style="width:${Math.min(100, r.share).toFixed(1)}%"></i></span>${r.share.toFixed(1)}%</span>`;
}

function renderPeer(r) {
  const p = r.pdb;
  const none = t => `<span class="muted">${t}</span>`;
  const facts = !p ? none(r.pending ? pdbWaiting() : 'Not looked up (only the top 25 networks are)')
    : !p.found ? none('This network has no PeeringDB record.')
      : '<dl class="xfacts">' + [
        ['Name', esc(p.name)], ['Type', esc(p.type || '–')], ['Peering policy', policyHtml(r) || '–'],
        ['Traffic ratio', esc(p.ratio || '–')], ['Scope', esc(p.scope || '–')], ['Traffic level', esc(p.traffic || '–')],
        ['Exchanges', `${p.ixes.length} (${r.common.length} shared with you)`],
        ['Path quality', `RTT ${fmtRTT(r.rtt)} · retransmitted ${r.retrans ? r.retransPct.toFixed(2) + '%' : 'none'}`],
      ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('') + '</dl>';
  let ixes = none('–');
  if (p && p.found && p.ixes.length) {
    const common = new Set(r.common.map(x => x.id));
    const list = p.ixes.slice().sort((a, b) => (common.has(b.id) - common.has(a.id)) || a.name.localeCompare(b.name));
    ixes = `<table class="mini"><thead><tr><th>Exchange</th><th class="num">Port speed</th><th>Route server</th></tr></thead><tbody>${
      list.slice(0, 60).map(x => `<tr class="${common.has(x.id) ? 'shared' : ''}"><td class="trunc">${common.has(x.id) ? '<span class="ixdot"></span>' : ''}${esc(x.name)}</td><td class="num">${x.speed >= 1000 ? (x.speed / 1000) + ' Gbit/s' : x.speed + ' Mbit/s'}</td><td class="dim">${x.rs ? 'yes' : 'no'}</td></tr>`).join('')
    }</tbody></table>${list.length > 60 ? `<div class="more">+${list.length - 60} more</div>` : ''}`;
  }
  const text = [`AS${r.asn} ${r.org}`, `Share of off-net traffic: ${r.share.toFixed(1)}% (${fmtBytes(r.total)})`,
    p && p.found ? `PeeringDB: ${p.type || '-'}, policy ${p.policy || '-'}, ${p.ixes.length} exchanges` : '',
    r.common.length ? `Shared exchanges: ${r.common.map(x => x.name).join('; ')}` : '', r.candidate ? `Hint: ${r.candidate}` : ''].filter(Boolean).join('\r\n');
  return { sections: { facts, ixes }, text };
}

function renderOwn(d) {
  const own = d.own;
  const recs = d.ownPdb || [];
  const asns = own.asns || [];
  let body;
  if (peerState.editing) {
    body = `<div class="own-edit">
      <input id="ownInput" class="field" value="${esc(asns.join(', '))}" placeholder="e.g. 64500, 64501" aria-label="Your AS numbers">
      <button type="button" class="btn primary sm" data-own="save">Save</button>
      <button type="button" class="btn sm" data-own="auto">Use auto-detection</button>
      <button type="button" class="btn sm" data-own="cancel">Cancel</button>
    </div><div class="own-detail">Enter the AS numbers that count as your own network (on-net). Separate several with commas.</div>`;
  } else if (!asns.length) {
    body = `<div class="own-asn muted">${d.detecting ? 'Detecting your network…' : 'Not detected'}</div>
      <div class="own-detail">${esc(own.detail || '')}</div>
      <div class="own-actions"><button type="button" class="btn sm" data-own="edit">Set manually</button><button type="button" class="btn sm" data-own="detect">Detect again</button></div>`;
  } else {
    const names = asns.map(a => { const r = recs.find(x => x.asn === a); return `<span class="mono">AS${a}</span> ${esc(r && r.found ? r.name : '')}`; }).join('<span class="dot">·</span>');
    const ixes = recs.flatMap(r => r.ixes || []);
    body = `<div class="own-asn">${names}</div>
      <div class="own-detail">${own.source === 'manual' ? 'Set by you' : esc(own.detail || 'Detected')}</div>
      <div class="own-ix">${ixes.length ? `${ixes.length} exchange${ixes.length === 1 ? '' : 's'}: ${ixes.slice(0, 8).map(x => `<span class="ixchip">${esc(x.name.split(':')[0])}</span>`).join('')}${ixes.length > 8 ? ` <span class="muted">+${ixes.length - 8}</span>` : ''}` : (recs.length ? '<span class="muted">No public exchange presence in PeeringDB</span>' : `<span class="muted">${d.pdbError ? esc(d.pdbError) : 'Looking up PeeringDB…'}</span>`)}</div>
      <div class="own-actions"><button type="button" class="btn sm" data-own="edit">Change</button>${own.source === 'detected' ? '<button type="button" class="btn sm" data-own="detect">Detect again</button>' : ''}</div>`;
  }
  return `<div class="card-label">Your network</div>${body}`;
}

function renderMix(d) {
  const total = d.local + d.onNet + d.offNet;
  const pct = v => (total ? (100 * v) / total : 0);
  const top5 = d.networks.slice(0, 5).reduce((a, n) => a + n.share, 0);
  const seg = (cls, v, label) => v ? `<i class="${cls}" style="width:${pct(v).toFixed(2)}%" title="${label} ${pct(v).toFixed(1)}%"></i>` : '';
  const leg = (cls, label, v) => `<div class="mix-leg"><span class="sw ${cls}"></span>${label}<b>${pct(v).toFixed(1)}%</b><span class="muted">${fmtBytes(v)}</span></div>`;
  return `<div class="card-label">Traffic mix · ${esc(periodLabel().toLowerCase())}</div>
    <div class="mixbar">${seg('off', d.offNet, 'Off-net')}${seg('on', d.onNet, 'On-net')}${seg('loc', d.local, 'Local')}</div>
    <div class="mix-legend">${leg('off', 'Off-net', d.offNet)}${leg('on', 'On-net', d.onNet)}${leg('loc', 'Local / private', d.local)}</div>
    <div class="mix-kpis"><div class="kpi"><span class="lbl">Networks reached</span><span class="val">${d.networks.length}</span></div>
    <div class="kpi"><span class="lbl">Top 5 networks</span><span class="val">${top5.toFixed(1)}%</span><span class="rate">of off-net traffic</span></div></div>`;
}

// Networks come from the ASN database, so without it the table can never fill.
function renderPeerEmpty(d) {
  const box = $('#peerEmpty');
  box.hidden = networkView !== 'peering' || tables.asns.rows.some(r=>r.share!=null) || d.networks.length > 0 || !!d.unavailable;
  if (box.hidden) return;
  const geo = state.status?.geo || {};
  const missing = !geo.asn;
  const [title, text] = geo.downloading ? ['Downloading the GeoIP databases', 'Networks appear here when the download finishes.']
    : missing ? ['Peering needs the GeoIP databases', 'They match remote addresses to networks. The download is free and lookups stay on this computer.']
    : ['No networks in this period', 'Networks appear here as apps on this computer exchange traffic with them.'];
  $('strong', box).textContent = title;
  $('span', box).textContent = text;
  $('button', box).hidden = !missing || !!geo.downloading;
}
$('#peerEmpty button').onclick = () => { $('#settingsBtn').click(); $('#geoUpdate').click(); };

async function loadASNs() {
  const period = state.period;
  const [base, d] = await Promise.all([
    api('/api/asns?period='+period),
    api('/api/peering?period='+period).catch(e=>({
      own:{asns:[]}, networks:[], pdbError:e.message, unavailable:true
    }))
  ]);
  if (period !== state.period) return;
  peerState.data = d;
  const byASN = new Map(d.networks.map((n,i)=>[String(n.asn),{...n,rank:i+1}]));
  const ownASNs = new Set(d.own.asns || []);
  const rows = base.map(r=>{
    // The PeeringDB response is capped at 200. Keep less busy external ASNs visible.
    const external = !d.unavailable && r.asn && !ownASNs.has(r.asn) && r.key===String(r.asn);
    const peer = byASN.get(r.key) || (external ? {share:d.offNet ? 100*r.total/d.offNet : 0} : null);
    return {...peer,...r,org:peer?.org || r.org || asnText(r),common:peer?.common || [],shared:peer?.pdb?.found ? peer.common?.length || 0 : null};
  });
  if (period === 'session') {
    const stamp = Date.now();
    const current = new Set(rows.map(r=>r.key));
    for (const key of networkSamples.keys()) if (!current.has(key)) networkSamples.delete(key);
    for (const r of rows) {
      const samples = networkSamples.get(r.key) || [];
      if (!samples.length || stamp-samples.at(-1).stamp>15000) samples.length=0;
      samples.push({stamp,rateIn:r.rateIn,rateOut:r.rateOut});
      if (samples.length>60) samples.shift();
      networkSamples.set(r.key,samples);
    }
  }
  const table = tables.asns;
  table.setRows(rows);
  // Keep the selected traffic snapshot stable while delayed exchange lookups finish.
  const panel = table.sheetPanel;
  if (panel?.isConnected && panel._built && !selectionIn(panel)) {
    const row = rows.find(r=>r.key===table.expanded);
    if (row) {
      const chart = $('[data-chart]',panel);
      if (chart) patchHtml(chart,networkChart(row));
      if (row.share!=null) {
        const info=renderPeer(row);
        for (const [name,html] of Object.entries(info.sections)) patchHtml($('[data-sec="'+name+'"]',panel),html);
      }
    }
  }
  renderPeerEmpty(d);
  if (d.unavailable) {
    $('#pdbNote').textContent='Peering unavailable';
    $('#networkSummary').textContent='Peering information unavailable';
    $('#peerExplain')._variants = {};
    renderPeerNote();
    return;
  }
  const own = $('#peerOwn');
  if (!peerState.editing) {
    const h = renderOwn(d);
    if (own._h !== h) { own.innerHTML = h; own._h = h; }
  }
  const mix = $('#peerMix');
  const mh = renderMix(d);
  if (mix._h !== mh) { mix.innerHTML = mh; mix._h = mh; }
  // Compact traffic summary and optional network controls.
  const ownNames = (d.own.asns || []).map(a => {
    const r = (d.ownPdb || []).find(x => x.asn === a);
    return `AS${a}${r && r.found && r.name ? ' ' + r.name : ''}`;
  }).join(', ');

  const total = d.local + d.onNet + d.offNet;
  const share = v => (total ? (100 * v / total).toFixed(1) : '0.0') + '%';
  const brief = `${ownNames ? `<b>${esc(ownNames)}</b> · ` : ''}Off-net <b>${share(d.offNet)}</b> ${esc(fmtBytes(d.offNet))} · On-net <b>${share(d.onNet)}</b> ${esc(fmtBytes(d.onNet))}`;
  const common = new Set(d.networks.flatMap(n=>(n.common||[]).map(x=>x.id)));
  const summary = $('#networkSummary');
  const stat = (label,value)=>`<div><span>${label}</span><strong>${value}</strong></div>`;
  const expanded = !$('#peerTop').hidden;
  const current = ownNames || (d.detecting ? 'Detecting…' : 'Set network');
  const mixBar = $('.mixbar',mix).outerHTML;
  const html = `<button class="btn plain" id="ownToggle" aria-expanded="${expanded}" aria-controls="peerTop" title="Network and traffic details">${stat('Your network',esc(current))}</button>
    <div class="summary-mix">${mixBar}<span>Off-net ${share(d.offNet)} · On-net ${share(d.onNet)} · Local ${share(d.local)}</span></div>
    ${stat('Off-net traffic',fmtBytes(d.offNet))}${stat('External networks',rows.filter(r=>r.share!=null).length)}${stat('Shared exchanges',common.size)}`;
  patchHtml(summary,html);
  $('#peerExplain')._variants = {brief};
  renderPeerNote();  const pending = d.networks.filter(n => n.pending).length;
  $('#pdbNote').textContent = d.pdbError ? `PeeringDB: ${d.pdbError}` : pending ? `Fetching PeeringDB data for ${pending} network${pending === 1 ? '' : 's'}…` : '';
}

function renderPeerNote() {
  const el = $('#peerExplain');
  const html = $('#networkSummary').hidden ? el._variants?.brief || '' : '';
  el.parentElement.hidden = !html;
  if (el._h !== html) { el.innerHTML = html; el._h = html; }
}
// The cards leave about two table rows in a short window, so they start hidden
// there. An explicit choice is kept.
function showPeerSummary(show) {
  $('#networkSummary').hidden = !show;
  if (!show) { $('#peerTop').hidden = true; $('#ownToggle')?.setAttribute('aria-expanded','false'); }
  const button = $('#peerSummary');
  button.textContent = show ? 'Hide summary' : 'Show summary';
  button.setAttribute('aria-expanded', String(show));
  renderPeerNote();
}

function initPeeringUI() {
  initSeg($('#networkViews'),setNetworkView);
  tables.asns.el.addEventListener('click',e=>{
    const button=e.target.closest('[data-network-open]');
    if (!button) return;
    const key=button.closest('tr').dataset.key;
    networkSection=button.dataset.networkOpen;
    if (tables.asns.expanded===key) tables.asns.sheetPanel?.querySelector('[data-network-section="'+networkSection+'"]')?.click();
    else tables.asns.toggle(key);
  });
  setNetworkView(networkView);
  $('#exchangeToggle').onclick=()=>{
    const map=$('#exchangeMap');
    map.hidden=!map.hidden;
    $('#exchangeToggle').setAttribute('aria-expanded',String(!map.hidden));
    exchangeMap();
  };
  $('#exchangeMap').onclick=e=>{
    const key=e.target.closest('[data-exchange-asn]')?.dataset.exchangeAsn;
    if (key) { networkSection='peering'; tables.asns.toggle(key); }
  };
  $('#networkSummary').onclick=e=>{
    const toggle=e.target.closest('#ownToggle');
    if (!toggle) return;
    $('#peerTop').hidden=!$('#peerTop').hidden;
    toggle.setAttribute('aria-expanded',String(!$('#peerTop').hidden));
  };
  showPeerSummary(saved.get('peerSummary', innerHeight >= 750));
  $('#peerSummary').onclick = () => {
    const show = $('#networkSummary').hidden;
    saved.set('peerSummary', show);
    showPeerSummary(show);
  };
  $('#peerOwn').addEventListener('click', async e => {
    const b = e.target.closest('button[data-own]');
    if (!b) return;
    const act = b.dataset.own;
    const own = $('#peerOwn');
    if (act === 'edit') {
      peerState.editing = true;
      own.innerHTML = renderOwn(peerState.data);
      own._h = '';
      const inp = $('#ownInput');
      inp.focus();
      inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') $('[data-own="save"]', own).click(); if (ev.key === 'Escape') $('[data-own="cancel"]', own).click(); });
      return;
    }
    try {
      if (act === 'save') await post('/api/peering/own?asns=' + encodeURIComponent($('#ownInput').value));
      if (act === 'auto') await post('/api/peering/own?asns=');
      if (act === 'detect') { await post('/api/peering/detect'); toast('Detecting your network from the path to the internet…'); }
    } catch (err) { toast(err.message); }
    peerState.editing = false;
    own._h = '';
    invalidate('asns');
  });
}

// ---------------------------------------------------------------- charts

// Monotone cubic interpolation (Fritsch–Carlson): smooth, never overshoots.
function smoothPath(g, xs, ys) {
  const n = xs.length;
  if (n < 3) { g.moveTo(xs[0], ys[0]); for (let i = 1; i < n; i++) g.lineTo(xs[i], ys[i]); return; }
  const dx = [], m = [], t = new Array(n);
  for (let i = 0; i < n - 1; i++) { dx[i] = xs[i + 1] - xs[i]; m[i] = (ys[i + 1] - ys[i]) / dx[i]; }
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], h = a * a + b * b;
    if (h > 9) { const k = 3 / Math.sqrt(h); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  g.moveTo(xs[0], ys[0]);
  for (let i = 0; i < n - 1; i++) {
    const d = dx[i] / 3;
    g.bezierCurveTo(xs[i] + d, ys[i] + t[i] * d, xs[i + 1] - d, ys[i + 1] - t[i + 1] * d, xs[i + 1], ys[i + 1]);
  }
}

class Chart {
  constructor(canvas, tip) {
    this.c = canvas;
    this.tip = tip;
    this.points = [];
    this.step = 1;
    this.hover = -1;
    this.h = +canvas.getAttribute('height');
    canvas.style.height = this.h + 'px';
    canvas.addEventListener('mousemove', e => {
      const r = canvas.getBoundingClientRect();
      const n = this.points.length;
      if (n < 2) return;
      const i = Math.round((e.clientX - r.left - this.pl) / ((r.width - this.pl - this.pr) / (n - 1)));
      this.hover = Math.max(0, Math.min(n - 1, i));
      this.draw();
    });
    canvas.addEventListener('mouseleave', () => { this.hover = -1; this.draw(); });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }
  set(points, step) { this.points = points || []; this.step = step || 1; this.draw(); }
  draw() {
    const c = this.c, dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = this.h;
    if (!w) return;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const pts = this.points, n = pts.length, step = this.step;
    const unit = state.bits ? 8 : 1;
    g.font = '500 11px ' + getComputedStyle(document.body).fontFamily;
    const pr = this.pr = 6, pt = 8, pb = 20;
    const ch = h - pt - pb;
    let max = 0;
    for (const p of pts) max = Math.max(max, p.in / step, p.out / step);
    if (c.id === 'mainChart') {
      for (const [key,id] of [['in','peakIn'],['out','peakOut']]) {
        const peak = pts.reduce((v,p)=>Math.max(v,p[key] || 0),0);
        const label = n ? 'Peak ' + fmtRateAlways(peak / step) : '';
        if ($('#'+id).textContent !== label) $('#'+id).textContent = label;
      }
    }
    let top = max * unit;
    const mag = Math.pow(10, Math.floor(Math.log10(top || 1)));
    top = [1, 2, 4, 8, 10].map(m => m * mag).find(v => v >= top) || 10 * mag;
    if (!top || top < 8) top = 8;
    const ymax = top / unit;
    // Fit the widest label: the system font on macOS is wider than Segoe UI.
    const labelWidth = Math.max(...[1, 2, 3, 4].map(i => g.measureText(fmtRateAlways((ymax * i) / 4)).width));
    const pl = this.pl = Math.max(62, Math.ceil(labelWidth) + 12), cw = w - pl - pr;
    const faint = cssColor('--text-3'), grid = cssColor('--grid');
    g.fillStyle = faint;
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    g.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = Math.round(pt + ch - (ch * i) / 4) + 0.5;
      g.strokeStyle = grid;
      g.setLineDash(i === 0 ? [] : [2, 4]);
      g.beginPath(); g.moveTo(pl, y); g.lineTo(w - pr, y); g.stroke();
      if (i > 0) g.fillText(fmtRateAlways((ymax * i) / 4), pl - 10, y);
    }
    g.setLineDash([]);
    if (n < 2) {
      g.textAlign = 'center';
      g.fillText('No traffic recorded for this period yet', pl + cw / 2, pt + ch / 2);
      this.showTip(this.pin, 0, w);
      return;
    }
    const X = i => pl + (cw * i) / (n - 1);
    const Y = v => pt + ch - Math.min(1, v / step / ymax) * ch;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    const span = pts[n - 1].t - pts[0].t;
    const labels = Math.max(2, Math.floor(cw / 120));
    for (let k = 0; k <= labels; k++) {
      const i = Math.round((k * (n - 1)) / labels);
      const d = new Date(pts[i].t * 1000);
      const txt = span > 2 * 86400 ? `${pad(d.getDate())} ${MONTHS[d.getMonth()]}` + (span < 10 * 86400 ? ` ${pad(d.getHours())}h` : '')
        : span > 3600 ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      g.fillText(txt, Math.max(pl + 24, Math.min(w - pr - 26, X(i))), h - 5);
    }
    const xs = pts.map((_, i) => X(i));
    for (const [key, token] of [['out', '--tx'], ['in', '--rx']]) {
      const col = cssColor(token);
      const ys = pts.map(p => Y(p[key]));
      const grad = g.createLinearGradient(0, pt, 0, pt + ch);
      grad.addColorStop(0, withAlpha(col, key === 'in' ? 0.26 : 0.2));
      grad.addColorStop(1, withAlpha(col, 0));
      g.beginPath();
      smoothPath(g, xs, ys);
      g.lineTo(xs[n - 1], pt + ch);
      g.lineTo(xs[0], pt + ch);
      g.closePath();
      g.fillStyle = grad;
      g.fill();
      g.beginPath();
      smoothPath(g, xs, ys);
      g.strokeStyle = col;
      g.lineWidth = 1.8;
      g.lineJoin = 'round';
      strokeGlow(g, col);
    }
    const card = cssColor('--card');
    const dot = (x, y, col, r) => {
      g.beginPath(); g.arc(x, y, r + 2.5, 0, Math.PI * 2); g.fillStyle = withAlpha(col, 0.18); g.fill();
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = col; g.fill();
      g.lineWidth = 1.5; g.strokeStyle = card; g.stroke();
    };
    const hi = this.pin ? pts.findIndex(p => p.t === this.pin.t) : this.hover;
    if (hi >= 0 && hi < n) {
      const x = Math.round(X(hi)) + 0.5;
      // Highlight the selected interval without moving any sample coordinates.
      const lens = g.createLinearGradient(x-38,0,x+38,0);
      lens.addColorStop(0,'transparent');
      lens.addColorStop(.5,withAlpha(cssColor('--rx'),.14));
      lens.addColorStop(1,'transparent');
      g.fillStyle = lens;
      g.fillRect(Math.max(pl,x-38),pt,Math.min(pl+cw,x+38)-Math.max(pl,x-38),ch);
      g.strokeStyle = cssColor('--hair-strong');
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, pt); g.lineTo(x, pt + ch); g.stroke();
      dot(X(hi), Y(pts[hi].out), cssColor('--tx'), 3);
      dot(X(hi), Y(pts[hi].in), cssColor('--rx'), 3);
      this.showTip(this.pin || pts[hi], X(hi), w);
    } else {
      if (step === 1) dot(X(n - 1), Y(pts[n - 1].in), cssColor('--rx'), 2.5);
      this.showTip(this.pin, 0, w);
    }
  }
  showTip(p, x, w) {
    if (!this.tip) return;
    if (!p) { this.tip.classList.remove('show'); return; }
    const step = this.pin?.step || this.step;
    const when = step > 1 ? `${isoTime(p.t)} · avg over ${step >= 3600 ? step / 3600 + ' h' : step / 60 + ' min'}` : isoTime(p.t);
    this.tip.innerHTML = `<div class="t">${esc((this.pin ? "Pinned · " : "") + when)}</div><div class="r rx"><i></i>${fmtRateAlways(p.in / step)}</div><div class="r tx"><i></i>${fmtRateAlways(p.out / step)}</div>`;
    const tw = this.tip.offsetWidth || 160;
    const left = x + 14 + tw > w ? x - tw - 14 : x + 14;
    this.tip.style.left = Math.max(0, left) + 'px';
    this.tip.classList.add('show');
  }
}

const mainChart = new Chart($('#mainChart'), $('#mainTip'));
const trafficToggle = $('#toggleTraffic');
trafficToggle.onclick = () => {
  const graph = $('#trafficGraph');
  graph.hidden = !graph.hidden;
  trafficToggle.setAttribute('aria-expanded', !graph.hidden);
  trafficToggle.textContent = graph.hidden ? 'Show chart' : 'Hide chart';
};
$('#jumpShortcut').textContent = /Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
function pinSample(index) {
  const point = mainChart.points[index];
  mainChart.pin = point ? {...point, step:mainChart.step} : null;
  $('#clearPin').hidden = !point;
  mainChart.hover = -1;
  mainChart.draw();
}
$('#clearPin').onclick = () => pinSample(-1);
$('#mainChart').onclick = e => {
  const rect = e.currentTarget.getBoundingClientRect();
  const last = mainChart.points.length - 1;
  const fraction = (e.clientX - rect.left - mainChart.pl) / (rect.width - mainChart.pl - mainChart.pr);
  pinSample(Math.max(0, Math.min(last, Math.round(fraction * last))));
};
$('#mainChart').onkeydown = e => {
  if (!['ArrowLeft','ArrowRight','Enter'].includes(e.key)) return;
  e.preventDefault();
  const last = mainChart.points.length - 1;
  const i = mainChart.points.findIndex(p => p.t === mainChart.pin?.t);
  const delta = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
  pinSample(i < 0 ? last : Math.max(0,Math.min(last,i+delta)));
};

const appChart = new Chart($('#appChart'), $('#appTip'));

// ---------------------------------------------------------------- data loading

const isLive = () => state.period === 'session';
const PERIOD_LABEL = { session: 'This session', '1h': 'Last hour', '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days', all: 'All history' };
const periodLabel = () => PERIOD_LABEL[state.period] || 'This session';

async function loadLive() {
  const d = await api('/api/live');
  $('#rateIn').textContent = fmtRateAlways(d.rateIn);
  $('#rateOut').textContent = fmtRateAlways(d.rateOut);
  if (isLive()) {
    $('#totIn').textContent = `${fmtBytes(d.totalIn)} this session`;
    $('#totOut').textContent = `${fmtBytes(d.totalOut)} this session`;
    mainChart.set(d.series, 1);
  }
}
async function loadMainHistory() {
  if (isLive()) return;
  const d = await api('/api/series?period=' + state.period);
  let tin = 0, tout = 0;
  for (const p of d.points) { tin += p.in; tout += p.out; }
  const label = periodLabel().toLowerCase();
  $('#totIn').textContent = `${fmtBytes(tin)} · ${label}`;
  $('#totOut').textContent = `${fmtBytes(tout)} · ${label}`;
  mainChart.set(d.points, d.step);
}
async function loadApps() {
  const rows = await api('/api/apps?period=' + state.period);
  tables.apps.setRows(rows);
  if (state.app) {
    const r = rows.find(x => x.key === state.app);
    if (r) {
      $('#dSub').textContent = [r.path, r.pids && 'PID ' + r.pids].filter(Boolean).join('  ·  ');
      fillAppKpis(r);
    }
  }
}
async function loadFlows() {
  if (!state.app) return;
  const key = state.app;
  const rows = await api(`/api/flows?period=${state.period}&app=${encodeURIComponent(key)}`);
  if (key !== state.app) return;
  tables.flows.setRows(rows);
}
async function loadAppChart() {
  if (!state.app) return;
  const key = state.app;
  const q = `app=${encodeURIComponent(key)}`;
  const d = isLive() ? { points: (await api('/api/live?' + q)).series, step: 1 } : await api(`/api/series?period=${state.period}&${q}`);
  if (key === state.app) appChart.set(d.points, d.step);
}
async function loadIPs() {
  tables.ips.setRows(await api('/api/ips?period=' + state.period));
  if (state.pendingExpand) {
    const ip = state.pendingExpand;
    state.pendingExpand = null;
    tables.ips.expandKey(ip);
  }
}


async function loadStatus() {
  const s = await api('/api/status');
  const firstStatus = !state.status;
  state.status = s;
  // Notice when limits end on their own, for example if the helper stops.
  if (!firstStatus && s.appLimits && uploadLimits.size) refreshUploadRules().catch(err => toast(err.message));
  if (firstStatus && (s.appLimits || s.os === 'windows' && s.capture?.backend !== 'demo')) {
    const column = tables.apps.cols.find(col => col.key === 'uploadRule');
    column.hidden = false;
    if (s.appLimits) {
      column.label = 'Limits';
      setupLimitUI();
    }
    tables.apps.render(true);
    refreshUploadRules().catch(() => {});
  }
  const cap = s.capture || {};
  $('#host').textContent = s.hostname ? `${s.hostname} · ${s.os === 'darwin' ? 'macOS' : s.os}` : '';
  // Linux without root sees less; macOS (nettop) needs no root for bytes per app.
  const partial = cap.backend === 'sockdiag' && cap.mode === 'full' && !cap.privileged;
  let st = 'ok', text = 'Live capture · ' + String(cap.backend || '').toUpperCase();
  if (cap.backend === 'demo') { st = 'demo'; text = 'Demo data'; }
  else if (cap.backend === 'nettop' && cap.error) { st = 'bad'; text = 'Capture problem · hover for details'; }
  else if (partial) { st = 'warn'; text = 'Partial capture · run as root for UDP and DNS'; }
  else if (cap.mode === 'connections') { st = 'warn'; text = 'Connections only · no byte counts'; }
  else if (cap.mode !== 'full') { st = 'bad'; text = 'Capture stopped'; }
  const pill = $('#status');
  pill.dataset.state = st;
  $('#statusText').textContent = text;
  pill.title = [cap.detail, cap.error, ...(cap.notes || [])].filter(Boolean).join('\n');
  // The fix sits inline, next to the status it explains (not in a banner).
  $('#elevateBtn').hidden = !(cap.mode === 'connections' && s.canElevate);
  const geo = s.geo || {};
  $('#footGeo').textContent = geo.downloading ? (geo.message || 'Downloading the GeoIP databases…')
    : geo.city ? `GeoIP ${geo.cityDate || ''} · ASN ${geo.asnDate || ''}`
    : geo.error ? 'GeoIP download failed. Open Settings to retry.' : 'No GeoIP database. Open Settings to download one.';
  $('#footData').textContent = `History ${fmtBytes(s.dbSize)} · ${s.dataDir}`;
  renderUpdate(s.update || {}, s);
  if ($('#settings').open) fillSettings();
  maybeStartTour();
}

let deferredUpdateVersion = "";
function renderUpdate(u, s) {
  const banner = $('#updateBanner');
  banner.hidden = !u.available || deferredUpdateVersion === u.version;
  if (u.available) $('#updateBannerText').textContent = `Packet Trail ${u.version} is available · you have ${s.version}`;
  const title = $('#updateTitle'), summary = $('#updateSummary');
  $('#updateCheck').disabled = !!u.checking;
  if (u.checking) {
    title.textContent = 'Checking for updates…';
    summary.textContent = 'Looking at the latest public Packet Trail release.';
  } else if (u.available) {
    title.textContent = `Packet Trail ${u.version} available`;
    summary.textContent = u.assetReady ? `You have ${s.version}. Review the changes, then download the verified ${s.os === 'windows' ? 'installer' : 'archive'}.` : 'This release is still being packaged for your computer. Check again shortly.';
  } else if (u.error) {
    title.textContent = 'Could not check for updates';
    summary.textContent = u.error;
  } else {
    title.textContent = `Packet Trail ${s.version} is up to date`;
    summary.textContent = 'Checks GitHub at launch and every 12 hours. You can check again now.';
  }
  $('#updateDetails').hidden = !u.available;
  if (!u.available) return;
  const notes = $('#updateNotes');
  const body = u.notes || 'No release notes provided.';
  if (notes.dataset.version !== u.version || notes.lastBody !== body) {
    notes.dataset.version = u.version;
    notes.lastBody = body;
    notes.replaceChildren();
    for (const part of body.split(/\n(?=v\d+\.\d+\.\d+\r?\n)/)) {
      const lines = part.trim().split(/\r?\n/);
      const version = /^v\d+\.\d+\.\d+$/.test(lines[0]) ? lines.shift() : 'v'+u.version;
      const heading = lines[0]?.match(/^## (.+)$/);
      const title = heading ? lines.shift().slice(3) : lines[0]?.replace(/^[-*] /,'').split('. ')[0] || '';
      const details = document.createElement('details');
      details.open = !notes.childElementCount;
      const summary = document.createElement('summary');
      summary.textContent = version+' · '+title.slice(0,100);
      const content = document.createElement('div');
      content.textContent = lines.join('\n');
      details.append(summary,content);
      notes.append(details);
    }
  }
  const downloading = !!u.downloading;
  $('#updateDownload').disabled = !u.assetReady || downloading || !!u.path;
  $('#updateDownload').textContent = downloading ? 'Downloading…' : u.path ? 'Downloaded and verified' : 'Download update';
  $('#updateOpen').hidden = !u.path;
  $('#updateOpen').textContent = s.os === 'windows' ? 'Run installer' : 'Show downloaded archive';
  $('#updateProgress').textContent = u.error || (downloading && u.size ? `${Math.floor(100 * u.downloaded / u.size)}% of ${fmtBytes(u.size)} downloaded` : u.path ? `Verified download: ${u.path}${s.os === 'windows' ? ' · the app will close when the installer opens.' : ' · open the archive to install the new version.'}` : 'The download is checked against the SHA-256 digest published with the release.');
}

function fillSettings() {
  const s = state.status;
  if (!s) return;
  const cap = s.capture || {};
  const geo = s.geo || {};
  const rows = list => list.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  $('#statusList').innerHTML = rows([
    ['Source', `${cap.backend} · ${cap.mode} mode${cap.privileged ? ' · elevated' : ''}`],
    ['Details', cap.detail || '–'],
    ['Events', `${(cap.events || 0).toLocaleString()} captured · ${(cap.lost || 0).toLocaleString()} lost`],
    ['DNS answers', (s.dnsEvents || 0).toLocaleString()],
    ['Loopback', s.loopback ? 'Included' : 'Excluded (start with --loopback to include)'],
    ['Warnings', cap.error || 'None'],
  ]);
  $('#storageList').innerHTML = rows([
    ['Data folder', s.dataDir],
    ['History', `${s.dbPath} · ${fmtBytes(s.dbSize)}`],
    ['Running since', isoTime(s.start)],
  ]);
  $('#aboutVersion').textContent = `Version ${s.version} · ${s.os}/${s.arch}`;
  if (s.copyright) $('#aboutCopy').textContent = s.copyright;
  let g = geo.city ? `City ${geo.cityDate} · ASN ${geo.asnDate}` : 'Not installed';
  if (geo.downloading) g = geo.message || 'Downloading…';
  else if (geo.error) g += ` · last update failed: ${geo.error}`;
  else if (geo.message) g += ` · ${geo.message}`;
  $('#geoStatus').textContent = g;
  $('#geoUpdate').disabled = !!geo.downloading;
  const notes = cap.notes || [];
  $('#notesBox').hidden = !notes.length;
  $('#notes').innerHTML = notes.map(n => `<li>${esc(n)}</li>`).join('');
}

// ---------------------------------------------------------------- monitors (pinned latency targets)

const monState = { list: [], cards: new Map(), method: 'icmp', interval: '2' };

function monStats(m, series) {
  // Live: the server's last-5-minutes stats. History: summarise the series.
  if (isLive() || !series) return { last: m.last, avg: m.recv ? m.avg : -1, min: m.recv ? m.min : -1, max: m.recv ? m.max : -1, jitter: m.recv > 1 ? m.jitter : -1, loss: m.sent ? m.loss : -1, sent: m.sent };
  let sent = 0, recv = 0, sum = 0, mn = Infinity, mx = 0;
  for (const p of series.points) {
    sent += p.sent; recv += p.recv; sum += p.avg * p.recv;
    if (p.recv) { mn = Math.min(mn, p.min); mx = Math.max(mx, p.max); }
  }
  return { last: m.last, avg: recv ? sum / recv : -1, min: recv ? mn : -1, max: recv ? mx : -1, jitter: -1, loss: sent ? 100 * (sent - recv) / sent : -1, sent };
}

// The height a chart canvas was given in the markup, in CSS pixels. Drawing
// sets canvas.height to that times devicePixelRatio, which rewrites the height
// attribute, so the original is remembered on first use. Reading the attribute
// back on every draw made charts grow without end on any screen whose
// devicePixelRatio isn't 1 (Retina Macs, Windows display scaling).
function canvasHeight(canvas) {
  if (!canvas.dataset.h) canvas.dataset.h = canvas.getAttribute('height') || 40;
  return +canvas.dataset.h;
}

function drawMonChart(canvas, series, readout) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvasHeight(canvas);
  if (!w) return;
  canvas.style.height = h + 'px';
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const pts = (series && series.points) || [];
  const pr = 4, pt = 4, pb = 14, ch = h - pt - pb;
  const now = Math.floor(Date.now() / 1000);
  const t1 = series && series.step ? now : (pts.length ? pts[pts.length - 1].t : now);
  const t0 = series && series.step ? series.since : (pts.length ? Math.min(pts[0].t, t1 - 60) : t1 - 600);
  const span = Math.max(60, t1 - t0);
  let max = 0;
  for (const p of pts) if (p.recv) max = Math.max(max, p.max);
  max = max <= 0 ? 10 : [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000].find(v => v >= max * 1.1) || max * 1.2;
  g.font = '500 11px ' + getComputedStyle(document.body).fontFamily;
  const labelWidth = Math.max(...[0.5, 1].map(f => g.measureText(`${fmtMs(max * f)} ms`).width));
  const pl = Math.max(44, Math.ceil(labelWidth) + 8), cw = w - pl - pr;
  const X = t => pl + ((t - t0) / span) * cw;
  const Y = v => pt + ch - Math.min(1, v / max) * ch;
  g.fillStyle = cssColor('--text-3');
  g.strokeStyle = cssColor('--grid');
  g.textAlign = 'right';
  g.textBaseline = 'middle';
  for (const f of [0, 0.5, 1]) {
    const y = Math.round(Y(max * f)) + 0.5;
    g.setLineDash(f === 0 ? [] : [2, 4]);
    g.beginPath(); g.moveTo(pl, y); g.lineTo(w - pr, y); g.stroke();
    if (f > 0) g.fillText(`${fmtMs(max * f)} ms`, pl - 6, y);
  }
  g.setLineDash([]);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  const windowLabel = span < 120 ? span + ' s' : Math.round(span / 60) + ' min';
  g.fillText(isLive() ? 'Timeline ~' + windowLabel + ' · Stats 5 min' : periodLabel().toLowerCase(), pl, h - 2);
  if (!pts.length) {
    g.textAlign = 'center';
    g.fillText('Waiting for the first probes…', pl + cw / 2, pt + ch / 2);
    return;
  }
  const rx = cssColor('--rx'), bad = cssColor('--bad');
  const step = series.step || (pts.length > 1 ? Math.max(1, pts[1].t - pts[0].t) : 2);
  const bw = Math.max(1.5, (step / span) * cw);
  // min–max band per bucket, then the average line, then loss marks
  g.fillStyle = withAlpha(rx, 0.22);
  for (const p of pts) {
    if (!p.recv) continue;
    const x = X(p.t), y1 = Y(p.max), y2 = Y(p.min);
    g.fillRect(x, y1, Math.max(1, bw - 0.5), Math.max(1.5, y2 - y1));
  }
  g.beginPath();
  let pen = false;
  for (const p of pts) {
    if (!p.recv) { pen = false; continue; }
    const x = X(p.t) + bw / 2, y = Y(p.avg);
    pen ? g.lineTo(x, y) : g.moveTo(x, y);
    pen = true;
  }
  g.strokeStyle = rx;
  g.lineWidth = 1.5;
  g.lineJoin = 'round';
  strokeGlow(g, rx, 6);
  g.fillStyle = bad;
  for (const p of pts) {
    if (p.sent && p.recv < p.sent) {
      const f = (p.sent - p.recv) / p.sent;
      const hh = Math.max(3, f * ch * 0.6);
      g.fillRect(X(p.t), pt + ch - hh, Math.max(1.5, bw - 0.5), hh);
    }
  }
  if (readout) {
    canvas.onmousemove = e => {
      const r = canvas.getBoundingClientRect();
      const t = t0 + ((e.clientX - r.left - pl) / cw) * span;
      let best = null;
      for (const p of pts) if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
      if (!best) return;
      const loss = best.sent ? (100 * (best.sent - best.recv)) / best.sent : 0;
      readout.textContent = `${fmtTime(best.t)} · ${best.recv ? fmtMs(best.avg) + ' ms' + (best.max > best.min ? ` (${fmtMs(best.min)}–${fmtMs(best.max)})` : '') : 'no reply'}${loss ? ` · ${loss.toFixed(0)}% loss` : ''}`;
    };
    canvas.onmouseleave = () => { readout.textContent = ''; };
  }
}

function monCard(m) {
  const el = document.createElement('div');
  el.className = 'mon-card';
  el.dataset.id = m.id;
  el.innerHTML = `
    <button type="button" class="mon-summary" aria-expanded="false" title="Show timeline">
      <span class="mon-id">
        <span class="mon-dot"></span>
        <span class="mon-text"><span class="mon-name"></span><span class="mon-target"></span><span class="mon-health"></span></span>
      </span>
      <svg class="mon-spark" aria-hidden="true" viewBox="0 0 160 36" preserveAspectRatio="none"></svg>
      <span class="mon-stats"></span>
    </button>

    <div class="mon-actions">
      <button type="button" class="icon-btn plain" data-act="test" title="Run MTR to this target (Tools tab)" aria-label="Run MTR to this target">
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="3" cy="12.5" r="1.6" fill="currentColor"/><circle cx="8" cy="7.5" r="1.6" fill="currentColor"/><circle cx="13" cy="3.5" r="1.6" fill="currentColor"/><path d="M4.2 11.3 6.8 8.7M9.3 6.5l2.4-2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
      </button>
      <button type="button" class="icon-btn plain" data-act="toggle"></button>
      <button type="button" class="icon-btn plain" data-act="remove" title="Remove monitor and its history" aria-label="Remove monitor">
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
      </button>
    </div>`;
  const summary = $('.mon-summary',el);
  const timeline = document.createElement('div');
  timeline.className = 'mon-timeline';
  timeline.setAttribute('aria-hidden','true');
  timeline.innerHTML = '<div class="mon-chartwrap"><canvas class="mon-chart" height="64"></canvas><div class="mon-readout"></div></div>';
  el.append(timeline);
  timeline.id = 'mon-timeline-' + m.id;
  summary.setAttribute('aria-controls',timeline.id);
  summary.onclick = () => {
    const open = summary.getAttribute('aria-expanded') !== 'true';
    summary.setAttribute('aria-expanded',String(open));
    summary.title = open ? 'Hide timeline' : 'Show timeline';
    timeline.setAttribute('aria-hidden',String(!open));
  };
  $('.mon-actions',el).addEventListener('click', e => monAction(e, m.id));
  new ResizeObserver(() => drawMonChart($('.mon-chart', el), el._series, $('.mon-readout', el))).observe($('.mon-chart', el));
  return el;
}

const PAUSE_IC = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M5.5 3.5v9M10.5 3.5v9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const PLAY_IC = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M5 3.5v9l7-4.5Z" fill="currentColor"/></svg>';

function monitorTrace(values) {
  if (!values?.length) return '';
  const peak = Math.max(1, ...values);
  let path = '', drops = '', move = true;
  values.forEach((v,i) => {
    const x = 2 + 156*i/Math.max(1,values.length-1);
    if (v < 0) {
      move = true;
      drops += `<circle cx="${x}" cy="32" r="2" fill="var(--bad)"/>`;
    } else {
      path += (move ? 'M' : 'L') + x + ' ' + (33 - 30*v/peak);
      move = false;
    }
  });
  return `<path d="${path}" stroke="var(--rx)" stroke-width="1.5" fill="none"/>` + drops;
}

function monitorStatus(m) {
  if (!m.enabled) return 'Paused · Last reading';
  if (m.health === 'ok') return 'Responding';
  if (m.health === 'bad' && m.last < 0) return 'No reply';
  if (m.health === 'bad' || m.health === 'warn') {
    const reason = m.loss > 0 ? m.loss.toFixed(1) + '% loss' : 'Latency spike · ' + fmtMs(m.max) + ' ms';
    return reason + ' (5 min)';
  }
  return 'Waiting';
}

function fillMonCard(el, m) {
  const st = monStats(m, el._series);
  const health = m.enabled ? m.health : 'idle';
  el.classList.toggle('paused',!m.enabled);
  const healthLabel = monitorStatus(m);
  const spark = $('.mon-spark', el);
  const trace = monitorTrace(isLive() ? m.spark : el._series?.points?.slice(-60).map(p => p.recv ? p.avg : -1));
  if (spark._trace !== trace) { spark.innerHTML = trace; spark._trace = trace; }
  const status = $('.mon-health', el);
  if (status.textContent !== healthLabel) status.textContent = healthLabel;
  $('.mon-dot', el).className = 'mon-dot ' + health;
  $('.mon-name', el).textContent = m.name;
  const method = m.method === 'tcp' ? `TCP ${m.port}` : 'Ping';
  $('.mon-target', el).textContent = `${m.target}${m.addr && m.addr !== m.target ? ' → ' + m.addr : ''} · ${method} every ${m.interval} s${m.enabled ? '' : ' · paused'}${m.error ? ' · ' + m.error : ''}`;
  const lossCls = st.loss >= 5 ? 'bad' : st.loss > 0 ? 'warn' : '';
  const cell = (k, v, cls) => `<span class="ms"><span class="lbl">${k}</span><span class="val ${cls || ''}">${v}</span></span>`;
  const html = cell('Last', m.last >= 0 ? fmtMs(m.last) + ' ms' : m.sent ? '<span class="q bad">lost</span>' : '–')
    + cell('Avg', st.avg >= 0 ? fmtMs(st.avg) + ' ms' : '–')
    + cell('Min / Max', st.min >= 0 ? `${fmtMs(st.min)} / ${fmtMs(st.max)}` : '–')
    + (isLive() ? cell('Jitter', st.jitter >= 0 ? fmtMs(st.jitter) + ' ms' : '–') : '')
    + cell('Loss', st.loss >= 0 ? st.loss.toFixed(1) + '%' : '–', lossCls);
  const stats = $('.mon-stats', el);
  if (stats._h !== html) { stats.innerHTML = html; stats._h = html; }
  const tg = $('[data-act="toggle"]', el);
  const toggleLabel = m.enabled ? 'Pause' : 'Resume';
  if (tg.title !== toggleLabel) tg.innerHTML = (m.enabled ? PAUSE_IC : PLAY_IC) + '<span>' + toggleLabel + '</span>';
  tg.title = m.enabled ? 'Pause' : 'Resume';
  tg.setAttribute('aria-label', tg.title);
}

async function monAction(e, id) {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const m = monState.list.find(x => x.id === id);
  if (!m) return;
  if (b.dataset.act === 'test') {
    if (m.method === 'tcp') testTarget(m.target, 'tcp', m.port);
    else testTarget(m.target, 'mtr');
    return;
  }
  try {
    if (b.dataset.act === 'toggle') {
      await post(`/api/monitors/enable?id=${id}&on=${m.enabled ? 0 : 1}`);
    } else if (b.dataset.act === 'remove') {
      // Two-step confirm: removal deletes the monitor's history.
      if (!b.classList.contains('confirm')) {
        b.classList.add('confirm');
        b.title = 'Click again to remove (deletes its history)';
        toast(`Click ✕ again to remove "${m.name}" and its history`);
        setTimeout(() => { b.classList.remove('confirm'); b.title = 'Remove monitor and its history'; }, 4000);
        return;
      }
      await post(`/api/monitors/delete?id=${id}`);
      toast(`Removed "${m.name}"`);
    }
  } catch (err) { toast(err.message); }
  invalidate('monlist', 'monseries');
}

async function addMonitor(body) {
  try {
    const m = await post('/api/monitors', JSON.stringify(body), 'application/json');
    toast(`Monitoring ${m.name}`, state.tab === 'monitors' ? '' : 'Open', () => setTab('monitors'));
    invalidate('monlist', 'monseries');
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  }
}

function healthGroup(m) {
  if (!m.enabled) return 'paused';
  if (m.error || m.health === 'bad' || m.health === 'warn') return 'need attention';
  return m.health === 'ok' ? 'healthy' : 'pending';
}
function renderHealth() {
  const groups = ['need attention','pending','healthy','paused'];
  const counts = groups.map(g => monState.list.filter(m => healthGroup(m) === g).length);
  $('#healthBar').hidden = !monState.list.length;
  $('#healthText').textContent = groups.map((g,i) => counts[i] ? counts[i]+' '+g : '').filter(Boolean).join(' · ') + (isLive() && monState.list.length ? ' · Last 5 minutes' : '');
  const ordered = monState.list.slice();
  if ($('#healthSort').value === 'health') {
    ordered.sort((a,b) => groups.indexOf(healthGroup(a)) - groups.indexOf(healthGroup(b)));
  }
  const list = $('#monList');
  let cursor = list.querySelector('.mon-card');
  for (const m of ordered) {
    const card = monState.cards.get(m.id);
    if (!card) continue;
    if (cursor !== card) list.insertBefore(card,cursor);
    else cursor = cursor.nextElementSibling;
  }
  renderIncidents();
}
function renderIncidents() {
  const box = $('#incidentList');
  if (box.hidden) return;
  const events = [];
  let missing = 0;
  for (const m of monState.list) {
    const card = monState.cards.get(m.id);
    const series = card?._series;
    if (!series || card.seriesPeriod !== state.period) { missing++; continue; }
    let event;
    const gap = Math.max(series.step || 1, m.interval || 1);
    for (const p of series.points || []) {
      if (!p.sent) continue;
      if (p.recv >= p.sent) { event = null; continue; }
      if (!event || p.t - event.end > gap * 1.5) {
        event = {name:m.name || m.target, start:p.t, end:p.t, lost:0, sent:0};
        events.push(event);
      }
      event.end = p.t;
      event.lost += p.sent - p.recv;
      event.sent += p.sent;
    }
  }
  events.sort((a,b) => b.end - a.end);
  const lines = events.slice(0,50).map(e => {
    const span = e.end > e.start ? ' to '+isoTime(e.end)+' ('+(e.end-e.start)+' s between samples)' : '';
    return '<div><strong>'+esc(e.name)+'</strong> · '+esc(isoTime(e.start)+span)+' · '+e.lost+' of '+e.sent+' probes lost</div>';
  });
  box.innerHTML = '<strong>Probe loss in the selected period</strong> · Latest 50 groups of affected samples. Gaps and historical averages can obscure exact durations.' +
    (missing ? '<div>Waiting for history from '+missing+' monitor(s).</div>' : '') +
    (lines.join('') || '<div>No loss in available samples.</div>');
}
$('#healthSort').onchange = renderHealth;
$('#incidents').onclick = e => {
  const box = $('#incidentList');
  box.hidden = !box.hidden;
  e.currentTarget.setAttribute('aria-pressed', !box.hidden);
  e.currentTarget.textContent = box.hidden ? 'Show incidents' : 'Hide incidents';
  renderIncidents();
};
async function loadMonitors() {
  const d = await api('/api/monitors');
  monState.list = d.monitors || [];
  renderChips();
  if (state.tab !== 'monitors') return;
  const list = $('#monList');
  const seen = new Set();
  for (const m of monState.list) {
    seen.add(m.id);
    let el = monState.cards.get(m.id);
    if (!el) { el = monCard(m); monState.cards.set(m.id, el); }
    if (el.parentNode !== list) list.appendChild(el);
    fillMonCard(el, m);
  }
  for (const [id, el] of monState.cards) if (!seen.has(id)) { el.remove(); monState.cards.delete(id); }
  renderHealth();
  $('#monEmpty').hidden = monState.list.length > 0;
  const sug = d.suggest || [];
  const sugHtml = sug.length
    ? `<span class="muted">Suggested:</span>` + sug.map(s => `<button type="button" class="chip-btn" data-target="${esc(s.target)}" data-name="${esc(s.name)}"><span class="plus">+</span>${esc(s.name)}${s.name.includes(s.target) ? '' : ` <span class="mono-sm">${esc(s.target)}</span>`}</button>`).join('')
    : '';
  const box = $('#monSuggest');
  if (box._h !== sugHtml) { box.innerHTML = sugHtml; box._h = sugHtml; }
  renderMonAll(sug.length > 0);
}

// "Pause all" while anything is probing, "Resume all" once everything is paused.
function renderMonAll(hasSuggestions) {
  const total = monState.list.length;
  const running = monState.list.filter(m => m.enabled).length;
  $('#monBar').hidden = !total && !hasSuggestions;
  $('#monCount').textContent = !total ? '' : running === total ? `${total} running` : running ? `${running} of ${total} running` : 'All paused';
  const b = $('#monAll');
  b.hidden = !total;
  if (!total || b.disabled) return;
  const pause = running > 0;
  const html = (pause ? PAUSE_IC : PLAY_IC) + (pause ? 'Pause all' : 'Resume all');
  if (b._h !== html) { b.innerHTML = html; b._h = html; }
  b.dataset.on = pause ? '0' : '1';
  b.title = pause ? 'Stop probing every monitor. History is kept.' : 'Start probing every monitor again';
}

async function setAllMonitors(b) {
  const on = b.dataset.on === '1';
  b.disabled = true;
  try {
    const r = await post(`/api/monitors/enable-all?on=${on ? 1 : 0}`);
    const n = r.changed || 0;
    toast(on ? `Resumed ${n} monitor${n === 1 ? '' : 's'}` : `Paused ${n} monitor${n === 1 ? '' : 's'}. Their history is kept.`);
  } catch (err) { toast(err.message); }
  b.disabled = false;
  invalidate('monlist', 'monseries');
}

async function loadMonSeries() {
  if (state.tab !== 'monitors') return;
  await Promise.all(monState.list.map(async m => {
    const el = monState.cards.get(m.id);
    if (!el) return;
    try {
      const period = state.period;
      if (!m.enabled && el._frozen && el.seriesPeriod===period) { fillMonCard(el,m); return; }
      const series = await api(`/api/monitors/series?id=${m.id}&period=${state.period}`);
      if (period !== state.period) return;
      el._frozen = !m.enabled;
      el._series = series;
      el.seriesPeriod = period;
    } catch { el.seriesPeriod = null; return; }
    fillMonCard(el, m);
    drawMonChart($('.mon-chart', el), el._series, $('.mon-readout', el));
  }));
  renderIncidents();
}

function renderChips() {
  const chips = monState.list.filter(m => m.enabled).slice(0, 4);
  const html = chips.map(m => {
    const v = m.last >= 0 ? `${fmtMs(m.last)} ms` : m.sent ? 'lost' : '…';
    const detail = monitorStatus(m) + (m.sent && (!m.loss || (m.health === 'bad' && m.last < 0)) ? ' · ' + m.loss.toFixed(1) + '% loss (5 min)' : '');
    return `<button type="button" class="mon-chip ${m.health}" data-mon="${m.id}" title="${esc(m.target)} · ${esc(detail)}"><i></i><span class="n">${esc(m.name)}</span><b>${v}</b></button>`;
  }).join('');
  const box = $('#monChips');
  if (box._h !== html) { box.innerHTML = html; box._h = html; }
}

function initMonitorsUI() {
  initSeg($('#monMethod'), v => {
    monState.method = v;
    setSeg($('#monMethod'), v);
    $('#monPortField').hidden = v !== 'tcp';
  });
  setSeg($('#monMethod'), 'icmp');
  initSeg($('#monInterval'), v => { monState.interval = v; setSeg($('#monInterval'), v); });
  setSeg($('#monInterval'), monState.interval);
  const submit = async () => {
    const body = {
      target: $('#monTarget').value.trim(),
      name: $('#monName').value.trim(),
      method: monState.method,
      port: monState.method === 'tcp' ? parseInt($('#monPort').value, 10) || 0 : 0,
      interval: parseInt(monState.interval, 10) || 2,
    };
    if (!body.target) { toast('Enter an IP address or hostname'); $('#monTarget').focus(); return; }
    if (await addMonitor(body)) { $('#monTarget').value = ''; $('#monName').value = ''; }
  };
  $('#monAdd').addEventListener('click', submit);
  for (const id of ['#monTarget', '#monName', '#monPort']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
  $('#monSuggest').addEventListener('click', e => {
    const b = e.target.closest('button[data-target]');
    if (b) addMonitor({ target: b.dataset.target, name: b.dataset.name, method: 'icmp', interval: 2 });
  });
  $('#monChips').addEventListener('click', e => { if (e.target.closest('.mon-chip')) setTab('monitors'); });
  $('#monAll').addEventListener('click', e => setAllMonitors(e.currentTarget));
}

// ---------------------------------------------------------------- tools tab
// MTR, traceroute, ping and TCP checks to any address, not only ones in the
// tables. Reuses the IP panel, with the diagnostics card near the top.

const TOOL_SKELETON = `
  <div class="xgrid">
    <div class="xtop" data-sec="head"></div>
    <div class="xkpis" data-sec="stats"></div>
    <div class="xdiag"></div>
    <div class="xcol" data-sec="facts"></div>
    <div class="xcol"><div class="xtitle">Applications talking to this IP</div><div data-sec="apps"></div></div>
  </div>`;
const toolState = { target: null, ip: '', port: 0, seq: 0 };

function renderToolRecent() {
  const list = saved.get('toolRecent', []);
  const box = $('#toolRecent');
  box.hidden = !list.length;
  const html = list.length
    ? `<div class="mon-suggest"><span class="muted">Recent:</span>${list.map(q => `<button type="button" class="chip-btn mono-chip" data-tool-q="${esc(q)}">${esc(q)}</button>`).join('')}</div><button type="button" class="btn sm" data-tool-clear>Clear</button>`
    : '';
  if (box._h !== html) { box.innerHTML = html; box._h = html; }
}
function rememberTool(q) {
  const list = saved.get('toolRecent', []).filter(x => x !== q);
  list.unshift(q);
  saved.set('toolRecent', list.slice(0, 8));
  renderToolRecent();
}

// Resolve what was typed, open the panel for it and start the last-used test.
async function runTool(q, opts = {}) {
  q = (q || '').trim();
  if (!q) { toast('Enter an IP address or hostname'); $('#toolTarget').focus(); return; }
  const kind = opts.kind || kitView || 'mtr';
  if (kind !== kitView) showToolkit(kind);
  const targets = kind === 'ping' ? [...new Set(q.split(/[,\s]+/).filter(Boolean))] : [q];
  if (targets.length > 3) { toast('Enter up to three ping destinations'); return; }
  const portField = $('#toolPort');
  if (kind === 'tcp' && !opts.port && !portField.reportValidity()) return;
  clearToolBatch();
  const seq = ++toolState.seq;
  if (targets.length > 1) { await runToolBatch(targets, seq); return; }
  const go = $('#toolGo');
  go.disabled = true;
  let t;
  try {
    t = await api('/api/resolve?q=' + encodeURIComponent(q));
  } catch (e) {
    if (seq === toolState.seq) toast(e.message);
    return;
  } finally {
    if (seq === toolState.seq) go.disabled = false;
  }
  if (seq !== toolState.seq) return;
  rememberTool(q);
  toolState.target = t;
  toolState.port = kind === 'tcp' ? opts.port || t.port || portField.valueAsNumber : 0;
  if (kind === 'tcp') portField.value = String(toolState.port);
  await openToolIP(t.addrs[0], toolState.port, true);
}

function clearToolBatch() {
  const batch = $('#toolBatch');
  for (const el of batch.querySelectorAll('.xdiag')) el._diag?.stop(true);
  batch.replaceChildren();
  batch.hidden = true;
}
async function runToolBatch(targets, seq) {
  const batch = $('#toolBatch');
  const panel = $('#toolPanel');
  panel._diag?.stop(true);
  panel.hidden = true;
  $('#toolEmpty').hidden = $('#toolResolved').hidden = true;
  const count = Number($('#toolSamples').value);
  batch.hidden = false;
  await Promise.all(targets.map(async target => {
    const group = document.createElement('section');
    const title = document.createElement('h3');
    title.textContent = target;
    const result = document.createElement('div');
    result.className = 'xdiag';
    group.append(title,result);
    batch.append(group);
    try {
      const {addrs} = await api('/api/resolve?q='+encodeURIComponent(target));
      if (seq !== toolState.seq) return;
      rememberTool(target);
      result._diag = new Diag(result,addrs[0],0,{kind:'ping',count});
      result._diag.start();
    } catch (err) { if (seq === toolState.seq) result.textContent = err.message; }
  }));
}

function renderToolResolved() {
  const t = toolState.target, box = $('#toolResolved');
  if (!t || !t.host) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = `<span class="mono">${esc(t.host)}</span><span class="muted">resolves to</span>`
    + t.addrs.map(a => `<button type="button" class="chip-btn${a === toolState.ip ? ' on' : ''}" data-tool-ip="${esc(a)}" aria-pressed="${a === toolState.ip}">${esc(a)}</button>`).join('')
    + (t.addrs.length > 1 ? '<span class="muted">Click another address to test it instead.</span>' : '');
}

async function openToolIP(ip, port, autostart) {
  const panel = $('#toolPanel');
  if (panel._diag) panel._diag.stop(true);
  const seq = toolState.seq;
  toolState.ip = ip;
  renderToolResolved();
  let d;
  try {
    d = await api(`/api/ip?period=${state.period}&ip=${encodeURIComponent(ip)}`);
  } catch (e) { toast('Could not load details: ' + e.message); return; }
  if (toolState.ip !== ip || seq !== toolState.seq) return;
  if (panel._diag) panel._diag.stop(true);
  $('#toolEmpty').hidden = true;
  panel.hidden = false;
  panel.innerHTML = TOOL_SKELETON;
  panel._built = true;
  const out = (d.apps || []).find(a => a.dir === 'out');
  panel._diag = new Diag($('.xdiag', panel), d.ip, port || (out ? out.port : 443), {kind:kitView, count:kitView === 'trace' ? 0 : Number($('#toolSamples').value)});
  panel._diag.query = $('#toolTarget').value.trim();
  fillToolPanel(d);
  panel.querySelectorAll('.seg').forEach(seg => { placeThumb(seg); setTimeout(() => { placeThumb(seg); seg.classList.add('ready'); }, 60); });
  if (autostart) panel._diag.start();
}

function updateToolReading(diag) {
  const reading = $('#toolReading');
  if (!reading || $('#toolPanel')._diag !== diag || !diag?.data) return;
  const d = diag.data, last = d.hops ? d.hops.at(-1) : d;
  const count = d.hops ? d.hops.length + ' hops' : d.recv + (d.recv === 1 ? ' reply' : ' replies');
  const parts = [count];
  if (last?.recv) parts.push('Avg RTT ' + fmtMs(last.avg) + ' ms');
  if (last?.sent) parts.push('Loss ' + last.loss.toFixed(1) + '%');
  reading.textContent = parts.join('   ·   ');
  if (kitLabels[kitView] && diag.query === $('#toolTarget').value.trim()) {
    $('#toolGo').textContent = diag.running ? kitLabels[kitView][0] : 'Run again';
  }
}

function fillToolPanel(d) {
  const panel = $('#toolPanel');
  const out = renderIP(d);
  const address = toolState.port ? (d.ip.includes(':') ? '['+d.ip+']' : d.ip) + ':' + toolState.port : d.ip;
  out.sections.head = `<strong>${esc(address)}${copyBtn(d.ip,'Copy IP address')}</strong>
    <span class="muted">${d.asn ? 'AS'+esc(d.asn)+' · '+esc(d.asOrg) : ''}</span>
    <span id="toolReading"></span><button class="btn sm" data-copy-details>${ICON_COPY}<span>Copy details</span></button>`;
  const seen = d.total > 0 || d.rateIn > 0 || d.rateOut > 0 || (d.apps || []).length > 0;
  if (!seen) {
    out.sections.stats = '';
    out.sections.apps = `<span class="muted">No traffic between this PC and ${esc(d.ip)} in the selected period.</span>`;
  }
  for (const [name, html] of Object.entries(out.sections)) {
    const el = panel.querySelector(`[data-sec="${name}"]`);
    if (el && el._h !== html) { el.innerHTML = html; el._h = html; }
  }
  $('[data-sec="stats"]', panel).hidden = !seen;
  panel._text = out.text;
  updateToolReading(panel._diag);
}

async function refreshTool() {
  const ip = toolState.ip, panel = $('#toolPanel');
  if (!ip || panel.hidden || selectionIn(panel)) return;
  const d = await api(`/api/ip?period=${state.period}&ip=${encodeURIComponent(ip)}`);
  if (toolState.ip === ip) fillToolPanel(d); // reverse DNS arrives a moment after the first look
}

// Open the Tools tab on an address and start a test there.
function testTarget(q, kind, port) {
  setTab('tools');
  $('#toolTarget').value = q;
  requestAnimationFrame(() => runTool(q, { kind, port }));
}

function initToolsUI() {
  renderToolRecent();
  $('#toolForm').addEventListener('input', () => {
    if (kitLabels[kitView]) $('#toolGo').textContent = kitLabels[kitView][0];
  });
  $('#toolForm').addEventListener('submit', e => { e.preventDefault(); runTool($('#toolTarget').value, {kind:kitView}); });
  $('#toolRecent').addEventListener('click', e => {
    const b = e.target.closest('[data-tool-q]');
    if (b) { $('#toolTarget').value = b.dataset.toolQ; runTool(b.dataset.toolQ, {kind:kitView}); return; }
    if (e.target.closest('[data-tool-clear]')) { saved.set('toolRecent', []); renderToolRecent(); }
  });
  $('#toolResolved').addEventListener('click', e => {
    const b = e.target.closest('[data-tool-ip]');
    if (b && b.dataset.toolIp !== toolState.ip) openToolIP(b.dataset.toolIp, toolState.port, true);
  });
}

// ---------------------------------------------------------------- traffic colours
// Download / upload colours for Settings → Appearance (download first). Each
// pair is graded like a film look (blockbuster blue/orange, phosphor green,
// neon-noir cyan/magenta, frost…) but named by its colours. Derived in OKLCH.
//   line: [light, dark] for lines, dots and fills: vivid, 3:1 or more on white
//         except gold (2.6:1; a 3:1 yellow turns brown).
//   ink:  light-mode shade for small text, 4.5:1 or more on white (dark mode
//         uses the line colour, which already passes).
// "Custom" takes two exact colours, used as-is everywhere in both modes.
const TRAFFIC_COLOURS = {
  blue: { line: ['#0c7cf4', '#43afff'], ink: '#006cd8' },
  orange: { line: ['#f45100', '#ff9c28'], ink: '#c43d00' },
  phosphor: { line: ['#00a82d', '#58fa6a'], ink: '#097f23' },
  gold: { line: ['#c89a00', '#ffdc20'], ink: '#976c00' },
  emerald: { line: ['#00a263', '#30de97'], ink: '#007c4b' },
  crimson: { line: ['#e20c35', '#ff3b4d'], ink: '#c5002b' },
  signal: { line: ['#2b62ef', '#5492ff'], ink: '#1d52de' },
  cyan: { line: ['#00a0ba', '#00f0ff'], ink: '#007e96' },
  magenta: { line: ['#d900c0', '#ff2ce3'], ink: '#bc00a6' },
  acid: { line: ['#6ba300', '#bafa35'], ink: '#4e7b00' },
  violet: { line: ['#8c34e9', '#b77bff'], ink: '#7b2bcf' },
  deep: { line: ['#1f5ed9', '#4886fe'], ink: '#1251cc' },
  ice: { line: ['#4c9cba', '#c4f0ff'], ink: '#346b84' },
  purple: { line: ['#6a43c4', '#b99cff'] },
  teal: { line: ['#00a598', '#41dfcf'] },
  lavender: { line: ['#9477dd', '#cebfff'] },
};
// A preset is a whole data palette: download and upload (a, b), plus the two
// System-tab colours: s3 for memory and kernel time, s4 for TCP retransmits.
// CPU follows download and disk follows upload.
const preset = (id, name, a, b, s3, s4) => {
  const [x, y] = [TRAFFIC_COLOURS[a], TRAFFIC_COLOURS[b]];
  return { id, name, rx: x.line, tx: y.line, ink: [x.ink, y.ink], s3: TRAFFIC_COLOURS[s3].line, s4: TRAFFIC_COLOURS[s4].line };
};
const PALETTES = [
  preset('frost', 'Blue & ice', 'deep', 'ice', 'lavender', 'cyan'),
  preset('greenyellow', 'Green & yellow', 'phosphor', 'gold', 'cyan', 'orange'),
  preset('greenred', 'Green & red', 'emerald', 'crimson', 'gold', 'signal'),
  preset('bluered', 'Blue & red', 'signal', 'crimson', 'violet', 'gold'),
  preset('neon', 'Cyan & magenta', 'cyan', 'magenta', 'gold', 'violet'),
  preset('acid', 'Lime & purple', 'acid', 'violet', 'cyan', 'magenta'),
  preset('classic', 'Blue & orange', 'blue', 'orange', 'purple', 'teal'),
];
const HEX = /^#?([0-9a-f]{6})$/i;
function customPalette() {
  const ok = (v, d) => (HEX.test(v || '') ? '#' + HEX.exec(v)[1].toLowerCase() : d);
  const rx = ok(saved.get('customRx', ''), '#43afff'), tx = ok(saved.get('customTx', ''), '#ff9c28');
  // The System-tab colours keep the Blue & orange palette's purple and teal.
  return { id: 'custom', name: 'Custom', rx: [rx, rx], tx: [tx, tx], ink: [rx, tx], s3: TRAFFIC_COLOURS.purple.line, s4: TRAFFIC_COLOURS.teal.line };
}
const allPalettes = () => [...PALETTES, customPalette()];
const pair = c => (c[0] === c[1] ? c[0] : `light-dark(${c[0]}, ${c[1]})`);
function applyPalette(id) {
  const p = allPalettes().find(x => x.id === id) || PALETTES[0];
  state.palette = p.id;
  const st = document.documentElement.style;
  const vars = ['--rx', '--tx', '--rx-ink', '--tx-ink', '--s3', '--s4'];
  if (p.id === PALETTES[0].id) { vars.forEach(v => st.removeProperty(v)); return; } // the stylesheet's own values
  st.setProperty('--rx', pair(p.rx));
  st.setProperty('--tx', pair(p.tx));
  st.setProperty('--rx-ink', pair([p.ink[0], p.rx[1]]));
  st.setProperty('--tx-ink', pair([p.ink[1], p.tx[1]]));
  st.setProperty('--s3', pair(p.s3));
  st.setProperty('--s4', pair(p.s4));
}
// WCAG contrast of a hex colour against a hex background.
function contrast(a, b) {
  const lum = h => {
    const c = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
function setGlow(on) {
  state.glow = on;
  document.documentElement.classList.toggle('no-glow', !on);
}
// Canvas charts read the colours when they draw, so redraw them after a change.
function redrawCharts() {
  mainChart.draw(); redrawRouteGlobes();
  appChart.draw();
  sysChart.draw();
  if (sysState.data && sysState.data.ready) renderSysTiles(sysState.data);
  invalidate('monseries');
}
// A mini traffic chart: download area and line behind, upload in front.
const PAL_A = 'M0 20 C 12 20, 16 5, 30 8 S 50 21, 64 12 S 86 3, 100 6';
const PAL_B = 'M0 31 C 16 31, 22 22, 38 25 S 66 31, 78 23 S 92 24, 100 21';
const PAL_PREVIEW = `<svg viewBox="0 0 100 38" preserveAspectRatio="none" aria-hidden="true">
  <path class="fa" d="${PAL_A} L100 38 L0 38 Z"/><path class="a" vector-effect="non-scaling-stroke" d="${PAL_A}"/>
  <path class="fb" d="${PAL_B} L100 38 L0 38 Z"/><path class="b" vector-effect="non-scaling-stroke" d="${PAL_B}"/></svg>`;
function renderPalettes() {
  $('#paletteGrid').innerHTML = allPalettes().map(p => `<button type="button" role="radio" class="pal" data-pal="${p.id}" aria-checked="${p.id === state.palette}" style="--a: ${pair(p.rx)}; --b: ${pair(p.tx)}; --c: ${pair(p.s3)}; --d: ${pair(p.s4)}">
      ${PAL_PREVIEW}<span class="pal-foot"><span class="pal-name">${esc(p.name)}</span><span class="pal-dots" title="Download, upload, memory, TCP"><i></i><i></i><i></i><i></i></span></span></button>`).join('');
  const c = customPalette();
  $('#pcRx').value = $('#pcRxHex').value = c.rx[0];
  $('#pcTx').value = $('#pcTxHex').value = c.tx[0];
  $('#palCustom').hidden = state.palette !== 'custom';
  customNote();
  $('#glowToggle').checked = state.glow !== false;
}
// Inline hint when a custom colour would be hard to read as text.
function customNote() {
  const c = customPalette(), bad = [];
  for (const [label, hex] of [['Download', c.rx[0]], ['Upload', c.tx[0]]]) {
    const light = contrast(hex, '#ffffff') < 4.5, dark = contrast(hex, '#17181c') < 4.5;
    if (light || dark) bad.push(`${label} may be hard to read in ${light && dark ? 'both modes' : light ? 'light mode' : 'dark mode'}`);
  }
  $('#pcNote').textContent = bad.join(' · ');
}
let paletteRedraw = 0;
function choosePalette(id) {
  applyPalette(id);
  saved.set('palette', state.palette);
  $$('#paletteGrid [data-pal]').forEach(x => x.setAttribute('aria-checked', String(x.dataset.pal === state.palette)));
  $('#palCustom').hidden = state.palette !== 'custom';
  cancelAnimationFrame(paletteRedraw); // a colour picker fires many times while dragging
  paletteRedraw = requestAnimationFrame(redrawCharts);
}
$('#paletteGrid').addEventListener('click', e => {
  const b = e.target.closest('[data-pal]');
  if (b) choosePalette(b.dataset.pal);
});
// Custom colours: the swatch opens the system colour picker; the field takes a hex code.
function setCustom(which, value, from) {
  const m = HEX.exec(value.trim());
  if (!m) return false;
  const hex = '#' + m[1].toLowerCase();
  saved.set(which === 'rx' ? 'customRx' : 'customTx', hex);
  const pick = which === 'rx' ? $('#pcRx') : $('#pcTx'), field = which === 'rx' ? $('#pcRxHex') : $('#pcTxHex');
  if (from !== pick) pick.value = hex;
  if (from !== field) field.value = hex;
  const card = $('#paletteGrid [data-pal="custom"]');
  if (card) card.style.setProperty(which === 'rx' ? '--a' : '--b', hex);
  customNote();
  choosePalette('custom');
  return true;
}
for (const which of ['rx', 'tx']) {
  const pick = which === 'rx' ? $('#pcRx') : $('#pcTx'), field = which === 'rx' ? $('#pcRxHex') : $('#pcTxHex');
  pick.addEventListener('input', () => setCustom(which, pick.value, pick));
  field.addEventListener('input', () => field.classList.toggle('bad', !setCustom(which, field.value, field) && field.value.trim().length >= 6));
  field.addEventListener('blur', () => { field.value = customPalette()[which][0]; field.classList.remove('bad'); });
}
$('#glowToggle').addEventListener('change', e => {
  setGlow(e.target.checked);
  saved.set('glow', state.glow);
  redrawCharts();
});

// ---------------------------------------------------------------- inspector
// One right-hand panel shared by Remote IPs, Networks and Peering. A table in
// sheet mode hands it a filled panel; the table stays usable on the left.
const inspector = {
  owner: null,
  clearTimer: 0,
  show(table, panel) {
    if (this.owner && this.owner !== table) { const o = this.owner; this.owner = null; o.collapse(); }
    if (table === tables.asns) closeRouteSheet();
    this.owner = table;
    clearTimeout(this.clearTimer);
    const body = $('#inspBody');
    const old = body.firstElementChild;
    if (old && old !== panel && old._diag) old._diag.stop(true);
    body.replaceChildren(panel);
    body.scrollTop = 0;
    const sheet = $('#inspector');
    placeSheet();
    sheet.classList.add('open');
    sheet.setAttribute('aria-hidden', 'false');
    panel.querySelectorAll('.seg').forEach(seg => { placeThumb(seg); setTimeout(() => { placeThumb(seg); seg.classList.add('ready'); }, 60); });
  },
  close(table) {
    if (table && this.owner !== table) return;
    this.owner = null;
    const body = $('#inspBody');
    const p = body.firstElementChild;
    if (p && p._diag) p._diag.stop(true);
    const sheet = $('#inspector');
    sheet.classList.remove('open');
    sheet.setAttribute('aria-hidden', 'true');
    // empty it once it has slid away, so the content doesn't vanish mid-slide
    clearTimeout(this.clearTimer);
    this.clearTimer = setTimeout(() => { if (!this.owner) body.replaceChildren(); }, 320);
  },
};
$('#inspClose').addEventListener('click', () => (inspector.owner ? inspector.owner.collapse() : inspector.close()));

// Light dismiss: a click anywhere outside an open side panel closes it.
// Exceptions: the table that owns the panel (its rows switch or close it, its
// headers re-sort), the top toolbar (period, units and theme change what the panel
// shows), and anything layered above (dialogs, toasts, the tour).
document.addEventListener('click', e => {
  const t = e.target;
  if (!(t instanceof Element) || !t.isConnected) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return; // the click ended a text selection
  if (t.closest('.chrome, dialog, .toast, #tour, .table-pause')) return;
  // rows switch the panel, headers re-sort it: both keep it open
  const ownRow = table => table.el.contains(t);
  if (inspector.owner && !t.closest('#inspector') && !ownRow(inspector.owner)) inspector.owner.collapse();
  if (state.app && $('#detail').classList.contains('open') && !t.closest('#detail') && !ownRow(tables.apps)) closeApp();
  if ($('#routeSheet').classList.contains('open') && !t.closest('#routeSheet, #routeOpen')) closeRouteSheet();
});

// ---------------------------------------------------------------- help

let helpLock = '', helpLockTimer;
function openHelp(topic) {
  const d = $('#help');
  const s = state.status;
  if (s) {
    $('#helpVersion').textContent = `version ${s.version} · ${s.os}/${s.arch}`;
    if (s.copyright) $('#helpCopy').textContent = s.copyright;
  }
  if (!d.open) d.showModal();
  if (!topic) topic = {tools:'tools',ips:'numbers',system:'views',apps:'views',asns:'views',peering:'views',monitors:'views'}[state.tab];
  if (topic) showHelpTopic(topic, false);
  else helpSpy();
}
function showHelpTopic(id, smooth = true) {
  const sec = $('#help-' + id);
  if (!sec) return;
  // Keep the clicked topic highlighted until the scroll settles, even when
  // a short last topic can't reach the top of the pane.
  const box = $('#helpContent');
  const unlock = () => { helpLock = ''; clearTimeout(helpLockTimer); };
  helpLock = id;
  clearTimeout(helpLockTimer);
  helpLockTimer = setTimeout(unlock, 1500);
  box.addEventListener('scrollend', unlock, { once: true });
  const top = Math.min(sec.offsetTop - 4, box.scrollHeight - box.clientHeight);
  if (Math.abs(box.scrollTop - top) < 1) unlock();
  else box.scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' });
  markHelpNav(id);
}
function markHelpNav(cur) {
  $$('#helpNav [data-help]').forEach(b => b.setAttribute('aria-current', String(b.dataset.help === cur)));
}
// Highlight the topic being read.
function helpSpy() {
  if (helpLock) return;
  const box = $('#helpContent');
  let cur = 'start';
  for (const s of $$('section', box)) if (s.offsetTop <= box.scrollTop + box.clientHeight / 4) cur = s.id.slice(5);
  if (box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 2) cur = $$('section', box).pop().id.slice(5);
  markHelpNav(cur);
}

// ---------------------------------------------------------------- guided tour
// Shown once on first launch; replay it from Help. Each step dims the page
// around one element and explains it.

const TOUR = [
  { title: 'Welcome to Packet Trail', text: 'A quick look at the main screens. It takes under a minute, and you can replay it from Help at any time.' },
  { el: '#status', title: 'Capture status', text: 'Green means full capture with byte counts. If it says “Connections only”, click Restart as administrator to see how much data each app moves.' },
  { el: '.hero', title: 'Traffic for the whole PC', text: 'Download and upload speed right now, with a live chart: hover it for exact values. Use Live, or 1H to All at the top right, to look back through history. Every table follows that choice.' },
  { tab: 'apps', el: ['#tabSeg', '#tab-apps .panel'], title: 'Applications', text: 'Every app with traffic. Click one to open its details on the right, with every address it talked to. Click a column header to sort.' },
  { tab: 'ips', el: ['#tabSeg', '#tab-ips .panel'], title: 'Remote IPs', text: 'Every address this PC talked to, with location, network and path quality. Click a row to open its details on the right, where you can run MTR, traceroute or ping.' },
  { tab: 'tools', el: ['#tabSeg', '#tab-tools .panel'], title: 'Test any address', text: 'Type any IP or hostname and press Enter to run MTR, traceroute, ping or a TCP check. Click Monitor on a result to keep testing it in the background.' },
  { tab: 'system', el: ['#tabSeg', '#tab-system'], title: 'Rule the PC in or out', text: 'CPU, memory, disks and network adapters, with a list of things worth checking when the network seems slow.' },
  { el: '#helpBtn', title: 'Help is always here', text: 'What every column means, keyboard shortcuts and troubleshooting. Press F1 at any time, and replay this tour from Help.' },
];
const tour = { i: -1, prevTab: null, prevFocus: null };

function startTour() {
  for (const d of $$('dialog[open]')) d.close();
  if (state.app) closeApp();
  tour.prevTab = state.tab;
  tour.prevFocus = document.activeElement;
  tour.i = -1;
  const root = $('#tour');
  root.classList.add('placing');
  root.hidden = false;
  document.addEventListener('keydown', tourKeys, true);
  window.addEventListener('resize', placeTour);
  showTourStep(0);
  root.getBoundingClientRect(); // commit the first position without animating to it
  requestAnimationFrame(() => root.classList.remove('placing'));
}
function endTour() {
  if (tour.i < 0) return;
  tour.i = -1;
  saved.set('tourSeen', true);
  $('#tour').hidden = true;
  document.removeEventListener('keydown', tourKeys, true);
  window.removeEventListener('resize', placeTour);
  if (tour.prevTab && state.tab !== tour.prevTab) setTab(tour.prevTab);
  if (tour.prevFocus && tour.prevFocus.isConnected && tour.prevFocus.focus) tour.prevFocus.focus({ preventScroll: true });
}
function showTourStep(i) {
  if (i < 0) return;
  const st = TOUR[i];
  if (!st) { endTour(); return; }
  const first = tour.i < 0;
  tour.i = i;
  if (st.tab && state.tab !== st.tab) setTab(st.tab);
  const card = $('#tourCard');
  const fill = () => {
    if (tour.i !== i) return;
    $('#tourStep').textContent = `${i + 1} of ${TOUR.length}`;
    $('#tourTitle').textContent = st.title;
    $('#tourText').textContent = st.text;
    $('#tourBack').hidden = i === 0;
    $('#tourSkip').hidden = i === TOUR.length - 1;
    $('#tourNext').textContent = i === 0 ? 'Start tour' : i === TOUR.length - 1 ? 'Done' : 'Next';
    placeTour();
    card.classList.remove('swap');
    $('#tourNext').focus({ preventScroll: true });
  };
  if (first) { fill(); return; }
  card.classList.add('swap'); // fade the old text out, move, fade the new text in
  setTimeout(fill, 110);
}
function placeTour() {
  const st = TOUR[tour.i];
  if (!st) return;
  const spot = $('#tourSpot'), card = $('#tourCard');
  const vw = innerWidth, vh = innerHeight, pad = 6, gap = 14, m = 12;
  const cw = card.offsetWidth, ch = card.offsetHeight;
  // A step can light up several elements (a tab plus its panel): use their union.
  const rects = [].concat(st.el || []).map(s => $(s)).filter(Boolean).map(e => e.getBoundingClientRect()).filter(b => b.width);
  const r = rects.length ? {
    left: Math.min(...rects.map(b => b.left)), top: Math.min(...rects.map(b => b.top)),
    right: Math.max(...rects.map(b => b.right)), bottom: Math.max(...rects.map(b => b.bottom)), width: 1,
  } : null;
  let x, y;
  if (!r || !r.width) {
    spot.classList.add('none');
    spot.style.width = spot.style.height = '0px';
    spot.style.transform = `translate(${Math.round(vw / 2)}px, ${Math.round(vh / 2)}px)`;
    x = (vw - cw) / 2;
    y = (vh - ch) / 2;
  } else {
    spot.classList.remove('none');
    const sx = Math.max(m / 2, r.left - pad), sy = Math.max(m / 2, r.top - pad);
    const sw = Math.min(vw - m / 2, r.right + pad) - sx, sh = Math.min(vh - m / 2, r.bottom + pad) - sy;
    spot.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy)}px)`;
    spot.style.width = Math.round(sw) + 'px';
    spot.style.height = Math.round(sh) + 'px';
    // Below the target, else above, right, left; big panels get it inside their top corner.
    if (sy + sh + gap + ch <= vh - m) { x = r.left; y = sy + sh + gap; }
    else if (sy - gap - ch >= m) { x = r.left; y = sy - gap - ch; }
    else if (sx + sw + gap + cw <= vw - m) { x = sx + sw + gap; y = r.top; }
    else if (sx - gap - cw >= m) { x = sx - gap - cw; y = r.top; }
    else { x = sx + sw - cw - 20; y = sy + 20; }
  }
  x = Math.min(Math.max(m, x), vw - cw - m);
  y = Math.min(Math.max(m, y), vh - ch - m);
  card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}
function tourKeys(e) {
  const k = e.key;
  if (k === 'Escape') endTour();
  else if (k === 'ArrowRight') showTourStep(tour.i + 1);
  else if (k === 'ArrowLeft') showTourStep(tour.i - 1);
  else if (k === 'Tab') {
    // keep focus inside the card
    const btns = $$('#tourCard button').filter(b => !b.hidden);
    const at = btns.indexOf(document.activeElement);
    btns[(at + (e.shiftKey ? -1 : 1) + btns.length) % btns.length].focus();
  } else if (k !== 'Enter' && k !== ' ' && k !== 'F1') return;
  if (k === 'Enter' || k === ' ') { if (!$('#tourCard').contains(document.activeElement)) { e.preventDefault(); $('#tourNext').click(); } e.stopPropagation(); return; }
  e.preventDefault();
  e.stopPropagation();
}

function initHelp() {
  $('#helpBtn').addEventListener('click', () => openHelp());
  $('#helpClose').addEventListener('click', () => $('#help').close());
  // Light dismiss for every dialog (Settings, Help): a click on the dimmed
  // backdrop closes it. The press must start outside the dialog's box too, so
  // dragging a text selection out of it, or using its scrollbar, doesn't.
  for (const d of $$('dialog')) {
    const outside = e => {
      const r = d.getBoundingClientRect();
      return e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
    };
    let pressedOutside = false;
    d.addEventListener('pointerdown', e => { pressedOutside = outside(e); });
    d.addEventListener('click', e => {
      if (pressedOutside && outside(e)) d.close();
      pressedOutside = false;
    });
  }
  $('#helpNav').addEventListener('click', e => { const b = e.target.closest('[data-help]'); if (b) showHelpTopic(b.dataset.help); });
  $('#helpContent').addEventListener('scroll', helpSpy, { passive: true });
  $('#tourStart').addEventListener('click', startTour);
  $('#tourNext').addEventListener('click', () => showTourStep(tour.i + 1));
  $('#tourBack').addEventListener('click', () => showTourStep(tour.i - 1));
  $('#tourSkip').addEventListener('click', endTour);
}
// First launch: start the tour once the dashboard has its first data.
function maybeStartTour() {
  if (state.tourChecked) return;
  state.tourChecked = true;
  // ?notour skips it (used for screenshots)
  if (saved.get('tourSeen', false) || new URLSearchParams(location.search).has('notour')) return;
  setTimeout(() => { if (!$$('dialog[open]').length && tour.i < 0) startTour(); }, 900);
}

// ---------------------------------------------------------------- system monitor

const sysState = { data: null, alert: '' };
const KIND_LABEL = { ethernet: 'Ethernet', wifi: 'Wi-Fi', cellular: 'Cellular', vpn: 'VPN', virtual: 'Virtual', other: 'Other' };
const lvlOf = (v, warn, bad) => (v >= bad ? 'bad' : v >= warn ? 'warn' : '');
function fmtPct(v, d = 0) {
  if (v === undefined || v === null || v < 0) return '–';
  const floor = Math.pow(10, -d);
  return (v > 0 && v < floor ? '<' + floor : v.toFixed(d)) + '%';
}
function fmtPerSec(v) {
  if (!v || v < 0.05) return '0/s';
  return (v >= 100 ? Math.round(v).toLocaleString() : v >= 10 ? v.toFixed(0) : v.toFixed(1)) + '/s';
}
function fmtLink(bps) {
  if (!bps) return '–';
  if (bps >= 1e9) { const g = bps / 1e9; return (Number.isInteger(g) ? g : g.toFixed(1)) + ' Gbit/s'; }
  return Math.round(bps / 1e6) + ' Mbit/s';
}
function fmtUptime(s) {
  if (!s) return '';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}
const fmtDiskRate = v => (v > 0 ? fmtBytes(v) + '/s' : '0 B/s');
function meter(pct, cls) {
  return `<span class="meter ${cls || ''}"><i style="transform:scaleX(${(Math.max(0, Math.min(100, pct)) / 100).toFixed(3)})"></i></span>`;
}
function cntHtml(recent, total, warn, bad) {
  if (!recent && !total) return '<span class="dim">0</span>';
  return `<span class="q ${recent ? lvlOf(recent, warn, bad) || 'warn' : ''}">${recent.toLocaleString()}</span><span class="dim"> / ${total.toLocaleString()}</span>`;
}
function utilHtml(r) {
  if (!r.up || r.rxUtil < 0) return '<span class="dim">–</span>';
  const u = Math.max(r.rxUtil, r.txUtil);
  return `<span class="meter-cell">${meter(u, lvlOf(u, 70, 85))}<span>${fmtPct(u, u < 10 ? 1 : 0)}</span></span>`;
}
const closedSections = new Set();
const openProcessGroups = new Set();
function processDisplayRows(processes, allProcesses = processes) {
  const appKeys = new Set(allProcesses.filter(p => p.desktopApp).map(p => p.path || p.name));
  const buckets = new Map();
  for (const proc of processes) {
    const key = proc.path || proc.name;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(proc);
  }
  const groups = [];
  for (const [key, members] of buckets) {
    if (members.length === 1) { groups.push(members[0]); continue; }
    const total = { ...members[0], groupKey: key, pid: '', members };
    for (const field of ['cpu','mem','io','netIn','netOut','threads','handles']) {
      total[field] = members.some(p => p[field] < 0) ? -1 : members.reduce((sum,p) => sum + (p[field] || 0), 0);
    }
    groups.push(total);
  }
  // Processes were already filtered. Sort summaries using their totals.
  const result = [];
  const sorted = tables.procs.sorted(groups);
  for (const isApp of [true, false]) {
    const section = sorted.filter(row => appKeys.has(row.path || row.name) === isApp);
    if (!section.length) continue;
    const name = isApp ? 'Apps' : 'Background processes';
    const cpu = section.reduce((sum,r) => sum + r.cpu, 0);
    const mem = section.reduce((sum,r) => sum + r.mem, 0);
    result.push({section: name, count: section.length, cpu, mem, filtered: processes.length !== allProcesses.length});
    if (closedSections.has(name)) continue;
    for (const row of section) {
      result.push(row);
      if (row.members && openProcessGroups.has(row.groupKey)) {
        for (const child of row.members) result.push({...child, child: true});
      }
    }
  }
  return result;
}

function procCell(r) {
  const key = r.app || r.members?.find(member => member.app)?.app;
  const cell = key ? appCell(key, r.name) : `<span class="appcell"><span class="appicon"><span class="mono" style="${toneOf(r.name)}">${esc(initials(r.name))}</span></span><span class="nm">${esc(r.name)}</span></span>`;
  const more = `<button type="button" class="proc-more" title="Process actions" aria-label="Actions for ${esc(r.name)}"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor"><circle cx="3.5" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="12.5" cy="8" r="1.4"/></svg></button>`;
  if (r.members) {
    const open = openProcessGroups.has(r.groupKey);
    return `<button type="button" class="proc-toggle" aria-expanded="${open}">${cell} (${r.members.length})</button>${more}`;
  }
  return (r.child ? `<span class="proc-child">${cell}</span>` : cell) + more;
}

tables.ifaces = new Table('ifaces', [
  { key: 'order', label: 'Order', hidden: true, csv: false },
  { key: 'name', label: 'Adapter', cls: 'trunc strong', html: r => `<span class="ifcell"><i class="ifdot ${r.up ? 'up' : ''}" title="${r.up ? 'Connected' : 'Disconnected'}"></i>${esc(r.name)}</span>`, tip: r => r.desc, text: r => `${r.name} ${r.desc} ${r.mac}` },
  { key: 'kind', label: 'Type', cls: 'dim', fmt: v => KIND_LABEL[v] || v },
  { key: 'desc', label: 'Device', cls: 'trunc dim', tip: r => r.desc },
  { key: 'speed', label: 'Link', num: true, fmt: (v, r) => (r.up ? fmtLink(v) : 'Down'), sortVal: r => (r.up ? r.speed : -1), title: 'Negotiated link speed', csv: r => r.speed },
  { key: 'rx', label: '↓ Rate', num: true, fmt: fmtRate, cls: 'rate-rx', csvLabel: 'Down rate (bytes/s)', csv: r => Math.round(r.rx) },
  { key: 'tx', label: '↑ Rate', num: true, fmt: fmtRate, cls: 'rate-tx', csvLabel: 'Up rate (bytes/s)', csv: r => Math.round(r.tx) },
  { key: 'util', label: 'Utilisation', num: true, html: utilHtml, sortVal: r => Math.max(r.rxUtil, r.txUtil), title: 'The busier direction as a share of the link speed', csv: r => Math.max(r.rxUtil, r.txUtil).toFixed(1) },
  { key: 'errs', label: 'Errors', num: true, html: r => cntHtml(r.errsRecent, r.errs, 1, 50), sortVal: r => r.errsRecent * 1e9 + r.errs, title: 'Packet errors: last minute / since boot', csvLabel: 'Errors since boot' },
  { key: 'discards', label: 'Discards', num: true, html: r => cntHtml(r.discardsRecent, r.discards, 200, 2000), sortVal: r => r.discardsRecent * 1e9 + r.discards, title: 'Packets the adapter or driver dropped: last minute / since boot', csvLabel: 'Discards since boot' },
  { key: 'mtu', label: 'MTU', num: true, fmt: v => v || '–' },
  { key: 'mac', label: 'MAC address', cls: 'mono-sm dim' },
], { sort: { key: 'order', dir: 1 }, rowKey: r => r.id });

tables.disks = new Table('disks', [
  { key: 'mount', label: 'Drive', cls: 'strong' },
  { key: 'label', label: 'Label', cls: 'trunc', tip: r => r.label },
  { key: 'fs', label: 'File system', cls: 'dim' },
  { key: 'pct', label: 'Used', num: true, html: r => `<span class="meter-cell wide">${meter(r.pct, lvlOf(r.pct, 90, 95))}<span>${fmtPct(r.pct)}</span></span>`, csv: r => r.pct.toFixed(1) },
  { key: 'free', label: 'Free', num: true, fmt: fmtBytes, csvLabel: 'Free (bytes)', csv: r => r.free },
  { key: 'total', label: 'Size', num: true, fmt: fmtBytes, csvLabel: 'Size (bytes)', csv: r => r.total },
], { sort: { key: 'mount', dir: 1 }, rowKey: r => r.mount });

tables.procs = new Table('procs', [
  { key: 'name', label: 'Process', cls: 'trunc strong', html: procCell, tip: r => r.path || r.name, text: r => `${r.name} ${r.path || ''} ${r.pid}` },
  { key: 'pid', label: 'PID', num: true, cls: 'dim' },
  { key: 'cpu', label: 'CPU', num: true, html: r => (r.cpu < 0.05 ? '<span class="dim">0</span>' : `<span class="q ${lvlOf(r.cpu, 50, 80)}">${r.cpu.toFixed(1)}%</span>`), title: 'Share of the whole machine (all cores)', csvLabel: 'CPU (%)', csv: r => r.cpu.toFixed(2) },
  { key: 'mem', label: 'Memory', num: true, fmt: fmtBytesCell, title: 'Private working set (Windows) or resident memory', csvLabel: 'Memory (bytes)', csv: r => r.mem },
  { key: 'io', label: 'I/O', num: true, fmt: v => (v < 0 ? '–' : v >= 1 ? fmtBytes(v) + '/s' : ''), sortVal: r => (r.io >= 0 ? r.io : ''), title: 'All reads and writes per second: files, devices and network', csvLabel: 'I/O (bytes/s)', csv: r => (r.io >= 0 ? Math.round(r.io) : '') },
  { key: 'netIn', label: 'Net ↓', num: true, fmt: fmtRate, cls: 'rate-rx', title: 'Download rate the capture attributes to this process', csvLabel: 'Net down (bytes/s)', csv: r => Math.round(r.netIn) },
  { key: 'netOut', label: 'Net ↑', num: true, fmt: fmtRate, cls: 'rate-tx', title: 'Upload rate the capture attributes to this process', csvLabel: 'Net up (bytes/s)', csv: r => Math.round(r.netOut) },
  { key: 'threads', label: 'Threads', num: true, fmt: v => (v >= 0 ? v.toLocaleString() : '–') },
  { key: 'handles', label: 'Handles', num: true, fmt: v => (v >= 0 ? v.toLocaleString() : '–'), title: 'Open handles (files, sockets, registry keys…); a number that only ever grows is a leak' },
  { key: 'path', label: 'Path', hidden: true },
], { sort: { key: 'cpu', dir: -1 }, rowKey: r => r.members ? 'group:' + r.groupKey : String(r.pid), displayRows: processDisplayRows,
  onSelect: row => {
    if (!row.members) return;
    if (openProcessGroups.has(row.groupKey)) openProcessGroups.delete(row.groupKey);
    else openProcessGroups.add(row.groupKey);
    tables.procs.render(true);
  }
});
tables.procs.el.addEventListener('click', e => {
  const button = e.target.closest('.proc-toggle');
  if (button) tables.procs.activate(button.closest('tr').dataset.key);
});

// Values this system cannot read are -1 for every process: I/O, threads and
// handles on macOS, handles on Linux. Such a column is hidden and left out of
// exports. Rates need two readings, so one empty reading is not enough.
const emptyProcReadings = {};
function hideEmptyProcColumns(procs) {
  if (!procs.length) return;
  let changed = false;
  for (const key of ['io','threads','handles']) {
    const col = tables.procs.cols.find(c => c.key === key);
    const empty = procs.every(p => p[key] < 0);
    emptyProcReadings[key] = empty ? (emptyProcReadings[key] || 0) + 1 : 0;
    const hide = empty && (col.hidden || emptyProcReadings[key] > 1);
    if (hide === !!col.hidden) continue;
    col.hidden = hide;
    if (hide) col.csv = false;
    else if (key === 'io') col.csv = r => (r.io >= 0 ? Math.round(r.io) : '');
    else delete col.csv;
    changed = true;
  }
  if (changed) refreshColumns(tables.procs);
}

// Small area sparkline on a canvas.
function drawSpark(canvas, vals, token, max) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvasHeight(canvas);
  if (!w) return;
  canvas.style.height = h + 'px';
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.strokeStyle = cssColor('--grid');
  g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, h - 0.5); g.lineTo(w, h - 0.5); g.stroke();
  const n = vals.length;
  if (n < 2) return;
  const top = max || Math.max(...vals) * 1.15 || 1;
  const xs = vals.map((_, i) => (w * i) / (n - 1));
  const ys = vals.map(v => h - 1.5 - Math.min(1, Math.max(0, v) / top) * (h - 5));
  const col = cssColor(token);
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, withAlpha(col, 0.24));
  grad.addColorStop(1, withAlpha(col, 0));
  g.beginPath(); smoothPath(g, xs, ys); g.lineTo(w, h); g.lineTo(0, h); g.closePath();
  g.fillStyle = grad; g.fill();
  g.beginPath(); smoothPath(g, xs, ys);
  g.strokeStyle = col; g.lineWidth = 1.6; g.lineJoin = 'round'; strokeGlow(g, col, 5);
}

// Percentage chart (CPU, memory, disk busy) with a hover readout.
const SYS_SERIES = [
  { key: 'cpu', label: 'CPU', token: '--rx' },
  { key: 'mem', label: 'Memory', token: '--s3' },
  { key: 'diskBusy', label: 'Disk busy', token: '--tx' },
];
class PctChart {
  constructor(canvas, tip) {
    Object.assign(this, { c: canvas, tip, points: [], hover: -1, h: +canvas.getAttribute('height') });
    canvas.style.height = this.h + 'px';
    canvas.addEventListener('mousemove', e => {
      const n = this.points.length;
      if (n < 2) return;
      const r = canvas.getBoundingClientRect();
      this.hover = Math.max(0, Math.min(n - 1, Math.round((e.clientX - r.left - this.pl) / ((r.width - this.pl - this.pr) / (n - 1)))));
      this.draw();
    });
    canvas.addEventListener('mouseleave', () => { this.hover = -1; this.draw(); });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }
  set(points) { this.points = points || []; this.draw(); }
  series() { return SYS_SERIES.filter(s => s.key !== 'diskBusy' || this.points.some(p => p.diskBusy >= 0)); }
  draw() {
    const c = this.c, dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = this.h;
    if (!w) return;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const pl = this.pl = 40, pr = this.pr = 6, pt = 8, pb = 20, cw = w - pl - pr, ch = h - pt - pb;
    g.font = '500 11px ' + getComputedStyle(document.body).fontFamily;
    g.fillStyle = cssColor('--text-3');
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const y = Math.round(pt + ch - (ch * i) / 4) + 0.5;
      g.strokeStyle = cssColor('--grid');
      g.setLineDash(i === 0 ? [] : [2, 4]);
      g.beginPath(); g.moveTo(pl, y); g.lineTo(w - pr, y); g.stroke();
      if (i > 0) g.fillText(25 * i + '%', pl - 8, y);
    }
    g.setLineDash([]);
    const pts = this.points, n = pts.length;
    if (n < 2) {
      g.textAlign = 'center';
      g.fillText('Collecting samples…', pl + cw / 2, pt + ch / 2);
      this.showTip(-1);
      return;
    }
    const X = i => pl + (cw * i) / (n - 1);
    const Y = v => pt + ch - (Math.max(0, Math.min(100, v)) / 100) * ch;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    const secs = pts[n - 1].t - pts[0].t > 600 ? '' : 's';
    const labels = Math.max(2, Math.floor(cw / (secs ? 120 : 100)));
    for (let k = 0; k <= labels; k++) {
      const i = Math.round((k * (n - 1)) / labels);
      const d = new Date(pts[i].t * 1000);
      g.fillText(`${pad(d.getHours())}:${pad(d.getMinutes())}${secs && ':' + pad(d.getSeconds())}`, Math.max(pl + 24, Math.min(w - pr - 24, X(i))), h - 5);
    }
    const xs = pts.map((_, i) => X(i));
    for (const s of this.series().slice().reverse()) {
      const col = cssColor(s.token);
      const ys = pts.map(p => Y(p[s.key]));
      if (s.key === 'cpu') {
        const grad = g.createLinearGradient(0, pt, 0, pt + ch);
        grad.addColorStop(0, withAlpha(col, 0.2));
        grad.addColorStop(1, withAlpha(col, 0));
        g.beginPath(); smoothPath(g, xs, ys); g.lineTo(xs[n - 1], pt + ch); g.lineTo(xs[0], pt + ch); g.closePath();
        g.fillStyle = grad; g.fill();
      }
      g.beginPath(); smoothPath(g, xs, ys);
      g.strokeStyle = col; g.lineWidth = s.key === 'cpu' ? 1.8 : 1.5; g.lineJoin = 'round'; strokeGlow(g, col);
    }
    const hi = this.hover;
    if (hi >= 0 && hi < n) {
      const x = Math.round(X(hi)) + 0.5;
      g.strokeStyle = cssColor('--hair-strong');
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, pt); g.lineTo(x, pt + ch); g.stroke();
      for (const s of this.series()) {
        const col = cssColor(s.token);
        g.beginPath(); g.arc(X(hi), Y(pts[hi][s.key]), 3, 0, Math.PI * 2);
        g.fillStyle = col; g.fill();
        g.lineWidth = 1.5; g.strokeStyle = cssColor('--card'); g.stroke();
      }
    }
    this.showTip(hi, X(hi), w);
  }
  showTip(i, x, w) {
    if (i < 0 || !this.points[i]) { this.tip.classList.remove('show'); return; }
    const p = this.points[i];
    this.tip.innerHTML = `<div class="t">${esc(isoTime(p.t))}</div>` + this.series().map(s =>
      `<div class="r"><i style="background:var(${s.token})"></i>${s.label}<b>${fmtPct(p[s.key])}</b></div>`).join('');
    const tw = this.tip.offsetWidth || 150;
    this.tip.style.left = Math.max(0, x + 14 + tw > w ? x - tw - 14 : x + 14) + 'px';
    this.tip.classList.add('show');
  }
}
const sysChart = new PctChart($('#sysChart'), $('#sysTip'));

function setTile(id, value, cls, sub, vals, token, max) {
  const t = $('#' + id);
  const v = $('.st-val', t);
  if (v.textContent !== value) v.textContent = value;
  v.className = 'st-val ' + (cls || '');
  if ($('.st-sub', t).innerHTML !== sub) $('.st-sub', t).innerHTML = sub;
  drawSpark($('canvas', t), vals, token, max);
}

function renderSysTiles(d) {
  const hist = d.history || [];
  const recent = hist.slice(-150); // last 5 minutes
  const c = d.cpu, m = d.mem, io = d.diskIO, t = d.tcp;
  const cpuSub = [`${c.count} logical processor${c.count === 1 ? '' : 's'}`,
    c.hasDpc ? `DPC + IRQ ${fmtPct(c.dpc + c.irq, 1)}` : '',
    c.load && c.load.length ? `load ${c.load[0].toFixed(2)}` : '',
    c.hasWait && c.iowait >= 1 ? `I/O wait ${fmtPct(c.iowait)}` : ''].filter(Boolean).join(' · ');
  setTile('tileCpu', fmtPct(c.busy), lvlOf(c.busy, 75, 90), esc(cpuSub), recent.map(p => p.cpu), '--rx', 100);
  const memSub = `${fmtBytes(m.used)} of ${fmtBytes(m.total)} · ${fmtBytes(m.avail)} free` +
    (m.commitLimit ? ` · commit ${fmtPct(100 * m.commitUsed / m.commitLimit)}` : m.swapTotal ? ` · swap ${fmtBytes(m.swapUsed)}` : '');
  setTile('tileMem', fmtPct(m.pct), lvlOf(m.pct, 85, 92), esc(memSub), recent.map(p => p.mem), '--s3', 100);
  if (io.has) {
    const sub = io.split ? `Read ${fmtDiskRate(io.read)} · write ${fmtDiskRate(io.write)}` : 'Read + write';
    const extra = [io.busy >= 0 ? `busy ${fmtPct(io.busy)}` : '', io.latency >= 0 ? `${io.latency < 10 ? io.latency.toFixed(1) : Math.round(io.latency)} ms` : ''].filter(Boolean).join(' · ');
    setTile('tileDisk', fmtDiskRate(io.read + io.write), io.latency >= 50 ? 'warn' : '', esc(sub + (extra ? ' · ' + extra : '')), recent.map(p => p.diskR + p.diskW), '--tx');
  } else {
    setTile('tileDisk', '–', '', 'Not available on this system', [], '--tx');
  }
  if (t.has) {
    // Over the last minute: single 2-second samples are too noisy to read.
    let out = 0, re = 0;
    for (const p of hist.slice(-30)) { out += p.outSegs; re += p.retrans; }
    const pct1 = out >= 50 ? (100 * re) / out : -1;
    const series = recent.map(p => (p.outSegs > 0 ? (100 * p.retrans) / p.outSegs : 0));
    const sub = `last minute · ${fmtPerSec(t.outSegs)} segments out · ${t.estab >= 0 ? t.estab.toLocaleString() + ' established' : fmtPerSec(t.inSegs) + ' in'}`;
    setTile('tileTcp', fmtPct(pct1, 2), out >= 3000 && re >= 30 ? lvlOf(pct1, 2, 5) : '', esc(sub), series, '--s4', Math.max(2, ...series) * 1.15);
  } else {
    setTile('tileTcp', '–', '', 'Not available on this system', [], '--s4');
  }
}

function renderSysHints(d) {
  const events = (d.hintHistory || []).slice().reverse();
  const history = $('#sysHintHistory');
  const rows = events.map(h => {
    const start = new Date(h.first * 1000).toLocaleTimeString();
    const last = new Date(h.last * 1000).toLocaleTimeString();
    const text = 'First seen '+start+' · '+(h.active ? 'Active' : 'Last seen '+last);
    return '<li><strong>'+esc(h.title)+'</strong><p>'+esc(h.text)+'</p><small>'+esc(text)+'</small></li>';
  }).join('');
  history.querySelector('summary').textContent = 'Alert history · '+events.length;
  const list = history.querySelector('ul');
  if (list._rows !== rows) {
    list.innerHTML = rows || '<li>No alerts recorded this session.</li>';
    list._rows = rows;
  }
  const hs = d.hints || [];
  const meta = [d.host, { windows: 'Windows', linux: 'Linux', darwin: 'macOS' }[d.os] || d.os, d.uptime ? 'up ' + fmtUptime(d.uptime) : ''].filter(Boolean).join(' · ');
  const body = hs.length
    ? `<ul class="hint-list">${hs.map(h => `<li class="hint ${h.level}"><i class="hint-dot" aria-hidden="true"></i><div><strong>${esc(h.title)}</strong><p>${esc(h.text)}</p></div></li>`).join('')}</ul>`
    : `<div class="hint-ok"><svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="8.2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="m6.4 10.2 2.5 2.5 4.8-5.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg><div><strong>Nothing stands out</strong><span>CPU, memory, disks, network adapters and the TCP stack look healthy right now.</span></div></div>`;
  const notes = (d.notes || []).map(n => `<p class="sys-note">${esc(n)}</p>`).join('');
  const html = `<div class="card-label sys-label"><span>System alerts${hs.length ? ` <span class="count-pill ${hs[0].level}">${hs.length}</span>` : ''}</span><span class="sys-meta">${esc(meta)}</span></div>${body}${notes}`;
  const el = $('#sysHints');
  if (el._h !== html) { el.innerHTML = html; el._h = html; }
}

function renderSysCpu(d) {
  const c = d.cpu;
  const cores = c.cores || [];
  const grid = cores.length
    ? `<div class="core-grid" style="--cols:${cores.length <= 32 ? cores.length : Math.ceil(cores.length / Math.ceil(cores.length / 32))}">${cores.map((v, i) => `<div class="core ${lvlOf(v, 75, 95)}" title="Processor ${i}: ${v.toFixed(0)}%"><i style="transform:scaleY(${(Math.max(1.5, v) / 100).toFixed(3)})"></i></div>`).join('')}</div>`
    : '<p class="sys-note">Per-core figures are not available on this platform.</p>';
  let parts;
  if (c.hasDpc) parts = [['user', 'User', c.user], ['sys', 'Kernel', Math.max(0, c.system - c.dpc - c.irq)], ['dpc', 'DPC', c.dpc], ['irq', 'Interrupts', c.irq]];
  else if (c.hasWait) parts = [['user', 'User', c.user], ['sys', 'System', c.system], ['irq', 'IRQ', c.irq], ['dpc', 'I/O wait', c.iowait], ['steal', 'Steal', c.steal]].filter(p => p[0] !== 'steal' || p[2] > 0);
  else parts = [['user', 'User', c.user], ['sys', 'System', c.system]];
  const bar = `<div class="cpu-split">${parts.map(([k, , v]) => `<i class="${k}" style="flex-grow:${Math.max(0, v).toFixed(2)}"></i>`).join('')}<i class="idle" style="flex-grow:${Math.max(0, 100 - parts.reduce((a, p) => a + p[2], 0)).toFixed(2)}"></i></div>`;
  const legend = `<div class="mix-legend">${parts.map(([k, l, v]) => `<span class="mix-leg"><span class="sw cpu-${k}"></span>${l} <b>${fmtPct(v, 1)}</b></span>`).join('')}</div>`;
  const html = `<div class="card-label">Processors <span class="dim">· ${cores.length || c.count} logical</span></div>${grid}${bar}${legend}`;
  const el = $('#sysCpu');
  if (el._h !== html) { el.innerHTML = html; el._h = html; }
}

function stat(label, value, sub, cls, title) {
  return `<div class="stat"${title ? ` title="${esc(title)}"` : ''}><span class="lbl">${label}</span><span class="val ${cls || ''}">${value}</span>${sub ? `<span class="sub">${sub}</span>` : ''}</div>`;
}

function renderSysStack(d) {
  const t = d.tcp;
  const el = $('#sysStack');
  let html = '<div class="card-label">TCP / IP stack</div>';
  if (!t.has) html += '<p class="sys-note">Stack counters are not available on this system.</p>';
  else {
    html += '<div class="stat-grid">'
      + stat('Retransmitted', t.retransPct1 >= 0 ? fmtPct(t.retransPct1, 2) : '–', t.retransPct1 >= 0 ? 'of segments, last minute' : 'needs more traffic', (sysState.data.hints || []).some(h => h.area === 'tcp' && h.title.startsWith('TCP')) ? lvlOf(t.retransPct1, 2, 5) : '', 'Share of TCP segments this machine sent that had to be sent again. Above ~1–2% means loss on the path.')
      + stat('Segments out', fmtPerSec(t.outSegs), `${fmtPerSec(t.retrans)} retransmitted`)
      + stat('Segments in', fmtPerSec(t.inSegs), t.inErrs >= 0.05 ? `<span class="q warn">${fmtPerSec(t.inErrs)} in error</span>` : 'no errors')
      + stat('Established', t.estab >= 0 ? t.estab.toLocaleString() : '–', 'TCP connections')
      + stat('Resets sent', fmtPerSec(t.resets), 'refused or aborted', '', 'TCP resets this machine sent: closed ports, aborted connections. A sudden rise can mean a firewall or app problem.')
      + stat('Failed connects', fmtPerSec(t.fails), 'no answer or reset', t.fails >= 1 ? 'warn' : '')
      + stat('UDP received', fmtPerSec(t.udpIn), `${fmtPerSec(t.udpOut)} sent`)
      + stat('UDP drops', fmtPerSec(t.udpErrs), 'receive buffer full', t.udpErrs >= 0.5 ? 'warn' : '', 'Datagrams the OS threw away because an app was not reading them fast enough.')
      + '</div>';
  }
  if (el._h !== html) { el.innerHTML = html; el._h = html; }
}

function setTabAlert(level) {
  if (sysState.alert === level) return;
  sysState.alert = level;
  const b = $('#tabSeg button[data-tab="system"]');
  if (level) b.dataset.alert = level; else delete b.dataset.alert;
  b.title = level ? 'System: something worth checking' : '';
}

async function loadSystem() {
  const d = await api('/api/system');
  sysState.data = d;
  const st = $('#sysStatus');
  if (!d.ready) { st.hidden = false; return; }
  st.hidden = true;
  renderSysTiles(d);
  renderSysHints(d);
  renderSysCpu(d);
  renderSysStack(d);
  sysChart.set(d.history);
  (d.ifaces || []).forEach((f, i) => { f.order = i; });
  tables.ifaces.setRows(d.ifaces || []);
  tables.disks.setRows(d.disks || []);
  hideEmptyProcColumns(d.procs || []);
  tables.procs.setRows(d.procs || []);
  updateSystemSummaries(d);
  setTabAlert((d.hints || []).some(h => h.level === 'bad') ? 'bad' : (d.hints || []).some(h => h.level === 'warn') ? 'warn' : '');
}

// Away from the tab, only the hints are fetched, for the tab's alert dot.
async function loadSystemHints() {
  const d = await api('/api/system?lite=1');
  if (!d.ready) return;
  setTabAlert((d.hints || []).some(h => h.level === 'bad') ? 'bad' : (d.hints || []).some(h => h.level === 'warn') ? 'warn' : '');
}

// ---------------------------------------------------------------- scheduler

const last = {}, busy = {};
function every(key, ms, fn) {
  const now = Date.now();
  if (busy[key] || now - (last[key] || 0) < ms) return;
  last[key] = now;
  busy[key] = true;
  fn().catch(err => console.warn(key, err)).finally(() => { busy[key] = false; });
}
function invalidate(...keys) { for (const k of keys) last[k] = 0; tick(); }
let settleUntil = 0; // no polling while a tab switch is being drawn
function tick() {
  if (document.hidden || performance.now() < settleUntil) return;
  const live = isLive();
  every('live', 1000, loadLive);
  every('status', 5000, loadStatus);
  every('monlist', state.tab === 'monitors' ? 2000 : 4000, loadMonitors);
  if (!live) every('mainHist', 30000, loadMainHistory);
  const iv = live ? 2000 : 15000;
  const xiv = live ? 3000 : 15000;
  if (state.tab === 'apps') {
    every('apps', iv, loadApps);
    if (state.app) {
      every('flows', iv, loadFlows);
      every('appChart', live ? 1000 : 30000, loadAppChart);
      every('x-flows', xiv, () => tables.flows.refreshExpanded());
    }
  } else if (state.tab === 'ips') {
    every('ips', live ? 3000 : 15000, loadIPs);
    every('x-ips', xiv, () => tables.ips.refreshExpanded());
  } else if (state.tab === 'asns') {
    every('asns', live ? 3000 : 15000, loadASNs);
    every('x-asns', xiv, () => tables.asns.refreshExpanded());
  } else if (state.tab === 'monitors') {
    every('monseries', live ? 2000 : 20000, loadMonSeries);
  } else if (state.tab === 'system') {
    every('system', 2000, loadSystem);
  } else if (state.tab === 'tools') {
    every('tool', live ? 5000 : 20000, refreshTool);
  }
  if (state.tab !== 'system') every('syshints', 10000, loadSystemHints);
}
setInterval(tick, 500);
document.addEventListener('visibilitychange', tick);

// ---------------------------------------------------------------- interactions

// App details open in a panel that slides over from the right; the apps list
// keeps its full height behind it. Clicking the open app again closes it.
$('#detailManageRules').onclick = () => { setTab('tools'); showToolkit('limits'); };

function selectApp(r) {
  if (state.app === r.key && $('#detail').classList.contains('open')) { closeApp(); return; }
  tables.apps.holdDetails();
  state.app = r.key;
  state.appName = r.name;
  const sheet = $('#detail');
  sheet.classList.add('open');
  sheet.setAttribute('aria-hidden', 'false');
  fillAppKpis(r);
  $('#dName').textContent = r.name;
  updateDetailRule(r);
  $('#dIcon').outerHTML = appIcon(r.key, r.name, 'lg', 'dIcon');
  $('#dSub').textContent = [r.path, r.pids && 'PID ' + r.pids].filter(Boolean).join('  ·  ');
  tables.flows.collapse();
  tables.flows.nextRows = null;
  tables.flows.setPause('');
  tables.flows.rows = [];
  tables.flows.render(true);
  tables.flows.wrap.scrollTo(0, 0);
  $('#detailBody').scrollTop = 0;
  appChart.set([], 1);
  tables.apps.render(true);
  invalidate('flows', 'appChart');
}

function closeApp() {
  const sheet = $('#detail');
  if (!sheet.classList.contains('open')) return;
  sheet.classList.remove('open');
  sheet.setAttribute('aria-hidden', 'true');
  tables.flows.collapse(); // also stops any running diagnostics
  state.app = null;
  tables.apps.releaseDetails();
  tables.apps.render(true);
}

function fillAppKpis(r) {
  const tiles = kpi('Download', fmtRate(r.rateIn) || '0', fmtBytes(r.in) + ' total', 'rx')
    + kpi('Upload', fmtRate(r.rateOut) || '0', fmtBytes(r.out) + ' total', 'tx')
    + kpi('Remote IPs', String(r.ips), `${r.flows} endpoint${r.flows === 1 ? '' : 's'}`)
    + kpi('Avg RTT', fmtRTT(r.rtt))
    + kpi('Loss ↓ (est.)', r.lossInPct >= 0 ? r.lossInPct.toFixed(2) + '%' : '–', '', r.lossInPct >= 2 ? 'bad' : r.lossInPct >= 0.5 ? 'warn' : '')
    + kpi('Retrans ↑', r.retrans ? r.retransPct.toFixed(2) + '%' : '–', r.retrans ? fmtBytes(r.retrans) : '', r.retransPct >= 5 ? 'bad' : r.retransPct >= 1 ? 'warn' : '')
    + kpi('First seen', fmtTime(r.first)) + kpi('Last seen', fmtTime(r.last));
  const el = $('#appKpis');
  if (el._h !== tiles) { el.innerHTML = tiles; el._h = tiles; }
}

// Keep the slide-over just below the floating toolbar.
function placeSheet() {
  const top = $('.chrome').getBoundingClientRect().bottom + 10;
  document.documentElement.style.setProperty('--sheet-top', top + 'px');
}
function initSheetResize(handle) {
  const panel = handle.parentElement;
  const storageKey = panel.id + 'Width';
  const minWidth = parseFloat(getComputedStyle(panel).getPropertyValue('--sheet-min-width'));
  let preferred = saved.get(storageKey, null);
  let drag = null;
  const width = () => panel.getBoundingClientRect().width;
  const max = () => Math.max(0, innerWidth - 24);
  const min = () => Math.min(minWidth, max());
  const clamp = value => Math.round(Math.max(min(), Math.min(max(), value)));
  const apply = () => {
    if (Number.isFinite(preferred)) panel.style.setProperty('--detail-width', preferred + 'px');
    else panel.style.removeProperty('--detail-width');
    handle.setAttribute('aria-valuemin', min());
    handle.setAttribute('aria-valuemax', max());
    handle.setAttribute('aria-valuenow', Math.round(width()));
  };
  const setWidth = value => {
    preferred = value;
    apply();
    saved.set(storageKey, preferred);
  };
  handle.addEventListener('pointerdown', e => {
    if (e.button !== 0 || drag) return;
    drag = {id:e.pointerId, x:e.clientX, width:width()};
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', e => {
    if (drag?.id !== e.pointerId) return;
    preferred = clamp(drag.width + drag.x - e.clientX);
    apply();
  });
  handle.addEventListener('lostpointercapture', e => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    saved.set(storageKey, preferred);
  });
  handle.addEventListener('dblclick', () => setWidth(null));
  handle.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const next = e.key === 'Home' ? min() : e.key === 'End' ? max() : width() + (e.key === 'ArrowLeft' ? 32 : -32);
    setWidth(clamp(next));
  });
  window.addEventListener('resize', apply);
  apply();
}
$$('.sheet-resize').forEach(initSheetResize);

// Side panels narrower than 900 px stack their two-column detail grids
// (.sheet-panel.narrow .xgrid). This used to be a CSS container query, but in
// WebKit (the Mac and Linux window) content replaced inside a size query
// container is laid out in two passes, and the scroll box inside the panel
// lost its position on every refresh: scrolling down to a running test kept
// bouncing back to the top.
function watchSheetWidths() {
  const ro = new ResizeObserver(entries => {
    for (const e of entries) e.target.classList.toggle('narrow', e.contentRect.width <= 900);
  });
  for (const el of $$('.sheet-panel')) ro.observe(el);
}

// Segmented controls: a sliding thumb under the checked option.
function placeThumb(seg) {
  const on = seg.querySelector('button[aria-checked="true"], button[aria-selected="true"]');
  const th = seg.querySelector('.seg-thumb');
  if (!on || !th) return;
  if (seg.id === 'tabSeg' && innerWidth > 760) {
    th.style.width = on.offsetWidth + 'px';
    th.style.transform = 'translateY('+on.offsetTop+'px)';
    return;
  }
  th.style.width = on.offsetWidth + 'px';
  th.style.transform = `translateX(${on.offsetLeft}px)`;
}
function setSeg(seg, value, attr = 'aria-checked', key = 'value') {
  for (const b of seg.querySelectorAll('button')) b.setAttribute(attr, String(b.dataset[key] === value));
  placeThumb(seg);
}
function initSeg(seg, onPick, key = 'value') {
  seg.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b && b.dataset[key]) onPick(b.dataset[key]);
  });
  seg.addEventListener('keydown', e => {
    const keys = seg.getAttribute('aria-orientation') === 'vertical' ? ['ArrowUp','ArrowDown'] : ['ArrowLeft','ArrowRight'];
    if (!keys.includes(e.key)) return;
    const btns = [...seg.querySelectorAll('button')];
    const i = btns.findIndex(b => b.getAttribute('aria-checked') === 'true' || b.getAttribute('aria-selected') === 'true');
    const next = btns[(i + (e.key === keys[1] ? 1 : btns.length - 1)) % btns.length];
    e.preventDefault();
    next.focus();
    onPick(next.dataset[key]);
  });
}
const allSegs = () => $$('.seg');

function setPeriod(p) {
  if (p !== state.period) {
    networkSamples.clear();
    if (inspector.owner === tables.asns) tables.asns.collapse();
    for (const table of allTables) {
      table.nextRows = null;
      table.setPause('');
    }
  }
  state.period = p;
  saved.set('period', p);
  setSeg($('#periodSeg'), p);
  $('#chartTitle').textContent = p === 'session' ? 'Live · last 5 minutes' : `${periodLabel()} · all applications`;
  invalidate('apps', 'flows', 'appChart', 'ips', 'asns', 'mainHist', 'live', 'x-flows', 'x-ips', 'x-asns', 'monseries', 'peering');
}

const shownTabs = new Set();
function setTab(t) {
  if (t==='peering') { t='asns'; setNetworkView('peering'); }
  if (t!=='asns') closeRouteSheet();
  if (t==='asns') requestAnimationFrame(()=>placeThumb($('#networkViews')));
  if (t!=='ips') { $('#backNetwork').hidden=true; networkReturn=null; }
  if (inspector.owner) inspector.owner.collapse();
  // A tab shown before still has its rows. Paint those first and fetch once the
  // switch has settled, so rebuilding the table cannot drop frames in it.
  if (t !== state.tab && shownTabs.has(t)) {
    settleUntil = performance.now() + 260;
    setTimeout(tick, 270);
  }
  shownTabs.add(t);
  state.tab = t;
  saved.set('tab', t);
  setSeg($('#tabSeg'), t, 'aria-selected', 'tab');
  $$('.tab').forEach(s => { s.hidden = s.id !== 'tab-' + t; });
  if (t === 'system') placeThumb(systemViews);
  if (t === 'monitors') { invalidate('monlist', 'monseries'); requestAnimationFrame(() => { placeThumb($('#monMethod')); placeThumb($('#monInterval')); }); }
  else if (t === 'tools') {
    invalidate('tool');
    requestAnimationFrame(() => {
      $$('#toolPanel .seg').forEach(placeThumb);
      if (!toolState.ip) $('#toolTarget').focus();
    });
  } else invalidate(t === 'apps' ? 'apps' : t);
}

function applyTheme(t, animate) {
  state.theme = t;
  saved.set('theme', t);
  const root = document.documentElement;
  const apply = () => {
    if (t === 'light' || t === 'dark') root.dataset.theme = t;
    else delete root.dataset.theme;
    setSeg($('#themeSeg'), t);
    syncTitleBar();
    mainChart.draw(); redrawRouteGlobes();
    appChart.draw();
    sysChart.draw();
    if (sysState.data && sysState.data.ready) renderSysTiles(sysState.data);
  };
  // Cross-fade a snapshot of the old look into the new one on the GPU; per-
  // element colour transitions repaint thousands of table cells and stutter.
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (animate && !calm && document.startViewTransition) document.startViewTransition(apply);
  else apply();
}
// In the native window, match the Windows title bar to the resolved theme.
function syncTitleBar() {
  const dark = state.theme === 'dark' || (state.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  if (typeof window.nmSetDark === 'function') window.nmSetDark(dark).catch(() => {});
}

$('#backNetwork').onclick = async () => {
  const from = networkReturn;
  if (!from) return;
  setTab('asns');
  const t = tables.asns;
  t.wrap.scrollTo(from.left,from.top);
  if (state.period !== from.period || !t.ents.has(from.key)) return;
  networkSection = from.section;
  await t.toggle(from.key);
  const search = t.sheetPanel?.querySelector('#networkIPSearch');
  if (search) { search.value = from.filter; search.oninput(); }
  $('#inspBody').scrollTop = from.scroll;
};
function showRemoteIPs({ip, asn}) {
  const t = tables.asns;
  networkReturn = inspector.owner === t ? {
    key:t.expanded, section:networkSection, period:state.period, left:t.wrap.scrollLeft, top:t.wrap.scrollTop,
    scroll:$('#inspBody').scrollTop, filter:$('#networkIPSearch')?.value || ''
  } : null;
  $('#backNetwork').hidden = !networkReturn;
  const inp = $('input.filter[data-table="ips"]');
  if (ip && state.hidePrivate) {
    state.hidePrivate = false;
    $('#hidePrivate').checked = false;
  }
  tables.ips.setPause('');
  state.pendingExpand = ip || null;
  setTab('ips');
  inp.value = asn ? 'AS' + asn : ip;
  inp.dispatchEvent(new Event('input'));
  tables.ips.wrap.scrollTo(0, 0);
  if (asn) inp.focus();
}

initSeg($('#periodSeg'), setPeriod);
const systemViews = $('#systemViews');
function orderProcesses(key) {
  const table = tables.procs;
  table.sort = {key,dir:-1};
  saved.set('sort.procs',table.sort);
  table.render(true);
  $('#wrap-procs').scrollTop = 0;
}
$('#byMemory').onclick = () => { showSystemView('procs'); orderProcesses('mem'); };
$('#usageOrder').onclick = e => {
  const key = e.target.closest('button')?.dataset.order;
  if (key) orderProcesses(key);
};
function updateSystemSummaries(d) {
  const nic = (d.ifaces || []).filter(f => f.up).sort((a,b) => b.rx+b.tx-a.rx-a.tx)[0];
  const summary = $('#adapterSummary');
  summary.hidden = !nic;
  if (nic) {
    const util = Math.max(nic.rxUtil,nic.txUtil);
    patchHtml(summary,`<strong>${esc(nic.name)}</strong><span class="good">Connected</span>
      <span>Link <b>${fmtLink(nic.speed)}</b></span><span>Utilisation <b>${util < 0 ? '–' : fmtPct(util,1)}</b></span>
      <span class="push">Errors <b>${nic.errs}</b></span><span>Discards <b>${nic.discards}</b></span>`);
  }
  patchHtml($('#driveSummary'),(d.disks || []).map(r => `<div>
    <strong>${esc(r.mount)} ${esc(r.label)}</strong><span>${fmtPct(r.pct)} used</span>
    ${meter(r.pct,lvlOf(r.pct,90,95))}<small>${fmtBytes(r.free)} free of ${fmtBytes(r.total)}</small></div>`).join(''));
  const io = d.diskIO;
  patchHtml($('#machineUsage'),`<strong>System usage</strong><span>CPU <b>${fmtPct(d.cpu.busy)}</b></span>
    <span>Memory <b class="${lvlOf(d.mem.pct,85,92)}">${fmtPct(d.mem.pct)}</b></span>
    <span>Disk <b>${io.has ? fmtDiskRate(io.read+io.write) : '–'}</b></span>`);
  for (const b of $$('#usageOrder button')) {
    const key = b.dataset.order;
    b.hidden = !tables.procs.visible().some(c => c.key === key);
    b.setAttribute('aria-pressed',String(tables.procs.sort.key === key && tables.procs.sort.dir === -1));
  }
}

function showSystemView(view) {
  setSeg(systemViews, view);
  for (const panel of $$('[data-system-panel]')) panel.hidden = panel.dataset.systemPanel !== view;
  if (view === 'overview') requestAnimationFrame(() => {
    sysChart.draw();
    if (sysState.data?.ready) renderSysTiles(sysState.data);
  });
}
initSeg(systemViews, showSystemView);

function showOverview(show) {
  $('#detailBody').classList.toggle('compact-overview', !show);
  $('#detailOverview').setAttribute('aria-expanded', String(show));
  if (show) requestAnimationFrame(() => appChart.draw());
}
$('#detailOverview').onclick = () => {
  const show = $('#detailOverview').getAttribute('aria-expanded') !== 'true';
  saved.set('appOverview', show);
  showOverview(show);
};
showOverview(saved.get('appOverview', false));

document.querySelector('#supportLink').onclick = () => document.querySelector('#supportModal').showModal();
const navToggle = $('#navToggle');
const compactNav = matchMedia('(max-width: 1199px)');
function layoutNav() {
  const slim = saved.get('compactNav',compactNav.matches);
  document.body.classList.toggle('slim-nav',slim);
  navToggle.setAttribute('aria-expanded',String(!slim));
  navToggle.title = slim ? 'Expand navigation' : 'Collapse navigation';
  navToggle.setAttribute('aria-label',navToggle.title);
  $('#tabSeg').setAttribute('aria-orientation',innerWidth <= 760 ? 'horizontal' : 'vertical');
  placeThumb($('#tabSeg'));
}
navToggle.onclick = () => {
  saved.set('compactNav',!document.body.classList.contains('slim-nav'));
  layoutNav();
};
window.addEventListener('resize',layoutNav);
for (const b of $$('#tabSeg [data-tab]')) {
  b.title = b.textContent.trim();
  b.setAttribute('aria-label',b.title);
}
layoutNav();
new ResizeObserver(()=>placeThumb($('#tabSeg'))).observe($('#tabSeg'));
const toolIcons = {
  ping:'M2 12h5l3-8 4 16 3-8h5',
  mtr:'M3 17h4v4H3zM10 10h4v4h-4zM17 3h4v4h-4zM7 17l3-3M14 10l3-3',
  trace:'M3 4h5v5H3zM16 15h5v5h-5zM8 6h9a3 3 0 0 1 0 6H7a3 3 0 0 0 0 6h9',
  tcp:'M8 3v5m8-5v5M5 8h14v4a7 7 0 0 1-14 0zM12 19v3',
  globalping:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3Q4 12 12 21Q20 12 12 3',
  speed:'M3 18a10 10 0 1 1 18 0H3zM12 14l5-6M12 14h.1',
  limits:'M3 7h9m4 0h5M3 17h5m4 0h9M12 5h4v4h-4zM8 15h4v4H8z'
};
for (const b of $$('[data-kit]')) {
  const kind = b.dataset.kit;
  b.insertAdjacentHTML('afterbegin','<svg width="16" height="16" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+toolIcons[kind]+'"/></svg>');
  if (!['ping','mtr','globalping','speed'].includes(kind)) continue;
  const shortcut = document.createElement('button');
  shortcut.type = 'button';
  shortcut.append($('svg',b).cloneNode(true),$('strong',b).textContent);
  shortcut.onclick = () => { setTab('tools'); b.click(); };
  $('#quickTools').append(shortcut);
}

// Animate the ink independently so button labels and hit areas stay fixed.
function iceRipple(button,x,y) {
  if (!button || button.disabled || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const rect = button.getBoundingClientRect();
  const cx = x == null ? rect.width/2 : x-rect.left;
  const cy = y == null ? rect.height/2 : y-rect.top;
  const radius = Math.hypot(Math.max(cx,rect.width-cx),Math.max(cy,rect.height-cy));
  const ink = document.createElement('span');
  ink.className = 'ice-ink';
  ink.setAttribute('aria-hidden','true');
  button.append(ink);
  const circle = r => 'circle('+r+'px at '+cx+'px '+cy+'px)';
  const animation = ink.animate([{clipPath:circle(0),opacity:.4},{clipPath:circle(radius),opacity:0}],{duration:480,easing:'ease-out'});
  animation.onfinish = animation.oncancel = () => ink.remove();
}
const rippleButtons = 'button.btn,button.icon-btn,.toolkit-grid button,#quickTools button,#tabSeg button,button.support-link,button.compact-picker';
document.addEventListener('pointerdown', e => {
  if (e.button === 0) iceRipple(e.target.closest(rippleButtons),e.clientX,e.clientY);
});
document.addEventListener('click', e => {
  if (!e.detail) iceRipple(e.target.closest(rippleButtons));
});
initSeg($('#tabSeg'), setTab, 'tab');
initSeg($('#themeSeg'), t => applyTheme(t, true));
initSeg($('#unitSeg'), u => {
  state.bits = u === 'bits';
  saved.set('bits', state.bits);
  setUnits();
  invalidate('live', 'x-flows', 'x-ips', 'x-asns');
});
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { syncTitleBar(); mainChart.draw(); redrawRouteGlobes(); appChart.draw(); sysChart.draw(); if (sysState.data && sysState.data.ready) renderSysTiles(sysState.data); });
for (const input of $$('input.filter')) {
  const clear=document.createElement('button');
  clear.type='button'; clear.className='filter-clear'; clear.textContent='Clear';
  clear.hidden=!input.value;
  input.after(clear);
  input.addEventListener('input',()=>clear.hidden=!input.value);
  clear.onclick=()=>{input.value='';input.dispatchEvent(new Event('input'));input.focus();};
}
$$('input.filter').forEach(inp => inp.addEventListener('input', () => {
  const t = tables[inp.dataset.table];
  t.filter = inp.value;
  t.render(true);
}));
$('#hidePrivate').checked = state.hidePrivate;
$('#hidePrivate').addEventListener('change', e => {
  state.hidePrivate = e.target.checked;
  saved.set('hidePrivate', state.hidePrivate);
  tables.ips.render(true);
});
function setUnits() {
  setSeg($('#unitSeg'), state.bits ? 'bits' : 'bytes');
  Object.values(tables).forEach(t => t.render(true));
  mainChart.draw(); redrawRouteGlobes();
  appChart.draw();
}
$('#settingsBtn').addEventListener('click', () => { fillSettings(); renderPalettes(); $('#settings').showModal(); invalidate('status'); });
$('#updateView').addEventListener('click', () => { fillSettings(); renderPalettes(); $('#settings').showModal(); $('#updateTitle').scrollIntoView({ block: 'nearest' }); });
function deferUpdate() {
  deferredUpdateVersion = state.status?.update?.version || '';
  $('#updateBanner').hidden = true;
  if ($('#settings').open) $('#settings').close();
  invalidate('live', 'apps');
}
$('#updateLater').addEventListener('click', deferUpdate);
$('#updateBannerLater').addEventListener('click', deferUpdate);
$('#updateCheck').addEventListener('click', async () => {
  try { await post('/api/update/check'); toast('Checking for a new Packet Trail release…'); }
  catch (e) { toast('Update check failed: ' + e.message); }
  invalidate('status');
});
$('#updateDownload').addEventListener('click', async () => {
  try { await post('/api/update/download'); toast('Downloading and verifying the update…'); }
  catch (e) { toast('Update download failed: ' + e.message); }
  invalidate('status');
});
$('#updateOpen').addEventListener('click', async () => {
  try { await post('/api/update/open'); toast(state.status?.os === 'windows' ? 'Opening the installer…' : 'Showing the downloaded archive…'); }
  catch (e) { toast('Could not open update: ' + e.message); }
});
$('#geoUpdate').addEventListener('click', async () => {
  try {
    await post('/api/geo/update');
    toast('Downloading the latest DB-IP Lite databases…');
  } catch (e) { toast('Update failed: ' + e.message); }
  invalidate('status');
});
$('#elevateBtn').addEventListener('click', async () => {
  try {
    await post('/api/elevate');
    toast('Restarting as administrator…');
  } catch (e) { toast('Not restarted: ' + e.message); }
});
document.addEventListener('click', async e => {
  const cb = e.target.closest('[data-copy]');
  if (cb) {
    e.preventDefault();
    const ok = await copyText(cb.dataset.copy);
    if (ok) flashDone(cb);
    toast(ok ? `Copied ${cb.dataset.copy}` : 'Could not copy to the clipboard');
    return;
  }
  const cd = e.target.closest('[data-copy-details]');
  if (cd) {
    const p = cd.closest('.xpanel');
    if (p && p._text && await copyText(p._text)) { flashDone(cd); toast('Copied details'); }
    return;
  }
  const peer = e.target.closest('[data-peer-ips]');
  if (peer) { showRemoteIPs({asn: peer.dataset.peerIps}); return; }
  const g = e.target.closest('[data-goto-ip]');
  if (g) { showRemoteIPs({ip: g.dataset.gotoIp}); return; }
  const a = e.target.closest('a[data-link]');
  if (a) { e.preventDefault(); openLink(a.dataset.link); }
});
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    $('#jumpBtn').click();
    return;
  }
  if (e.key === 'Escape' && mainChart.pin && !document.querySelector('dialog[open]')) {
    pinSample(-1);
    return;
  }
  if (e.key === '/' && !document.querySelector('dialog[open]') && !(e.target instanceof HTMLInputElement)) {
    const sec = $('#tab-' + state.tab);
    const inp = $$('input.filter', sec).filter(i => i.offsetParent).pop();
    if (inp) { e.preventDefault(); inp.focus(); }
  }
  if (inspector.owner===tables.asns && tables.asns.sheetPanel && ['ArrowUp','ArrowDown'].includes(e.key) &&
      !e.target.closest('input,textarea,select,dialog,[role=separator]') && !$('dialog[open]')) {
    e.preventDefault();
    const step=e.key==='ArrowUp'?-1:1;
    tables.asns.sheetPanel.querySelector('[data-step="'+step+'"]')?.click();
    return;
  }
  if (e.key === 'F1') { e.preventDefault(); openHelp(); return; }
  if (e.key === 'Escape' && !$$('dialog[open]').length) {
    // Close the innermost thing first: an expanded row in the panel, then the panel.
    if (state.tab === 'asns' && $('#routeSheet').classList.contains('open') && tables.asns.expanded == null) closeRouteSheet();
    else if (state.tab === 'apps' && state.app && tables.flows.expanded == null) closeApp();
    else allTables.forEach(t => t.collapse());
  }
});
window.addEventListener('resize', () => { allSegs().forEach(placeThumb); placeSheet(); });
$('#detailClose').addEventListener('click', closeApp);

const jump = $('#jumpDialog');
const jumpInput = $('#jumpInput');
let jumpApps = [];
function showActions() {
  const query = jumpInput.value.trim();
  const actions = [];
  const target = value => {
    setTab('tools');
    if (!kitLabels[kitView]) showToolkit('mtr');
    $('#toolTarget').value = value;
    $('#toolTarget').focus();
  };
  const isTarget = query && !/\s/.test(query);
  if (isTarget) actions.push(['Prepare test for '+query, () => target(query)]);
  for (const value of saved.get('toolRecent', [])) actions.push(['Recent target · '+value, () => target(value)]);
  for (const view of $$('#networkViews button')) actions.push(['Networks · '+view.textContent,()=>{setTab('asns');setNetworkView(view.dataset.value);}]);
  for (const tab of $$('#tabSeg [data-tab]')) actions.push(['Open '+tab.textContent.trim(), () => setTab(tab.dataset.tab)]);
  for (const button of $$('#systemViews button')) {
    actions.push(['System · '+button.textContent, () => { setTab('system'); showSystemView(button.dataset.value); }]);
  }
  for (const b of $$('.toolkit-grid [data-kit]')) {
    if (!b.hidden) actions.push(['Tools · '+$('strong',b).textContent, () => { setTab('tools'); b.click(); }]);
  }
  actions.push(['Help', () => openHelp()],['Settings', () => $('#settingsBtn').click()]);
  actions.push(['Check for updates', () => { $('#settingsBtn').click(); $('#updateCheck').click(); }]);
  for (const app of jumpApps) actions.push(['Open '+app.name+' connections', () => {
    setTab('apps');
    if (state.app !== app.key) selectApp(app);
  }]);
  const results = $('#jumpResults');
  results.replaceChildren();
  const matches = actions.filter(([label]) => label.toLowerCase().includes(query.toLowerCase()));
  if (isTarget && matches.length > 1) matches.push(matches.shift());
  if (!matches.length) results.textContent = 'No matching actions.';
  for (const [label,run] of matches.slice(0,40)) {
    const button = document.createElement('button');
    const group = label.endsWith(' connections') ? 'Application' : label.includes(' · ') ? label.split(' · ')[0] : label.startsWith('Open ') ? 'View' : 'Action';
    const type = document.createElement('small');
    type.textContent = group;
    const name = document.createElement('span');
    name.textContent = label.replace(/^Open |^(Tools|System|Recent target) · /,'');
    button.append(type,name);
    button.onclick = () => { jump.close(); run(); };
    results.append(button);
  }
}
$('#jumpBtn').onclick = async () => {
  jumpInput.value = '';
  jumpApps = tables.apps.rows;
  showActions();
  jump.showModal();
  jumpInput.focus();
  try {
    jumpApps = await api('/api/apps?period='+state.period);
    if (document.activeElement === jumpInput) showActions();
  } catch { /* Cached applications and navigation remain available. */ }
};
jumpInput.oninput = showActions;
jumpInput.onkeydown = e => {
  if (e.key === 'Enter') { e.preventDefault(); $('#jumpResults button')?.click(); }
};
jump.onkeydown = e => {
  if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
  const choices = [jumpInput,...$$('#jumpResults button')];
  const i = choices.indexOf(document.activeElement);
  e.preventDefault();
  choices[(i + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length].focus();
};
function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40); }
async function exportTable(id) {
  const t = tables[id];
  const sep = (state.status && state.status.listSep) || ',';
  const csv = '﻿' + t.csv(sep);
  const n = t.filtered().length;
  const name = `packettrail-${id}${id === 'flows' && state.appName ? '-' + slug(state.appName) : ''}-${state.period}-${stamp()}.csv`;
  try {
    const r = await post('/api/export?name=' + encodeURIComponent(name), csv, 'text/csv');
    toast(`Saved ${n.toLocaleString()} rows to ${r.path}`, 'Show in folder', () => post('/api/reveal?path=' + encodeURIComponent(r.path)).catch(() => {}));
  } catch (e) {
    toast('Export failed: ' + e.message);
  }
}
const appearanceDensity = $('#appearanceDensity');
function choiceStrip(select,title) {
  const strip=document.createElement('div');
  strip.className='seg choice-strip';
  strip.setAttribute('role','radiogroup');
  strip.setAttribute('aria-label',title);
  strip.innerHTML='<span class="seg-thumb" aria-hidden="true"></span>';
  for (const opt of select.options) {
    const b=document.createElement('button');
    b.type='button'; b.dataset.value=opt.value; b.textContent=opt.textContent;
    b.setAttribute('role','radio'); strip.append(b);
  }
  initSeg(strip,v=>{select.value=v; select.dispatchEvent(new Event('change'));});
  select.addEventListener('change',()=>setSeg(strip,select.value));
  new ResizeObserver(()=>placeThumb(strip)).observe(strip);
  setSeg(strip,select.value);
  return strip;
}
const sampleSelect=$('#toolSamples');
sampleSelect.hidden=true;
const sampleStrip=choiceStrip(sampleSelect,'Pings');
sampleSelect.after(sampleStrip);
const sampleHint=document.createElement('small');
sampleHint.className='row-note';
sampleStrip.after(sampleHint);
sampleSelect.addEventListener('change',()=>{
  const unit=$('#toolSamplesLabel').textContent;
  sampleStrip.setAttribute('aria-label',unit);
  const count=Number(sampleSelect.value);
  sampleHint.textContent='Stops after '+count+' '+(count===1?unit.slice(0,-1):unit).toLowerCase()+(unit==='Pings'?' per destination':'');
});
const densitySelectors = [appearanceDensity];
appearanceDensity.onchange = () => {
  setTableDensity(appearanceDensity.value);
  saved.set('tableDensity', appearanceDensity.value);
};
function setTableDensity(value) {
  document.documentElement.dataset.tableDensity = value;
  for (const control of densitySelectors) {
    control.value = value;
    control.syncPicker?.();
    if (control.strip) setSeg(control.strip,value);
  }
}
for (const button of $$('[data-export]')) {
  button.addEventListener('click', () => exportTable(button.dataset.export));
  const actions = document.createElement('div');
  actions.className = 'table-actions';
  const label = document.createElement('label');
  label.className = 'density-field';
  const select = document.createElement('select');
  select.className = 'field';
  select.add(new Option('Compact','compact'));
  select.add(new Option('Comfortable','comfortable'));
  select.onchange = () => {
    setTableDensity(select.value);
    saved.set('tableDensity', select.value);
  };
  label.append('Density',select);
  button.before(actions);
  select.strip=choiceStrip(select,'Table density');
  actions.append(label,select.strip,button);
  densitySelectors.push(select);
}
setTableDensity(saved.get('tableDensity','compact') === 'comfortable' ? 'comfortable' : 'compact');
const columnLabels = {apps:'Application',flows:'Endpoint',ips:'Remote IP',asns:'Network',ifaces:'Adapter',disks:'Disk',procs:'Process'};
for (const [id,title] of Object.entries(columnLabels)) {
  const table = tables[id];
  if (id === 'apps' || table.opts.expand) table.addPauseControl(title);
  table.el.classList.add('fitted-table');
  for (const col of optionalColumns(table)) col.omitted = saved.get(columnPreference(table,col),false);
  table.fit = !!fitOrder[id] && saved.get('fit.'+id,!table.cols.some(col => col.omitted));
  if (id === 'apps') {
    const rule = table.cols.find(col => col.key === 'uploadRule');
    rule.omitted = saved.get(columnPreference(table,rule),false);
  }
  if (table.cols.find(col => col.key === table.sort.key)?.omitted) refreshColumns(table);
  const button = id === 'apps' ? $('#columnsBtn') : document.createElement('button');
  button.classList.add('columns-action');
  if (id !== 'apps') {
    button.type = 'button';
    button.className = 'btn sm';
    button.textContent = 'Columns';
    $('#count-'+id).before(button);
  }
  const actions = button.closest('.toolbar')?.querySelector('.table-actions');
  if (actions) actions.prepend(button);
  button.onclick = () => openColumns(table,title);
}


// ---------------------------------------------------------------- start

initMonitorsUI();
initToolsUI();
initHelp();
initPeeringUI();
$('#routeOpen').addEventListener('click', openRouteSheet);
$('#routeClose').addEventListener('click', closeRouteSheet);
$('#routeRun').addEventListener('click', runRoutes);
placeSheet();
watchSheetWidths();
applyPalette(saved.get('palette', PALETTES[0].id));
setGlow(saved.get('glow', true));
applyTheme(state.theme, false);
setUnits();
setTab(state.tab);
setPeriod(state.period);
// Enable thumb motion only after the first placement, and re-place once
// fonts have loaded (button widths change).
if (document.fonts) document.fonts.ready.then(() => allSegs().forEach(placeThumb));
setTimeout(() => allSegs().forEach(seg => { placeThumb(seg); seg.classList.add('ready'); }), 60);
const kitLabels = {
  ping: ['Run ping','Measure latency and packet loss from this PC.'],
  mtr: ['Run MTR','Watch each hop update while the test runs.'],
  trace: ['Trace route','Show the sequence of router hops.'],
  tcp: ['Run TCP ping','Check the port, then measure TCP handshake latency.']
};
const toolGuides = {
  ping: ['Enter an IP address or hostname and select Ping.', 'Use commas to ping up to three destinations. The test sends the selected number of pings to each destination.'],
  mtr: ['Enter a destination and select Run MTR.', 'Wait for several rounds. Compare loss and latency across hops; check whether they also affect the final destination.'],
  trace: ['Enter an IP address or hostname and select Trace route.', 'Read the hops in order. The Map view shows estimated locations when available.'],
  tcp: ['Enter a hostname or IP and choose a port (1–65535). A pasted host:port address fills the Port field.', 'Select Run TCP ping. If the port accepts a connection, Packet Trail measures round-trip time. If it cannot connect, the test stops and shows why.'],
  globalping: ['Choose a test type, then enter its target.', 'Add locations using the presets or search the online directory. Remove them from the selected list.', 'Choose up to 10 remote probes across your selected locations. Ping, DNS and HTTPS also run from this PC.'],
  speed: ['Choose a server, then select Run speed test.', 'Watch the download and upload phases, or cancel at any time.'],
  limits: ['Right-click an app in Applications and choose Set bandwidth limits.', 'Set download, upload or a shared total. Return here to reset individual limits or all of them.']
};
for (const button of $$('[data-kit]')) {
  const term = document.createElement('dt');
  const explanation = document.createElement('dd');
  term.textContent = $('strong',button).textContent;
  button.title = $('span',button).textContent;
  explanation.textContent = toolGuides[button.dataset.kit].join(' ');
  $('#helpToolList').append(term, explanation);
}
let kitView = '';
function showToolkit(view) {
  if (kitView !== view) {
    ++toolState.seq;
    toolState.ip = '';
    $('#toolGo').disabled = false;
    $('#toolPanel')._diag?.stop(true);
    $('#toolPanel').hidden = $('#toolResolved').hidden = true;
    $('#toolEmpty').hidden = false;
    clearToolBatch();
  }
  kitView = view;
  const local = kitLabels[view];
  for (const button of $$('[data-kit]')) button.setAttribute('aria-pressed', button.dataset.kit === view);
  $('#toolPlaceholder').hidden = !!view;
  $('#toolLocal').hidden = !local;
  $('#toolPortField').hidden = $('#toolPort').disabled = view !== 'tcp';
  $('#toolGlobal').hidden = view !== 'globalping';
  $('#toolSpeed').hidden = view !== 'speed';
  $('#toolLimits').hidden = view !== 'limits';
  if (local) {
    $('#toolGo').textContent = local[0];
    $('#toolSamplesField').hidden = view === 'trace';
    $('#toolSamplesLabel').textContent = view === 'mtr' ? 'Rounds' : view === 'tcp' ? 'Connections' : 'Pings';
    $('#toolSamples').value = view === 'mtr' ? '10' : '4';
    sampleSelect.dispatchEvent(new Event('change'));
    $('#toolTarget').placeholder = view === 'ping' ? 'IP or hostname; separate up to 3 with commas' : 'IP address or hostname';
    $('#toolEmpty').querySelector('strong').textContent = local[0];
    $('#toolEmpty').querySelector('span').textContent = local[1];
  }
  if (view === 'globalping') {
    if (!$('#compareTarget').value) $('#compareTarget').value = $('#toolTarget').value.trim() || toolState.ip;
    loadProbeDirectory();
  }
  if (view === 'limits') loadLimitChoices();
}
$$('[data-kit]').forEach(button => button.onclick = () => {
  showToolkit(button.dataset.kit);
  if (innerWidth <= 820) requestAnimationFrame(() => $('.tool-workspace:not([hidden])')?.scrollIntoView({block:'nearest'}));
});
showToolkit(kitView || 'ping');

const suggestedProbes = [
  ['ZA','Durban'],['ZA','Cape Town'],['ZA','Johannesburg'],['GB','London'],['DE',''],
  ['NL','Amsterdam'],['SG','Singapore'],['JP',''],['BR',''],['US','New York'],['US','Ashburn'],
  ['US','Chicago'],['US','Dallas'],['US','Los Angeles'],['US','Seattle'],['US','Miami'],['CN',''],['AU','']
].map(([country,city]) => ({country,city}));
const countryNames = new Intl.DisplayNames(['en'],{type:'region'});
function probeLabel({country,city,magic}) {
  if (magic) return magic.split("+")[0]+" in "+(countryNames.of(magic.slice(-2)) || magic.slice(-2));
  const name = country === 'US' ? 'USA' : countryNames.of(country);
  return city && city !== 'Singapore' ? city+', '+name : name;
}
const probeKey = p => p.magic || p.country+'|'+p.city.toLowerCase();
const chosenProbes = new Map();
let globalMethod = 'ping';
const probeTotal = $('#probeTotal');
for (let count=1; count<=10; count++) probeTotal.add(new Option(String(count),String(count)));
probeTotal.value = '3';
let directory = [];
let directoryState = 'idle';
let comparisonRunning = false;
let directoryAt = 0;
async function loadProbeDirectory() {
  if (directoryState === 'loading' || Date.now()-directoryAt < 120000) return;
  directoryState = 'loading';
  renderProbeChoices();
  try {
    directory = await api('/api/globalping/places');
    directoryAt = Date.now();
    directoryState = 'ready';
  } catch { directoryState = 'unavailable'; }
  renderProbeChoices();
}
function renderProbeChoices() {
  const query = $('#compareLocation').value.trim().toLowerCase();
  const filter = query.toUpperCase().replace(/^FROM\s+/,'').replace(/^"([^"]+)"$/,'$1').replace(/\s*\+\s*/g,'+');
  const asn = /^AS([1-9]\d{0,9})\+[A-Z]{2}$/.exec(filter);
  const combined = asn && Number(asn[1]) <= 4294967295;
  const source = query ? [...suggestedProbes,...directory] : suggestedProbes;
  const matches = combined ? [{magic:filter}] : [...new Map(source.map(p => [probeKey(p),p])).values()]
    .filter(p => !query || probeLabel(p).toLowerCase().includes(query) || p.country.toLowerCase() === query)
    .slice(0,30);
  const online = new Map(directory.map(p => [probeKey(p),p.online]));
  probeTotal.syncPicker?.();
  const total = Number(probeTotal.value);
  const count = chosenProbes.size;
  const invalid = count > total;
  $('#probeCount').textContent = count + (count === 1 ? ' location' : ' locations')+' selected';
  $('#compareRun').disabled = !count || invalid || comparisonRunning;
  $('#clearProbes').hidden = !count;
  $('#probeDirectoryStatus').textContent = combined ? 'Both network and country must match. Availability is checked when you run.'
    : query.includes('+') ? 'Use a network and two-letter country code, for example AS8075+ZA.'
    : directoryState === 'loading' ? 'Checking probe availability…'
    : directoryState === 'unavailable' ? 'Live availability unavailable. You can still use presets.'
    : query && !matches.length ? 'No matching city or country with known probes.' : '';
  $('#probeActionStatus').textContent = !count ? 'Select at least one location.' : invalid ? 'Increase the remote probe count or remove a location.' : ['ping','dns','http'].includes(globalMethod) ? 'This PC + '+total+' remote '+(total === 1 ? 'probe' : 'probes') : '';
  const available = $('#probeChoices');
  available.replaceChildren();
  for (const place of matches) {
    const key = probeKey(place), added = chosenProbes.has(key);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    const name = probeLabel(place);
    const availability = !place.magic && directoryState === 'ready' ? ' · '+(online.get(key) || 0)+' online' : '';
    button.textContent = (added ? '✓ ' : '+ ')+name+availability;
    button.disabled = added;
    button.onclick = () => {
      if (chosenProbes.size >= 10) { toast('Select up to 10 locations'); return; }
      chosenProbes.set(key,place);
      $('#compareLocation').value = '';
      if (chosenProbes.size > Number(probeTotal.value)) probeTotal.value = String(chosenProbes.size);
      renderProbeChoices();
      $('#compareLocation').focus({preventScroll:true});
    };
    available.append(button);
  }
  $('#selectedProbes').replaceChildren(...[...chosenProbes.values()].map(place => {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = probeLabel(place);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn sm';
    button.textContent = 'Remove';
    button.setAttribute('aria-label','Remove '+probeLabel(place));
    button.onclick = () => {
      chosenProbes.delete(probeKey(place));
      renderProbeChoices();
      $('#compareLocation').focus({preventScroll:true});
    };
    li.append(label,button);
    return li;
  }));
}
renderProbeChoices();
probeTotal.onchange = renderProbeChoices;
$('#clearProbes').onclick = () => { chosenProbes.clear(); $('#compareLocation').value=''; renderProbeChoices(); };
$('#compareLocation').oninput = renderProbeChoices;
$('#compareLocation').onkeydown = e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('#probeChoices button:not(:disabled)')?.click();
  }
};
const globalMethods = {
  ping: ['Run ping comparison','Compare latency and packet loss with this PC.','Public IP or hostname'],
  traceroute: ['Run traceroute','See the hops from each remote probe to the destination.','Public IP or hostname'],
  mtr: ['Run MTR','See per-hop latency and loss from each remote probe.','Public IP or hostname'],
  dns: ['Look up DNS','Compare answers from the probes’ DNS resolvers.','Domain name'],
  http: ['Test HTTPS','Check response status and timing with an HTTPS HEAD request.','Public hostname']
};
for (const button of $$('#globalMethods [data-method]')) {
  button.onclick = () => {
    globalMethod = button.dataset.method;
    renderProbeChoices();
    for (const option of $$('#globalMethods button')) option.setAttribute('aria-pressed', option === button);
    const [label,description,target] = globalMethods[globalMethod];
    $('#compareRun').textContent = label;

    $('#globalMethodNote').textContent = description;
    $('#globalTargetLabel').textContent = target;
    $('#compareTarget').placeholder = globalMethod === 'dns' || globalMethod === 'http' ? 'e.g. example.com' : 'e.g. 9.9.9.9';
    $('#globalRecordField').hidden = globalMethod !== 'dns';
    $('#globalPathField').hidden = globalMethod !== 'http';
  };
}
// Keep the original probe output intact for selection and copying.
function probeTerminal(response, source, status, raw) {
  const item = document.createElement('details');
  item.className = 'probe-result';
  const heading = document.createElement('summary');
  heading.innerHTML = '<span></span><small></small>' + CHEVRON;
  $('span',heading).textContent = source;
  $('small',heading).textContent = status;
  const bar = document.createElement('div');
  bar.className = 'probe-prompt';
  const prompt = document.createElement('span');
  const method = response.kind === 'http' ? 'https' : response.kind;
  prompt.textContent = '$ ' + method + ' ' + response.target;
  bar.append(prompt);
  if (raw) {
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'btn sm';
    copy.innerHTML = ICON_COPY + '<span>Copy</span>';
    copy.setAttribute('aria-label','Copy output from ' + source);
    copy.onclick = async () => {
      if (await copyText(raw)) flashDone(copy);
      else toast('Could not copy output');
    };
    bar.append(copy);
  }
  const output = document.createElement('pre');
  const lines = (raw || 'This probe returned no output.').split('\n');
  for (const [index,line] of lines.entries()) {
    const row = document.createElement('span');
    if (/\b(error|failed|timeout|timed out|unreachable|refused|servfail|nxdomain)\b|HTTP\/\S+ [45]\d\d|(?:^|\s)[1-9]\d*(?:\.\d+)?% packet loss/i.test(line)) row.className = 'term-error';
    else if (/bytes from|reply from|HTTP\/\S+ 2\d\d|\sIN\s+(A|AAAA|CNAME|MX|TXT|NS)\s/i.test(line)) row.className = 'term-reply';
    else if (/^(?:PING |traceroute |rtt |round-trip |;;|[ \t]*\d+[.)]?\s)/i.test(line)) row.className = 'term-info';
    row.textContent = (index ? '\n' : '') + line;
    output.append(row);
  }
  item.append(heading,bar,output);
  return item;
}

$('#compareForm').onsubmit = async e => {
  e.preventDefault();
  const out = $('#compareResults');
  if (comparisonRunning || !chosenProbes.size || chosenProbes.size > Number(probeTotal.value)) return;
  comparisonRunning = true;
  renderProbeChoices();
  out.closest('.comparison-output').scrollTop = 0;
  $('.comparison-output h3').textContent = $('#globalMethods [aria-pressed="true"]').textContent.trim() + ' comparison';
  out.textContent = 'Waiting for Globalping probes…';
  try {
    const response = await post('/api/compare-pings', JSON.stringify({
      target: $('#compareTarget').value,
      kind: globalMethod,
      record: $('#globalRecord').value,
      path: $('#globalPath').value || '/',
      count: Number(probeTotal.value),
      locations: [...chosenProbes.values()]
    }), 'application/json');
    const summary = document.createElement('p');
    summary.textContent = (response.kind === 'http' ? 'HTTPS' : response.kind.toUpperCase()) + ' · ' + response.target;
    out.replaceChildren(summary);
    const results = response.remote || [];
    const tally = document.createElement('p');
    tally.className = 'row-note';
    const localLabel = response.local ? 'This PC + ' : '';
    tally.textContent = localLabel+results.length+' of '+response.requested+' requested remote probes'+
      (results.length < response.requested ? ' · Globalping returned fewer results for the selected locations.' : '');
    out.append(tally);
    if (response.kind === 'ping') renderPingComparison(out,response);
    const entries = response.local && response.kind !== 'ping' ? [{probe:{city:'This PC'},result:response.local}, ...results] : results;
    for (const {probe,result} of entries) {
      const source = [probe?.city,probe?.country,probe?.network].filter(Boolean).join(' · ');
      const timing = Number.isFinite(result?.timings?.total) ? Math.round(result.timings.total)+' ms' : '';
      const summaryParts = [];
      if (response.kind === 'dns') {
        const answers = result?.answers?.length;
        summaryParts.push(result?.statusCodeName, answers != null ? answers+' '+(answers === 1 ? 'answer' : 'answers') : '', timing);
      } else if (response.kind === 'http') {
        summaryParts.push(result?.statusCode ? 'HTTP '+result.statusCode : '', timing);
      } else if (Array.isArray(result?.hops)) {
        summaryParts.push(result.hops.length+' hops');
      }
      const details = summaryParts.filter(Boolean).join(' · ');
      const item = probeTerminal(response, source || 'Remote probe', details || result?.status || 'No result', result?.rawOutput);
      const local = response.local === result;
      item.classList.toggle('probe-local', local);
      item.open = local || result === results[0]?.result;
      out.append(item);
    }
  } catch (err) {
    out.textContent = err.message;
  } finally {
    comparisonRunning = false;
    renderProbeChoices();
  }
};

function renderPingComparison(out,response) {
  const table = document.createElement('table');
  table.className = 'mini';
  table.innerHTML = '<thead><tr><th>Source</th><th>Avg RTT</th><th>Loss</th></tr></thead>';
  const body = table.createTBody();
  const bars = [];
  function row(name, avg, loss) {
    const tr = body.insertRow();
    tr.insertCell().textContent = name;
    const cell = tr.insertCell();
    cell.textContent = Number.isFinite(avg) ? fmtMs(avg) + ' ms' : '—';
    if (Number.isFinite(avg)) bars.push({cell,avg});
    tr.insertCell().textContent = Number.isFinite(loss) ? loss.toFixed(0) + '%' : '—';
  }
  const replies = response.local.filter(ms => ms >= 0);
  row('This PC', replies.length ? replies.reduce((a,b) => a+b,0) / replies.length : null,
    response.local.length ? 100 * (1-replies.length/response.local.length) : null);
  for (const {probe, result} of response.remote || []) {
    const source = [probe?.city, probe?.country, probe?.network].filter(Boolean).join(' · ');
    row(source || 'Remote probe', result?.stats?.rcv ? result.stats.avg : null, result?.stats?.loss);
  }
  const peak = Math.max(1,...bars.map(b => b.avg));
  for (const {cell,avg} of bars) {
    const bar = document.createElement('span');
    bar.className = 'comparison-bar';
    bar.style.setProperty('--length',100 * avg / peak + '%');
    cell.prepend(bar);
  }
  out.append(table);
}

const limitDialog = $('#limitDialog');
let limitURL = '';
const rateUnits = {Kbps:1,Mbps:1000,MBps:8000};
const limitRate = $('#limitRate'), limitUnit = $('#limitUnit');
let unitMultiplier = rateUnits.Mbps;
function syncLimitUnit() {
  const current = limitRate.valueAsNumber * unitMultiplier;
  unitMultiplier = rateUnits[limitUnit.value];
  limitRate.min = String(10/unitMultiplier);
  limitRate.max = String(1000000/unitMultiplier);
  if (Number.isFinite(current)) limitRate.value = String(Number((current/unitMultiplier).toPrecision(10)));
}
limitUnit.onchange = () => {
  const before = unitMultiplier;
  syncLimitUnit();
  for (const el of [$('#limitDown'), $('#limitTotal')]) {
    el.min = limitRate.min;
    el.max = limitRate.max;
    if (Number.isFinite(el.valueAsNumber)) el.value = String(Number((el.valueAsNumber * before / unitMultiplier).toPrecision(10)));
  }
};
limitUnit.onchange();
// The server advertises whether the three-direction limiter is available.
const appLimits = () => !!state.status?.appLimits;
const canLimit = app => appLimits() ? !!app : state.status?.os === 'windows' && !!app?.path;
const limitText = l => [['↓', l.downKbps], ['↑', l.kbps], ['Total', l.totalKbps]].filter(x => x[1]).map(([k, v]) => k + ' ' + uploadLimitRate(v)).join(' · ');
function setupLimitUI() {
  if (!appLimits() || limitDialog.dataset.full) return;
  limitDialog.dataset.full = '1';
  $('#limitUnavailable').hidden = true;
  $('#limitDownField').hidden = $('#limitTotalField').hidden = false;
  limitRate.required = false;
  limitRate.placeholder = 'No limit';
  $('#limitHelp').textContent = 'Total caps download and upload together. Blank fields are unlimited. Limits end when Packet Trail closes. ' +
    (state.status.os === 'windows' ? 'Applying a limit loads the WinDivert driver as administrator. New connections may briefly exceed the cap. Shared ports and localhost are excluded.' :
    'macOS asks for an administrator password for the first limit. The first connection to a new server can run faster for a moment.');
  $('#appMenuLimit').textContent = 'Set bandwidth limits';
  $('#uploadLimit').textContent = 'Edit limits';
  $('#limitsKitNote').textContent = 'Manage download, upload and total limits';
  $('[data-kit="limits"]').title = $('#limitsKitNote').textContent;
  $('#resetLimitsTitle').textContent = 'Reset all bandwidth limits?';
  $('#limitRemove').textContent = 'Remove limits';
  $('#limitsIntro').innerHTML = 'Right-click an application and choose <strong>Set bandwidth limits</strong>. Limits end when Packet Trail closes.';
}
function showLimit(result) {
  if (appLimits()) {
    const text = limitText(result);
    $('#limitState').textContent = text ? 'Active limit · ' + text : 'No limits';
    for (const [el, v] of [[$('#limitDown'), result.downKbps], [limitRate, result.kbps], [$('#limitTotal'), result.totalKbps]]) el.value = v ? String(v / unitMultiplier) : '';
    $('#limitApply').disabled = false;
    $('#limitRemove').disabled = !text;
    return;
  }
  const kbps = result.kbps;
  const value = kbps / unitMultiplier;
  $('#limitState').textContent = kbps ? 'Active limit · '+value.toLocaleString(undefined,{maximumFractionDigits:6})+' '+limitUnit.value : 'No upload limit';
  limitRate.value = kbps ? String(value) : '';
  $('#limitApply').disabled = false;
  $('#limitRemove').disabled = !kbps;
}
async function openTrafficLimit(key, name) {
  setupLimitUI();
  limitURL = '/api/traffic-limit?app='+encodeURIComponent(key);
  $('#limitApp').textContent = name;
  $('#limitRate').value = $('#limitDown').value = $('#limitTotal').value = '';
  $('#limitState').textContent = appLimits() ? 'Reading limits…' : 'Reading Windows QoS policy…';
  $('#limitApply').disabled = $('#limitRemove').disabled = true;
  limitDialog.showModal();
  const url = limitURL;
  try {
    const result = await api(url);
    if (url === limitURL && limitDialog.open) showLimit(result);
  } catch (err) {
    if (url === limitURL && limitDialog.open) $('#limitState').textContent = err.message;
  }
}
$('#uploadLimit').onclick = $('#detailRemoveRule').onclick = () => openTrafficLimit(state.app,state.appName);
tables.apps.el.addEventListener('click', e => {
  const button = e.target.closest('[data-upload-rule]');
  const row = button && tables.apps.ents.get(button.closest('tr').dataset.key)?.row;
  if (row) openTrafficLimit(row.key, row.name);
});
function updateDetailRule(app) {
  setupLimitUI();
  $('#detailRules').hidden = !canLimit(app) || (!appLimits() && !/\.exe$/i.test(app.path));
  const cap = uploadLimits.get(limitKey(app));
  $('#detailRemoveRule').hidden = !cap;
  $('#detailRules').classList.toggle('has-limit', !!cap);
  $('#detailRuleStatus').textContent = appLimits() ? (cap ? limitText(cap) : 'No limits') : cap ? 'Active upload cap · '+uploadLimitRate(cap) : 'No upload cap';
}
async function refreshUploadRules() {
  let limits = [], failed;
  try { limits = await api('/api/traffic-limits'); }
  catch (err) {
    if (!appLimits()) throw err;
    failed = err; // the limits are gone, so do not keep showing them
  }
  uploadLimits.clear();
  for (const limit of limits) {
    if (appLimits()) uploadLimits.set('app:' + limit.id, limit);
    else if (limit.path) uploadLimits.set(limitPathKey(limit.path), limit.kbps);
  }
  $('#limitsActive').hidden = !uploadLimits.size;
  $('#limitsActive').textContent = uploadLimits.size + (uploadLimits.size === 1 ? ' limit active' : ' limits active');
  // Make room for the limit, so that it does not push the name out of view.
  const nameCol = tables.apps.cols.find(c => c.key === 'name');
  const width = uploadLimits.size ? 320 : undefined;
  if (nameCol.width !== width) {
    nameCol.width = width;
    refreshColumns(tables.apps);
  } else tables.apps.render();
  updateDetailRule(tables.apps.ents.get(state.app)?.row);
  if (failed) throw failed;
  return limits;
}
const activeLimits = $('#activeLimits');
const limitsReset = $('#limitsReset');
let updatingLimits = false, activeLimitCount = 0;
async function loadLimitChoices() {
  const status = $('#limitListStatus');
  limitsReset.disabled = true;
  activeLimitCount = 0;
  activeLimits.replaceChildren();
  status.textContent = 'Reading active policies…';
  try {
    const limits = await refreshUploadRules();
    status.textContent = limits.length ? limits.length+(appLimits() ? ' active ' : ' active upload ')+(limits.length === 1 ? 'limit' : 'limits') : 'No active Packet Trail limits.';
    activeLimitCount = limits.length;
    limitsReset.disabled = !activeLimitCount;
    activeLimits.classList.toggle('directional',appLimits());
    if (limits.length && appLimits()) {
      activeLimits.innerHTML = '<li class="limit-head"><strong>Application</strong><span>Download</span><span>Upload</span><span>Total</span></li>';
    }
    for (const limit of limits) {
      const item = document.createElement('li');
      const label = document.createElement('strong');
      label.textContent = limit.app || limit.path?.split(/[\\/]/).pop() || limit.id;
      label.title = limit.path || '';
      const rate = document.createElement('span');
      rate.textContent = appLimits() ? limitText(limit) : uploadLimitRate(limit.kbps) + ' upload';
      const button = document.createElement('button');
      button.className = 'btn';
      button.textContent = 'Reset';
      button.onclick = () => resetTrafficLimits({id:limit.id});
      if (appLimits()) {
        item.append(label);
        for (const value of [limit.downKbps,limit.kbps,limit.totalKbps]) {
          const field = document.createElement('span');
          field.textContent = value ? uploadLimitRate(value) : '—';
          item.append(field);
        }
        const edit = document.createElement('button');
        edit.className = 'btn';
        edit.textContent = 'Edit';
        edit.onclick = () => openTrafficLimit(limit.id,label.textContent);
        item.append(edit,button);
      } else item.append(label,rate,button);
      activeLimits.append(item);
    }
  } catch (err) { status.textContent = err.message; }
}
async function resetTrafficLimits(payload) {
  if (updatingLimits) return;
  updatingLimits = true;
  try {
    await post('/api/traffic-limits/reset',JSON.stringify(payload),'application/json');
    await loadLimitChoices();
  } catch (err) { toast(err.message); }
  finally { updatingLimits = false; }
}
$('#limitsActive').onclick = () => { setTab('tools'); showToolkit('limits'); };
$('#limitsRefresh').onclick = loadLimitChoices;
$('#limitsApplications').onclick = () => setTab('apps');
const resetLimitsDialog = $('#resetLimitsDialog');
limitsReset.onclick = () => {
  if (!activeLimitCount) return;
  $('#resetLimitsCount').textContent = 'This will remove '+activeLimitCount+(appLimits() ? ' Packet Trail ' : ' Packet Trail upload ')+(activeLimitCount === 1 ? 'limit.' : 'limits.');
  resetLimitsDialog.returnValue = 'cancel';
  resetLimitsDialog.showModal();
};
resetLimitsDialog.addEventListener('close', () => {
  if (resetLimitsDialog.returnValue === 'reset') resetTrafficLimits({all:true});
});

const rowMenu = $('#appRowMenu');
let menuApp = null, menuAnchor = null;
function dismissAppMenu(restoreFocus = false) {
  rowMenu.hidden = true;
  if (restoreFocus) menuAnchor?.focus({preventScroll:true});
}
function showAppMenu(e) {
  const row = e.target.closest('tr[data-key]');
  const app = row && tables.apps.rows.find(r => r.key === row.dataset.key.split('\n')[0]);
  if (!canLimit(app)) return;
  setupLimitUI();
  e.preventDefault();
  menuApp = app;
  menuAnchor = row;
  rowMenu.hidden = false;
  const rect = row.getBoundingClientRect();
  const x = e.clientX || rect.left+12, y = e.clientY || rect.bottom;
  rowMenu.style.left = Math.max(8,Math.min(x,innerWidth-rowMenu.offsetWidth-8))+'px';
  rowMenu.style.top = Math.max(8,Math.min(y,innerHeight-rowMenu.offsetHeight-8))+'px';
  $('#appMenuLimit').focus();
}
tables.apps.el.addEventListener('contextmenu',showAppMenu);
tables.apps.el.addEventListener('keydown',e => {
  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) showAppMenu(e);
});
document.addEventListener('pointerdown',e => {
  if (!rowMenu.hidden && !rowMenu.contains(e.target)) dismissAppMenu();
});
window.addEventListener('resize',() => dismissAppMenu());
rowMenu.onkeydown = e => {
  if (e.key === 'Escape') { e.stopPropagation(); dismissAppMenu(true); }
};
$('#appMenuLimit').onclick = () => { dismissAppMenu(); openTrafficLimit(menuApp.key,menuApp.name); };
$('#appMenuManage').onclick = () => { dismissAppMenu(); setTab('tools'); showToolkit('limits'); };

const processMenu = $('#processRowMenu');
const processDialog = $('#endProcessDialog');
let selectedProcess, processAnchor;
function closeProcessMenu(restoreFocus = false) {
  processMenu.hidden = true;
  if (restoreFocus) processAnchor?.focus({preventScroll:true});
}
function showProcessMenu(e) {
  const windows = state.status?.os === 'windows';
  const row = e.target.closest('tr[data-key]');
  const proc = row && tables.procs.ents.get(row.dataset.key)?.row;
  if (!proc) return;
  e.preventDefault();
  // A right-click in WebKit selects the word under the pointer, which would
  // leave the table paused behind the menu.
  if (e.type === 'contextmenu') window.getSelection()?.removeAllRanges();
  if (state.status?.capture?.backend === 'demo') {
    toast('Open Packet Trail in live mode to end processes.');
    return;
  }
  const members = proc.members || [proc];
  // Freeze the identities at menu open. Never resolve by name after confirmation.
  const targets = members.filter(p => p.created && p.created !== '0' && Number.isInteger(p.pid) && p.pid > (windows ? 4 : 1))
    .map(({pid,created}) => ({pid,created}));
  if (!targets.length) { toast('This process is unavailable or protected.'); return; }
  if (proc.members && /^(svchost|csrss|wininit|winlogon|lsass|services|smss|dwm|conhost|system|packettrail|launchd|windowserver|loginwindow|systemd|init|gnome-shell)(\.exe)?$/i.test(proc.name)) {
    toast('Select an individual process for this system group.');
    return;
  }
  selectedProcess = {name:proc.name, path:proc.path || proc.name, group:!!proc.members, targets, skipped:members.length-targets.length};
  $('#endProcessMenu').textContent = proc.members ? 'End process group ('+targets.length+')' : 'End process';
  processAnchor = row;
  processMenu.hidden = false;
  const rect = row.getBoundingClientRect();
  processMenu.style.left = Math.max(8,Math.min(e.clientX || rect.left+12,innerWidth-processMenu.offsetWidth-8))+'px';
  processMenu.style.top = Math.max(8,Math.min(e.clientY || rect.bottom,innerHeight-processMenu.offsetHeight-8))+'px';
  $('#endProcessMenu').focus();
}
tables.procs.el.addEventListener('contextmenu',showProcessMenu);
tables.procs.el.addEventListener('click',e => { if (e.target.closest('.proc-more')) showProcessMenu(e); });
$('#copyProcessPath').onclick = async () => {
  closeProcessMenu(true);
  if (await copyText(selectedProcess.path)) toast('Copied '+selectedProcess.path);
};
tables.procs.el.addEventListener('keydown',e => {
  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) showProcessMenu(e);
});
document.addEventListener('pointerdown',e => {
  if (!processMenu.hidden && !processMenu.contains(e.target)) closeProcessMenu();
});
window.addEventListener('resize',() => closeProcessMenu());
processMenu.onkeydown = e => {
  if (e.key === 'Escape') { e.stopPropagation(); closeProcessMenu(true); }
};
$('#endProcessMenu').onclick = () => {
  closeProcessMenu();
  const {group,name,targets,skipped} = selectedProcess;
  $('#endProcessTitle').textContent = group ? 'End process group?' : 'End process?';
  $('#endProcessIdentity').textContent = name+' ('+(group ? 'PIDs ' : 'PID ')+targets.map(p=>p.pid).join(', ')+')'+
    (skipped ? ' · '+skipped+' unavailable and excluded' : '');
  $('button[value=force]',processDialog).hidden = state.status?.os === 'windows';
  $('button[value=end]',processDialog).textContent = group ? 'End group ('+targets.length+')' : 'End process';
  processDialog.returnValue = 'cancel';
  processDialog.showModal();
};
processDialog.addEventListener('close', async () => {
  const process = selectedProcess;
  const force = processDialog.returnValue === 'force';
  if ((processDialog.returnValue !== 'end' && !force) || !process) {
    processAnchor?.focus({preventScroll:true});
    return;
  }
  let sent = 0;
  const failed = [];
  for (const target of process.targets) {
    try {
      await post('/api/system/end-process',JSON.stringify(force ? {...target,force} : target),'application/json');
      sent++;
    } catch (err) { failed.push({pid:target.pid,reason:err.message}); }
  }
  if (!process.group) toast(failed[0]?.reason || 'End request sent for PID '+process.targets[0].pid);
  else toast(process.name+' · End requests sent for '+sent+' of '+process.targets.length+
    (failed.length ? ' · '+failed.length+' failed. PID '+failed[0].pid+' · '+failed[0].reason : ''));
  invalidate('system');
});

const speedRun = $('#speedRun'), speedCancel = $('#speedCancel');
const speedServer = $('#speedServer');
const speedHost = $('#speedHost'), speedPort = $('#speedPort');
const speedHistory = [];
function updateSpeedServer() {
  const custom = speedServer.value === 'custom';
  const cloudflare = speedServer.value === 'cloudflare';
  $('#speedCustom').hidden = !custom;
  $('#speedServerAddress').hidden = custom;
  $('#speedServerAddress').textContent = cloudflare ? 'speed.cloudflare.com' : speedServer.value + ':5201';
  $('#speedModeNote').textContent = cloudflare
    ? 'Sampled throughput (90th percentile) · 7 transfers each way · 62 MB total'
    : 'iperf3 runs for 10 seconds per direction. Data use depends on your connection.';
}
updateSpeedServer();
speedServer.onchange = () => {
  updateSpeedServer();
  $('#speedEdge').hidden = true;
};
function recordSpeedResult(server, endpoint) {
  speedHistory.unshift([server,endpoint,$('#speedDown').textContent,$('#speedUp').textContent]);
  if (speedHistory.length > 6) speedHistory.pop();
  const history = $('#speedHistory');
  history.hidden = false;
  history.innerHTML = '<h3>Recent tests</h3><div class="scroll"><table><thead><tr><th>Server</th><th>Endpoint</th><th>Download</th><th>Upload</th></tr></thead><tbody>'+
    speedHistory.map(row => '<tr>'+row.map(value => '<td>'+esc(value)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
let speedAbort;
speedCancel.onclick = () => speedAbort?.abort();
speedRun.onclick = async () => {
  const iperf = speedServer.value !== 'cloudflare';
  const custom = speedServer.value === 'custom';
  if (custom && (!speedHost.reportValidity() || !speedPort.reportValidity())) return;
  if (custom && !speedHost.value.trim()) { speedHost.focus(); toast('Enter an iperf3 hostname or IP address'); return; }
  const host = speedHost.value.trim();
  const port = speedPort.value;
  const serverName = speedServer.selectedOptions[0].textContent;
  $('#speedLatencyMetric').hidden = iperf;
  const status = $('#speedPhase');
  const bars={download:$('#downloadProgress'),upload:$('#uploadProgress')};
  for(const bar of Object.values(bars)){bar.value=0;bar.hidden=true;}
  const live = $('#speedLive'), edge = $('#speedEdge');
  const trace = $('#speedTrace');
  const traces = {download:[],upload:[]};
  const stages = document.querySelectorAll('[data-speed-stage]');
  trace.setAttribute('hidden','');
  const lines = trace.querySelectorAll('polyline');
  for (const line of lines) line.removeAttribute('points');
  function setSpeedStage(phase) {
    for (const stage of stages) {
      if (stage.dataset.speedStage === phase) stage.setAttribute('aria-current','step');
      else stage.removeAttribute('aria-current');
    }
  }
  setSpeedStage('latency');
  const card = $('.speed-card');

  card.dataset.phase = 'latency';
  const method = $('#speedResultMethod');
  const endpoint = iperf ? ((host.includes(':') ? '[' + host.replace(/^\[|\]$/g, '') + ']' : host) + ':' + port) : 'speed.cloudflare.com';
  const measurement = iperf ? 'iperf3 · average throughput' : '90th percentile · 7 transfers per direction';
  const showMethod = edgeCode => {
    method.textContent = endpoint + (edgeCode ? ' · ' + edgeCode : '') + ' · ' + measurement;
  };
  showMethod('');
  method.hidden = false;

  speedAbort = new AbortController();
  speedRun.disabled = speedServer.disabled = speedHost.disabled = speedPort.disabled = true;
  $('#speedDownTime').textContent = $('#speedUpTime').textContent = '';
  speedCancel.hidden = false;
  edge.hidden = true;

  live.textContent = '';
  for (const sel of ['#speedDown','#speedUp','#speedLatency']) $(sel).textContent = '—';
  const labels = {latency:'Measuring HTTP response',download:'Downloading test data',upload:'Uploading test data',done:'Test complete'};
  function update(event) {
    if (event.phase === 'error') throw Error(event.message);
    setSpeedStage(event.phase);
    card.dataset.phase = event.phase;
    const samples = traces[event.phase];
    if (samples && Number.isFinite(event.mbps)) {
      samples.push({rate:event.mbps, progress:event.duration ? Math.min(1,event.seconds/event.duration) : event.total ? event.bytes/event.total : 1});
      if (samples.length > 80) samples.splice(1,1);
      trace.removeAttribute('hidden');
      const peak = Math.max(10,...Object.values(traces).flat().map(sample => sample.rate));
      const step = 10 ** Math.floor(Math.log10(peak));
      const max = Math.ceil(peak / step) * step;
      $('#speedAxisMax').textContent = max + ' Mbps';
      $('#speedAxisMid').textContent = max / 2;
      for (const [i,values] of Object.values(traces).entries()) {
        const points = values.length === 1 ? [{rate:0,progress:0},...values] : values;
        lines[i].setAttribute('points',points.map(point => (500*point.progress)+','+(100-100*point.rate/max)).join(' '));
      }
    }
    const label = event.downloadRejected
      ? (event.phase === 'done' ? 'Upload complete · Cloudflare blocked the download (HTTP 403)' : 'Cloudflare blocked the download (HTTP 403) · Testing upload')
      : labels[event.phase] || 'Testing';
    if (status.textContent !== label) status.textContent = label;
    const progress=bars[event.phase];
    if(progress){
      progress.hidden=false;
      if(iperf && !Number.isFinite(event.seconds)) progress.removeAttribute('value');
    }
    if(Number.isFinite(event.downloadMbps)) bars.download.value=100;
    if(event.downloadRejected) bars.download.hidden=true;
    if(Number.isFinite(event.uploadMbps)) bars.upload.value=100;
    if (event.edge) { showMethod(event.edge); edge.textContent = 'Edge · '+event.edge; edge.hidden = false; }
    if (Number.isFinite(event.httpMs)) $('#speedLatency').textContent = Math.round(event.httpMs)+' ms';
    if (event.downloadRejected) $('#speedDownTime').textContent = 'Blocked by Cloudflare (HTTP 403)';
    // Show the current rate while a direction runs; its result replaces it below.
    if (samples && Number.isFinite(event.mbps)) $(event.phase === 'download' ? '#speedDown' : '#speedUp').textContent = event.mbps.toFixed(2)+' Mbps';
    if (Number.isFinite(event.downloadMbps)) $('#speedDown').textContent = event.downloadMbps.toFixed(2)+' Mbps';
    if (Number.isFinite(event.uploadMbps)) $('#speedUp').textContent = event.uploadMbps.toFixed(2)+' Mbps';
    if (Number.isFinite(event.downloadSeconds)) $('#speedDownTime').textContent = event.downloadSeconds.toFixed(1)+' s measured';
    if (Number.isFinite(event.uploadSeconds)) $('#speedUpTime').textContent = event.uploadSeconds.toFixed(1)+' s measured';
    if (event.phase === 'upload' && !event.bytes) progress.value = 0;
    if (progress && event.total && event.bytes != null) {
      progress.value = event.duration ? Math.min(100,100*event.seconds/event.duration) : 100*event.bytes/event.total;
      live.textContent = (event.duration ? Math.min(event.seconds,event.duration).toFixed(1)+' / '+event.duration.toFixed(0)+' s' : fmtBytes(event.bytes)+' / '+fmtBytes(event.total))+' · '+event.mbps.toFixed(1)+' Mbps';
    } else if (progress && event.duration) {
      progress.value = Math.min(100,100*event.seconds/event.duration);
      live.textContent = event.seconds+' / '+event.duration+' s';
    } else live.textContent = '';
    if(!iperf && progress && event.total && event.bytes!=null){
      const sample=event.bytes<=4e6 ? Math.ceil(event.bytes/1e6) : 4+Math.ceil((event.bytes-4e6)*3/(event.total-4e6));
      live.textContent=Math.max(1,Math.min(7,sample))+' of 7 transfers · '+event.mbps.toFixed(1)+' Mbps';
    }
    return event.phase === 'done';
  }
  try {
    const response = await fetch('/api/speed-test?'+new URLSearchParams(iperf ? {mode:'sustained',server:'iperf3',host,port} : {mode:'sampled'}),{method:'POST',headers:{'X-PacketTrail':'1'},signal:speedAbort.signal});
    if (!response.ok) throw Error((await response.json()).error || 'Could not start the speed test.');
    const reader=response.body.getReader();
    const decoder=new TextDecoder();
    let buffer='',completed=false;
    try {
      for (;;) {
        const {value,done}=await reader.read();
        if (done) break;
        buffer+=decoder.decode(value,{stream:true});
        const lines=buffer.split('\n');
        buffer=lines.pop();
        for (const line of lines) if (line) completed=update(JSON.parse(line)) || completed;
      }
    } finally { await reader.cancel().catch(() => {}); }
    if (!completed) throw Error('The speed test ended before results were ready.');
    recordSpeedResult(!iperf ? serverName+' · 90th percentile' : serverName,iperf ? (host.includes(':') && !host.startsWith('[') ? '['+host+']' : host)+':'+port : 'speed.cloudflare.com'+(edge.hidden ? '' : ' ('+edge.textContent.replace('Edge · ','')+')'));
  } catch (err) {
    // A rate from an unfinished direction is not a result.
    for (const [time,value] of [['#speedDownTime','#speedDown'],['#speedUpTime','#speedUp']]) if (!$(time).textContent) $(value).textContent = '—';
    card.dataset.phase = ''; setSpeedStage(''); status.textContent = err.name === 'AbortError' ? 'Test cancelled' : err.message; }
  finally { speedAbort=undefined; speedRun.disabled=speedServer.disabled=speedHost.disabled=speedPort.disabled=false; speedCancel.hidden=true; }
};
$('#limitClose').onclick = () => limitDialog.close();
async function saveLimit(limit) {
  $('#limitApply').disabled = $('#limitRemove').disabled = true;
  $('#limitState').textContent = appLimits() ? (state.status.os === 'darwin' ? 'Applying. macOS may ask for your password…' : 'Applying limits…') : 'Updating Windows QoS policy…';
  const url = limitURL;
  try {
    const result = await post(url, JSON.stringify(limit), 'application/json');
    if (url === limitURL && limitDialog.open) showLimit(result);
    if (kitView === 'limits') loadLimitChoices();
    else refreshUploadRules().catch(() => {});
  }
  catch (err) {
    if (url !== limitURL || !limitDialog.open) return;
    try { showLimit(await api(url)); } catch { /* Reopen to retry. */ }
    $('#limitState').textContent = err.message;
  }
}
function readLimit() {
  const rate = el => Math.round((el.valueAsNumber || 0) * unitMultiplier);
  return appLimits() ? {kbps:rate(limitRate), downKbps:rate($('#limitDown')), totalKbps:rate($('#limitTotal'))} : {kbps:rate(limitRate)};
}
$('#limitForm').onsubmit = e => { e.preventDefault(); saveLimit(readLimit()); };
$('#limitRemove').onclick = () => saveLimit({kbps:0});

// Keep the select as the form value and use a top-layer list for the visible picker.
function compactPicker(select, label) {
  if (!HTMLElement.prototype.showPopover) return;
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'field compact-picker';
  trigger.setAttribute('aria-haspopup','listbox');
  trigger.setAttribute('aria-expanded','false');
  const menu = document.createElement('div');
  menu.className = 'compact-options';
  menu.id = 'picker-' + (select.id || select.closest('.toolbar')?.querySelector('[data-export]')?.dataset.export);
  menu.popover = 'auto';
  menu.setAttribute('role','listbox');
  menu.setAttribute('aria-label',label);
  trigger.setAttribute('aria-controls',menu.id);
  (select.closest('dialog') || document.body).append(menu);
  select.hidden = true;
  select.after(trigger);
  const sync = () => {
    trigger.textContent = select.selectedOptions[0]?.textContent || '';
    trigger.setAttribute('aria-label',label + ', ' + trigger.textContent);
    trigger.disabled = select.disabled;
    if (trigger.disabled) menu.hidePopover();
  };
  select.syncPicker = sync;
  select.addEventListener('change',sync);
  new MutationObserver(sync).observe(select,{attributes:true,attributeFilter:['disabled']});
  sync();
  const position = () => {
    const rect = trigger.getBoundingClientRect();
    const below = innerHeight - rect.bottom - 14, above = rect.top - 14;
    menu.style.minWidth = rect.width+'px';
    menu.style.maxHeight = Math.max(60,Math.min(320,Math.max(above,below)))+'px';
    menu.style.left = Math.max(6,Math.min(rect.left,innerWidth-menu.offsetWidth-6))+'px';
    menu.style.top = (below >= menu.offsetHeight || below >= above ? rect.bottom+5 : rect.top-menu.offsetHeight-5)+'px';
  };
  const close = () => { menu.hidePopover(); trigger.focus({preventScroll:true}); };
  const choose = index => {
    close();
    if (select.selectedIndex === index) return;
    select.selectedIndex = index;
    select.dispatchEvent(new Event('input',{bubbles:true}));
    select.dispatchEvent(new Event('change',{bubbles:true}));
  };
  function open() {
    menu.replaceChildren();
    for (const opt of select.options) {
      const item = document.createElement('div');
      item.setAttribute('role','option');
      item.setAttribute('aria-selected',String(opt.selected));
      item.textContent = opt.text;
      item.tabIndex = -1;
      item.onclick = () => choose(opt.index);
      menu.append(item);
    }
    menu.showPopover();
    trigger.setAttribute('aria-expanded','true');
    position();
    menu.children[select.selectedIndex]?.focus({preventScroll:true});
    menu.children[select.selectedIndex]?.scrollIntoView({block:'nearest'});
  }
  trigger.popoverTargetElement = menu;
  trigger.onclick = event => {
    event.preventDefault();
    if (menu.matches(':popover-open')) close();
    else open();
  };
  trigger.onkeydown = e => {
    if (['ArrowUp','ArrowDown'].includes(e.key)) { e.preventDefault(); open(); }
  };
  menu.onkeydown = e => {
    const items = Array.from(menu.children);
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Tab') { close(); return; }
    e.stopPropagation();
    e.preventDefault();
    if (e.key === 'Escape') return close();
    if (e.key === 'Enter' || e.key === ' ') return choose(i);
    const index = {ArrowDown:(i+1)%items.length,ArrowUp:(i+items.length-1)%items.length,Home:0,End:items.length-1}[e.key];
    if (index != null) items[index].focus();
    else if (e.key.length === 1) items.find(item => item.textContent.toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
  };
  const dismiss = e => { if (!menu.contains(e.target)) menu.hidePopover(); };
  menu.addEventListener('toggle',() => {
    const shown = menu.matches(':popover-open');
    trigger.setAttribute('aria-expanded',String(shown));
    if (shown) {
      window.addEventListener('resize',dismiss);
      document.addEventListener('scroll',dismiss,true);
    } else {
      window.removeEventListener('resize',dismiss);
      document.removeEventListener('scroll',dismiss,true);
    }
  });
}
for (const [id,label] of Object.entries({healthSort:'Monitor order',globalRecord:'DNS record type',probeTotal:'Remote probes',speedServer:'Test server',limitUnit:'Unit',appearanceDensity:'Table density'})) {
  compactPicker($('#'+id),label);
}
for (const select of $$('.density-field select')) compactPicker(select,'Table density');
