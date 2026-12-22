// Charts (TradingView lightweight-charts 4.2.3, vendored). Colours come from the
// stylesheet's --c-* tokens (day and night each have their own, both checked
// with the dataviz palette validator): up candles are hollow and down candles
// filled, so direction never rests on colour alone; every plan line carries its
// name on the price axis.
import { price as fmtPrice } from './format.js';

// Read when a chart is made: a change of theme redraws the page and its charts.
let C = {};
function readColors() {
  const css = getComputedStyle(document.documentElement);
  const v = (name) => css.getPropertyValue(name).trim();
  C = {
    surface: v('--slip'), text: v('--muted'), grid: v('--c-grid'), axis: v('--c-axis'), up: v('--c-up'), down: v('--c-down'),
    ema21: v('--c-fast'), ema50: v('--c-slow'), entry: v('--text'), liq: v('--c-liq'),
  };
}
const wash = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')}, ${a})`;

const tickFmt = new Intl.DateTimeFormat('ar-u-nu-latn', { hour: '2-digit', minute: '2-digit', hour12: false });
const dayFmt = new Intl.DateTimeFormat('ar-u-nu-latn', { day: 'numeric', month: 'numeric' });
const fullFmt = new Intl.DateTimeFormat('ar-u-nu-latn', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

function baseChart(el, { height } = {}) {
  const LW = globalThis.LightweightCharts;
  if (!LW) throw new Error('chart library missing');
  readColors();
  const chart = LW.createChart(el, {
    autoSize: true,
    height: height || el.clientHeight || 330,
    layout: { background: { type: 'solid', color: C.surface }, textColor: C.text, fontFamily: "'Plex Ar', system-ui, sans-serif", fontSize: 11 },
    grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
    rightPriceScale: { borderColor: C.axis },
    timeScale: {
      borderColor: C.axis,
      timeVisible: true,
      secondsVisible: false,
      tickMarkFormatter: (t, type) => (type <= 2 ? dayFmt.format(new Date(t * 1000)) : tickFmt.format(new Date(t * 1000))),
    },
    localization: { timeFormatter: (t) => fullFmt.format(new Date(t * 1000)), priceFormatter: (p) => fmtPrice(p) },
    crosshair: { mode: 0 },
    handleScale: { axisPressedMouseMove: { time: true, price: false } },
  });
  return chart;
}

const toBars = (candles) => candles.map((k) => ({ time: Math.floor(k.t / 1000), open: k.o, high: k.h, low: k.l, close: k.c }));
const toLine = (candles, values) => candles.map((k, i) => ({ time: Math.floor(k.t / 1000), value: values[i] })).filter((p) => Number.isFinite(p.value));

function candleSeries(chart) {
  return chart.addCandlestickSeries({
    upColor: 'rgba(0, 0, 0, 0)', borderUpColor: C.up, wickUpColor: C.up,
    downColor: C.down, borderDownColor: C.down, wickDownColor: C.down,
    priceFormat: { type: 'custom', formatter: (p) => fmtPrice(p), minMove: 1e-12 },
  });
}

function line(series, priceValue, color, title, style = 0, width = 1) {
  if (!Number.isFinite(priceValue)) return;
  series.createPriceLine({ price: priceValue, color, lineWidth: width, lineStyle: style, axisLabelVisible: true, title });
}

function legendFor(legendEl, candles, extras) {
  if (!legendEl) return () => {};
  const show = (i) => {
    const k = candles[i];
    if (!k) return;
    const parts = [`O ${fmtPrice(k.o)}`, `H ${fmtPrice(k.h)}`, `L ${fmtPrice(k.l)}`, `C ${fmtPrice(k.c)}`];
    const ex = extras.map(([name, color, values]) => `<span><i style="background:${color}"></i>${name} ${fmtPrice(values[i])}</span>`);
    legendEl.innerHTML = `<span>${parts.join('  ')}</span>${ex.join('')}`;
  };
  show(candles.length - 1);
  const byTime = new Map(candles.map((k, i) => [Math.floor(k.t / 1000), i]));
  return (param) => show(param?.time !== undefined && byTime.has(param.time) ? byTime.get(param.time) : candles.length - 1);
}

function observe(chart, el) {
  return {
    chart,
    destroy() { try { chart.remove(); } catch { /* already gone */ } el.innerHTML = ''; },
  };
}

// Perp chart: candles, EMA21/EMA50, the plan's levels and the strategy's past trades.
export function perpChart(el, legendEl, { candles, ema21, ema50, plan, trades = [] }) {
  const chart = baseChart(el);
  const s = candleSeries(chart);
  s.setData(toBars(candles));
  const e21 = chart.addLineSeries({ color: C.ema21, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  const e50 = chart.addLineSeries({ color: C.ema50, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
  e21.setData(toLine(candles, ema21));
  e50.setData(toLine(candles, ema50));
  if (plan) {
    line(s, plan.entry, C.entry, 'الدخول', 2);
    line(s, plan.stop, C.down, 'الوقف', 0, 2);
    plan.targets?.forEach((t, k) => line(s, t, C.up, `هدف ${k + 1}`, 1));
    line(s, plan.liq, C.liq, `التصفية ${Math.round(plan.leverage)}×`, 0);
  }
  const first = candles.length ? candles[0].t : 0;
  const markers = [];
  for (const t of trades.slice(-30)) {
    if (!t.entryTime || t.entryTime < first) continue;
    const long = t.side === 'long';
    markers.push({ time: Math.floor(t.entryTime / 1000), position: long ? 'belowBar' : 'aboveBar', color: long ? C.up : C.down, shape: long ? 'arrowUp' : 'arrowDown' });
    if (t.exitTime) markers.push({ time: Math.floor(t.exitTime / 1000), position: long ? 'aboveBar' : 'belowBar', color: t.R > 0 ? C.up : C.down, shape: 'circle' });
  }
  markers.sort((a, b) => a.time - b.time);
  if (markers.length) s.setMarkers(markers);
  chart.subscribeCrosshairMove(legendFor(legendEl, candles, [['EMA21', C.ema21, ema21], ['EMA50', C.ema50, ema50]]));
  chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, candles.length - 120), to: candles.length + 3 });
  return observe(chart, el);
}

// Meme chart: 5-minute candles, the 0.5-0.618 entry zone, stop and the 2x level.
export function memeChart(el, legendEl, { candles, plan }) {
  const chart = baseChart(el);
  const s = candleSeries(chart);
  s.setData(toBars(candles));
  if (plan?.zone) {
    line(s, plan.zone.hi, C.liq, 'منطقة الدخول', 2);
    line(s, plan.zone.lo, C.liq, '0.618', 2);
  }
  if (plan) {
    line(s, plan.stop, C.down, 'الوقف', 0, 2);
    line(s, plan.ladder?.[0]?.price, C.up, '2x', 1);
  }
  chart.subscribeCrosshairMove(legendFor(legendEl, candles, []));
  chart.timeScale().fitContent();
  return observe(chart, el);
}

// Cumulative R of a strategy's backtest trades. One series, zero baseline.
export function equityChart(el, trades) {
  const chart = baseChart(el, { height: 180 });
  chart.applyOptions({ localization: { priceFormatter: (p) => `${p.toFixed(1)}R` } });
  const s = chart.addBaselineSeries({
    baseValue: { type: 'price', price: 0 },
    topLineColor: C.up, bottomLineColor: C.down,
    topFillColor1: wash(C.up, 0.16), topFillColor2: wash(C.up, 0.02),
    bottomFillColor1: wash(C.down, 0.02), bottomFillColor2: wash(C.down, 0.16),
    lineWidth: 2,
    priceFormat: { type: 'custom', formatter: (p) => `${p.toFixed(1)}R`, minMove: 0.01 },
  });
  let eq = 0;
  let last = -Infinity;
  const data = [];
  for (const t of trades) {
    let time = Math.floor((t.exitTime || 0) / 1000);
    if (time <= last) time = last + 1;
    last = time;
    eq += t.R;
    data.push({ time, value: eq });
  }
  s.setData(data);
  chart.timeScale().fitContent();
  return observe(chart, el);
}
