// Small charts for a record of results: a running total with a pointer readout,
// rates as bars and weights around one. Too few results are never drawn: their
// count is said instead. Plain SVG and HTML, coloured from the theme's tokens.
import { html, $, $$ } from './dom.js';
import * as f from './format.js';

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// Fewer results than this say nothing; fewer than the second say little.
export const RATE_MIN = 5;
export const RATE_THIN = 25;

// --- a running total ------------------------------------------------------------------
// One point per closed trade, oldest first. The line stretches to the width of
// the screen, so its end marker and crosshair are HTML laid over it.

const W = 320;
const H = 64;
const UNITS = { R: (v) => f.r(v), '%': (v) => f.pct(v, Math.abs(v) < 10 ? 1 : 0) };

export function runLine(points, { title = '', unit = '%' } = {}) {
  const list = (points || []).filter((p) => fin(p?.v));
  if (list.length < 2) return '';
  const say = UNITS[unit] || UNITS['%'];
  const vs = list.map((p) => p.v);
  const lo = Math.min(0, ...vs);
  const span = Math.max(0, ...vs) - lo || 1;
  const y = (v) => H - ((v - lo) / span) * H;
  const line = vs.map((v, i) => `${((i / (vs.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const end = vs[vs.length - 1];
  const dir = end >= 0 ? 'up' : 'down';
  const [from, to] = [list[0].t, list[list.length - 1].t];
  const when = f.day(from) === f.day(to) ? f.clock : f.day;
  return html`<figure class="run ${dir}">
    <figcaption><span>${title}</span><b class="num ${end >= 0 ? 'long-t' : 'short-t'}">${say(end)}</b></figcaption>
    <div class="run-plot" role="img" aria-label="${title}: من ${say(vs[0])} إلى ${say(end)}، أعلاها ${say(Math.max(...vs))} وأدناها ${say(Math.min(...vs))}" data-unit="${unit}" data-run="${JSON.stringify(list.map((p) => [p.t || 0, Math.round(p.v * 100) / 100]))}">
      <svg class="spark ${dir}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" class="spark-zero"></line>
        <polyline points="${line}"></polyline>
      </svg>
      <i class="run-dot" style="left:100%;top:${((y(end) / H) * 100).toFixed(1)}%"></i>
      <i class="run-x" hidden></i>
    </div>
    <div class="run-axis"><small>${when(from)}</small><small class="run-read">كل نقطة صفقة</small><small>${when(to)}</small></div>
  </figure>`;
}

// The nearest trade under the finger, read out below the line.
export function wireRuns(root = document) {
  for (const box of $$('.run-plot[data-run]', root)) {
    const pts = JSON.parse(box.dataset.run);
    const say = UNITS[box.dataset.unit] || UNITS['%'];
    const vs = pts.map((p) => p[1]);
    const lo = Math.min(0, ...vs);
    const span = Math.max(0, ...vs) - lo || 1;
    const read = $('.run-read', box.parentElement);
    const dot = $('.run-dot', box);
    const cross = $('.run-x', box);
    const rest = read.textContent;
    const at = (i) => {
      const x = (i / (pts.length - 1)) * 100;
      dot.style.left = `${x}%`;
      dot.style.top = `${(1 - (vs[i] - lo) / span) * 100}%`;
      cross.style.left = `${x}%`;
    };
    const move = (e) => {
      const r = box.getBoundingClientRect();
      const i = clamp(Math.round(((e.clientX - r.left) / (r.width || 1)) * (pts.length - 1)), 0, pts.length - 1);
      at(i);
      cross.hidden = false;
      read.textContent = `الصفقة ${i + 1} · ${say(vs[i])} · ${f.day(pts[i][0])}`;
    };
    const leave = () => { at(pts.length - 1); cross.hidden = true; read.textContent = rest; };
    box.addEventListener('pointerdown', move);
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerleave', leave);
    box.addEventListener('pointercancel', leave);
  }
}

// --- rates ------------------------------------------------------------------------------
// rows: { name, pct, n, icon?, cls? }. `mark` is a rate to compare all of them
// with (the average), drawn as one line down the bars.

export function rateBars(rows, { mark = null, unit = f.COINS } = {}) {
  const shown = rows.filter((r) => r.n >= RATE_MIN && fin(r.pct));
  const top = Math.min(100, Math.max(40, ...shown.map((r) => r.pct * 1.12), fin(mark) ? mark * 1.12 : 0));
  const wide = (x) => `${((clamp(x, 0, top) / top) * 100).toFixed(1)}%`;
  return html`<ul class="rates">${rows.map((r) => {
    const ok = shown.includes(r);
    return html`<li class="${r.cls || ''}">
      <span class="rt-name">${r.icon || ''}${r.name}</span>
      <span class="rt-bar" aria-hidden="true">${ok ? html`<i style="inline-size:${wide(r.pct)}"></i>` : ''}${fin(mark) && shown.length ? html`<b style="inset-inline-start:${wide(mark)}"></b>` : ''}</span>
      <b class="rt-pct num">${ok ? `${Math.round(r.pct)}%` : '—'}</b>
      <small>${r.n ? f.count(r.n, unit) : 'ولا وحدة'}${r.n && r.n < RATE_THIN ? html` <span class="warn-t">قليل</span>` : ''}</small>
    </li>`;
  })}</ul>`;
}

// --- weights around one -------------------------------------------------------------------
// rows: { name, w }. A factor that earned more weight grows to one side of the
// middle, one that lost weight to the other.

export function weightBars(rows, { lo = 0.5, hi = 1.5 } = {}) {
  return html`<ul class="weights">${rows.map((r) => {
    const up = r.w >= 1;
    const share = clamp(Math.abs(r.w - 1) / (up ? hi - 1 : 1 - lo), 0, 1) * 50;
    return html`<li><span>${r.name}</span>
      <span class="wt-bar" aria-hidden="true"><i class="${up ? 'up' : 'down'}" style="inline-size:${share.toFixed(1)}%"></i></span>
      <b class="num ${up ? 'long-t' : 'short-t'}">×${r.w.toFixed(2)}</b><small>${up ? 'زاد' : 'نقص'}</small></li>`;
  })}</ul>`;
}
