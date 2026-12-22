import { html, copyText, toast, safeUrl, extLink } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { db, addWatch, addJournal, setManual } from '../store.js';
import { memeSettings, scoring } from '../state.js';
import { analyzeToken, judgeRows } from '../engines/memes.js';
import { memePlan } from '../engines/memePlan.js';
import { withManual, val } from '../engines/facts.js';
import { serverContext } from '../data/server.js';
import { screenAr, FIELD_AR, REQUIRED } from '../engines/memeSafety.js';
import { memeChart } from '../ui/chart.js';
import { verdict, progressLine, errorNote, disclaimer } from '../ui/parts.js';
import { rerender, currentHash } from '../ui/bus.js';
import { launchForensics, firstBlock } from '../data/chain.js';
import { oddsFor } from '../phonePicks.js';
import { judgement, priceLine } from '../ui/judge.js';

let v = { mint: null };
let charts = [];

const MANUAL_NUM = ['bundled_pct', 'snipers_pct', 'cluster_max_pct', 'insiders_pct', 'dev_prev_rugs', 'dev_launch_count'];
const MANUAL_BOOL = ['can_sell_tested', 'socials_recycled', 'copied_branding'];
const SOURCE_AR = { rugcheck: 'RugCheck', dexscreener: 'DexScreener', trench: 'trench.bot', manual: 'إدخالك', onchain: 'فحص السلسلة' };

// What the chain said about a coin's first block, read by the user's tap. The
// server's own reading is used until then.
const readings = new Map();

async function load(mint) {
  v = { mint, data: null, error: null, loading: true };
  try {
    const d = await analyzeToken(mint, { settings: memeSettings(), onchain: readings.get(mint) || serverContext().bundles.get(mint) || null, ctx: scoring() });
    if (v.mint !== mint) return;
    v.data = d;
    d.auto = { input: d.input, sources: d.sources, facts: d.facts };
    rescreen();
  } catch (e) {
    if (v.mint === mint) v.error = e.message || 'خطأ غير معروف';
  }
  if (v.mint !== mint) return;
  v.loading = false;
  if (currentHash() === `#/meme/${encodeURIComponent(mint)}`) rerender();
}

// The open coin judged again with what the user filled in by hand on top of
// what the sources said: the screen, the plan and the score.
function rescreen() {
  const d = v.data;
  const manual = Object.fromEntries(Object.entries(db.manual[d.mint] || {}).filter(([, x]) => x !== '' && x !== null && x !== undefined));
  d.input = { ...d.auto.input, ...manual };
  d.sources = { ...d.auto.sources, ...Object.fromEntries(Object.keys(manual).map((k) => [k, 'manual'])) };
  d.screen = screenAr(d.input);
  d.plan = memePlan({ price: d.priceUsd, candles: d.candles, pair: d.pair, screenLevel: d.screen.level, settings: memeSettings() });
  d.facts = withManual(d.auto.facts, manual);
  judgeRows([d], scoring());
}

const fieldValue = (x) => (typeof x === 'boolean' ? (x ? 'نعم' : 'لا') : Number.isFinite(x) ? String(Math.round(x * 100) / 100) : String(x));

function manualForm(d) {
  const m = db.manual[d.mint] || {};
  const missing = [...new Set([...d.screen.unknown_required, ...MANUAL_NUM.filter((k) => !(k in d.input) || d.sources[k] === 'manual')])];
  const nums = missing.filter((k) => !MANUAL_BOOL.includes(k) && !['honeypot', 'mint_revoked', 'freeze_revoked', 'lp_burned_or_locked'].includes(k));
  const bools = [...missing.filter((k) => ['honeypot', 'mint_revoked', 'freeze_revoked', 'lp_burned_or_locked'].includes(k)), ...MANUAL_BOOL];
  const gaps = d.screen.unknown_required.length;
  return html`
    <details class="panel fold" data-k="manual">
    <summary>أكمل الفحص بنفسك${gaps ? html` <small class="warn-t">${gaps === 1 ? 'في حقل أساسي ناقص' : gaps === 2 ? 'في حقلين أساسيين ناقصين' : `في ${gaps} حقول أساسية ناقصة`}</small>` : ''}</summary>
    <form data-submit="manual-screen" autocomplete="off">
      <p class="fine">عملة جديدة؟ <button type="button" class="btn small" data-act="meme-onchain" ${v.onchainBusy ? 'disabled' : ''}>${v.onchainBusy ? 'عم يقرأ السلسلة…' : 'املأ البنادل والقنّاصين من السلسلة'}</button> بيقرأ بلوك إنشاء العملة وأول البلوكات بعده.</p>
      <p class="fine">هذه المعلومات لا تعطيها المصادر المجانية بشكل موثوق. خذها من ${extLink(`https://app.bubblemaps.io/sol/token/${d.mint}`, 'Bubblemaps')} أو ${extLink(`https://gmgn.ai/sol/token/${d.mint}`, 'GMGN')} ثم أدخلها هنا. اترك الحقل فارغاً إن لم تعرف.</p>
      <div class="grid2">
        ${nums.map((k) => html`<div class="field"><label for="m-${k}">${FIELD_AR[k]}</label><input id="m-${k}" name="${k}" type="number" inputmode="decimal" step="any" min="0" value="${m[k] ?? ''}"></div>`)}
      </div>
      ${bools.map((k) => html`<div class="field"><label for="m-${k}">${FIELD_AR[k]}</label>
        <select id="m-${k}" name="${k}">
          <option value="" ${m[k] === undefined || m[k] === '' ? 'selected' : ''}>غير معروف</option>
          <option value="true" ${m[k] === true ? 'selected' : ''}>نعم</option>
          <option value="false" ${m[k] === false ? 'selected' : ''}>لا</option>
        </select></div>`)}
      <button class="btn primary" type="submit">أعد الفحص بهذه القيم</button>
    </form></details>`;
}

function planText(d) {
  const p = d.plan;
  return [
    `${d.symbol} (${d.mint})`,
    `الفحص: ${d.screen.ar.verdict}`,
    `الحالة: ${p.stageText}`,
    p.zone ? `منطقة الدخول: ${f.price(p.zone.lo)} - ${f.price(p.zone.hi)}` : `الدخول: ${f.price(p.entry)}`,
    `الوقف: ${f.price(p.stop)} (-${p.slPct.toFixed(0)}%)`,
    ...p.ladder.map((x) => `${x.text}: ${f.price(x.price)}`),
    `الحجم: ${f.money(p.sizing.size)} | أقصى خسارة: ${f.money(p.sizing.maxLoss)}`,
    'مونر هنتر — ليست نصيحة مالية',
  ].join('\n');
}

function links(d) {
  const m = d.mint;
  const phantom = `https://phantom.app/ul/v1/fungible?token=${encodeURIComponent(`solana:101/address:${m}`)}`;
  return html`<div class="links">
    ${extLink(phantom, 'افتح في Phantom', '')}
    ${extLink(d.url || `https://dexscreener.com/solana/${m}`, 'DexScreener', '')}
    ${extLink(`https://rugcheck.xyz/tokens/${m}`, 'RugCheck', '')}
    ${extLink(`https://app.bubblemaps.io/sol/token/${m}`, 'Bubblemaps', '')}
    ${extLink(`https://gmgn.ai/sol/token/${m}`, 'GMGN', '')}
    ${extLink(`https://solscan.io/token/${m}`, 'Solscan', '')}
    ${extLink(`https://jup.ag/swap/SOL-${m}`, 'Jupiter', '')}
  </div>`;
}

// The coin's judgement as the hunt shows it, here also for one that is avoided.
function asPick(d) {
  const p = { kind: 'meme', id: `meme:${d.mint}`, title: d.symbol, ...d.judge, plan: d.plan };
  return { ...p, odds: oddsFor(p) };
}

const STAGE_WORD = { zone: 'منطقة دخول', zoneQuiet: 'منطقة دخول بلا حجم', avoid: 'تجنّب', broken: 'هيكل مكسور', chasing: 'تطير الآن' };

function safetySection(d) {
  const sc = d.screen;
  const risks = d.details?.risks || [];
  return html`
    <h2>الفحص الأمني</h2>
    <p>${verdict(sc)} <b>${sc.ar.verdict}</b></p>
    ${sc.ar.hard_red_flags.length ? html`<h3>علامات خطر</h3><ul class="list-flags flag-fail">${sc.ar.hard_red_flags.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
    ${sc.ar.warnings.length ? html`<h3>تحذيرات</h3><ul class="list-flags flag-warn">${sc.ar.warnings.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
    ${sc.ar.unknown_required.length ? html`<h3>حقول أساسية مجهولة</h3><ul class="list-flags">${sc.ar.unknown_required.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
    ${sc.ar.notes.length ? html`<div class="note">${sc.ar.notes.map((x) => html`<div>${x}</div>`)}</div>` : ''}
    ${d.details?.lpNote ? html`<p class="fine">${d.details.lpNote}</p>` : ''}
    ${d.errors?.length ? html`<div class="note danger">${d.errors.join('، ')}</div>` : ''}
    ${manualForm(d)}
    <details class="panel fold" data-k="inputs">
      <summary>القيم المستخدمة في الفحص ومصدر كل قيمة</summary>
      <div class="tbl-wrap"><table class="tbl"><tbody>
        ${Object.entries(d.input).filter(([k]) => FIELD_AR[k]).map(([k, val]) => html`<tr><td>${FIELD_AR[k]}${REQUIRED.includes(k) ? ' *' : ''}</td><td class="num">${fieldValue(val)}</td><td class="muted">${SOURCE_AR[d.sources[k]] || d.sources[k]}</td></tr>`)}
      </tbody></table></div>
      ${risks.length ? html`<h3>ملاحظات RugCheck</h3><ul class="list-flags">${risks.map((r) => html`<li>${r.name}${r.description ? html` <span class="fine">${r.description}</span>` : ''}</li>`)}</ul>` : ''}
    </details>`;
}

// How far the price is from the local high: still under it, or already past it.
export const highGap = (pct) => (pct >= 0 ? `السعر تحتها ${pct.toFixed(0)}%` : `السعر فوقها ${(-pct).toFixed(0)}%`);

function planSection(d) {
  const p = d.plan;
  return html`
    <h2>خطة الدخول والخروج</h2>
    <div class="ticket">
      <div class="ticket-head"><div class="ticket-coin"><b>${d.symbol}</b></div><span class="status ${p.stage === 'zone' ? 'valid' : 'missed'}">${STAGE_WORD[p.stage] || 'انتظر'}</span>
        <div class="ticket-meta"><span>${p.stageText}</span></div></div>
      <div class="perf" aria-hidden="true"></div>
      <div class="ticket-body">
        <dl class="levels">
          ${p.zone ? html`<dt>منطقة الدخول</dt><dd><span class="num">${f.price(p.zone.lo)} – ${f.price(p.zone.hi)}</span></dd><span class="delta">فيبوناتشي 0.5–0.618</span>` : html`<dt>الدخول</dt><dd><span class="num">${f.price(p.entry)}</span></dd><span class="delta">بدون شموع كافية</span>`}
          <dt>الوقف</dt><dd><span class="num short-t">${f.price(p.stop)}</span></dd><span class="delta num">-${p.slPct.toFixed(0)}%</span>
          ${p.impulse ? html`<dt>القمة المحلية</dt><dd><span class="num">${f.price(p.impulse.high)}</span></dd><span class="delta">${highGap(p.offHighPct)}</span>` : ''}
        </dl>
        ${priceLine(d.judge || {})}
        <div class="targets">${p.ladder.map((x) => html`<div><span>${x.x}x — بيع ${x.sellPct}%</span><b class="num">${f.price(x.price)}</b></div>`)}</div>
        <div class="evidence">الحجم المقترح ${f.money(p.sizing.size)} من ميزانية ميم ${f.money(p.sizing.budget)}، وأقصى خسارة عند الوقف ${f.money(p.sizing.maxLoss)}.</div>
      </div>
    </div>
    <div class="btn-row">
      <button class="btn primary" data-act="copy-meme">انسخ الخطة</button>
      <button class="btn" data-act="watch-meme">راقب العملة</button>
      <button class="btn" data-act="journal-meme">سجّل في الدفتر</button>
    </div>
    ${d.candles?.length ? html`<div class="chart-box"><div class="legend" id="meme-legend"></div><div class="chart" id="meme-chart" role="img" aria-label="شارت 5 دقائق مع منطقة الدخول والوقف"></div></div><p class="fine">شموع 5 دقائق لآخر 24 ساعة من GeckoTerminal. الخطان البنفسجيان حدود منطقة الدخول.</p>` : html`<p class="fine">${d.candleError ? `الشموع غير متاحة الآن (${d.candleError}).` : 'لا توجد شموع كافية.'}</p>`}
    <ul class="reasons">${p.rules.map((x) => html`<li>${x}</li>`)}</ul>
    ${p.notes.length ? html`<div class="note calm">${p.notes.map((x) => html`<div>${x}</div>`)}</div>` : ''}`;
}

export function render({ mint }) {
  if (v.mint !== mint) load(mint);
  const back = html`<a class="btn" href="#/memes">كل عملات الميم</a>`;
  if (v.loading) return html`<h1>فحص العملة</h1>${progressLine('فحص الأمان وجلب الشموع…')}`;
  if (v.error) return html`<h1>فحص العملة</h1>${errorNote(v.error, 'reload-meme')}${back}`;
  const d = v.data;
  const img = safeUrl(d.image);
  // A coin to stay away from says why before it shows a plan.
  const sections = d.screen.level === 'avoid' ? [safetySection(d), planSection(d)] : [planSection(d), safetySection(d)];
  return html`
    <header class="coin-head">
      ${img.startsWith('https://') ? html`<img class="logo" src="${img}" alt="" referrerpolicy="no-referrer" width="48" height="48">` : html`<span class="logo" aria-hidden="true">${d.symbol.slice(0, 2)}</span>`}
      <div class="ch-name"><h1>${d.symbol}</h1><small>${d.name}</small></div>
      <div class="ch-px"><b class="num">${f.price(d.priceUsd)}</b><span><span class="num ${d.chg.h1 >= 0 ? 'long-t' : 'short-t'}">${f.pct(d.chg.h1, 0)}</span> بساعة</span></div>
    </header>
    <p class="fine num addr">${d.mint}</p>
    ${d.judge ? judgement(asPick(d)) : ''}
    <div class="meter">
      <div><span>القيمة السوقية</span><b class="num">${f.usd(d.mcap)}</b></div>
      <div><span>السيولة</span><b class="num">${d.dexId === 'pumpfun' ? 'منحنى pump' : f.usd(d.liq)}</b></div>
      <div><span>حجم 24 ساعة</span><b class="num">${f.usd(d.vol.h24)}</b></div>
      <div><span>العمر</span><b>${d.ageMin !== null ? f.duration(d.ageMin * 60000) : '—'}</b></div>
      <div><span>الحاملين</span><b class="num">${d.jup?.holderCount ? d.jup.holderCount.toLocaleString('en-US') : '—'}</b></div>
      <div><span>جودة التداول</span><b>${{ high: 'عالية', medium: 'متوسطة', low: 'ضعيفة' }[d.jup?.organicScoreLabel] || '—'}</b></div>
    </div>
    ${sections}

    <h2>الزخم والجودة <span class="h-sub num">${d.score}/100</span></h2>
    <p class="fine">قوة التداول لحالها، قبل ما ينحسب الأمان ومكان الدخول والسوق العام.</p>
    <ul class="why">${d.factors.map((x) => html`<li><span class="pt num ${x.d > 0 ? 'up' : 'down'}">${x.d > 0 ? '+' : ''}${x.d}</span><span>${x.text}</span></li>`)}</ul>
    ${d.jup?.audit?.isSus ? html`<p class="note">Jupiter مصنّفها مشبوهة.</p>` : ''}

    <h2>روابط</h2>
    ${links(d)}
    ${back}
    ${disclaimer()}`;
}

export function mount() {
  unmount();
  const d = v.data;
  const el = document.getElementById('meme-chart');
  if (d?.candles?.length && el && globalThis.LightweightCharts) {
    charts.push(memeChart(el, document.getElementById('meme-legend'), { candles: d.candles, plan: d.plan }));
  }
}

export function unmount() {
  for (const c of charts) c.destroy();
  charts = [];
}

export const submits = {
  'manual-screen': (form) => {
    const d = v.data;
    if (!d) return;
    const fd = new FormData(form);
    const values = {};
    for (const [k, raw] of fd.entries()) {
      const s = String(raw).trim();
      if (s === '') continue;
      if (s === 'true' || s === 'false') values[k] = s === 'true';
      else if (Number.isFinite(Number(s))) values[k] = Number(s);
    }
    setManual(d.mint, values);
    rescreen();
    toast('أُعيد الفحص بقيمك', 'ok');
    rerender();
  },
};

// The bundles and snipers of a coin's first blocks. A coin with too many trades
// to page back through its own history still gives its creation block, and the
// bundle with it, through its bonding curve.
async function readChain(mint, createdAt) {
  const rpcUrl = db.settings.rpcUrl;
  const r1 = (x) => Math.round(x * 10) / 10;
  const ok = (bought, now, extra, text) => ({ onchain: { bundled: r1(Number.isFinite(now) ? now : bought), bundleBought: r1(bought), snipers: NaN, at: Date.now(), ...extra }, kind: 'ok', text: `من السلسلة: البنادل اشترت ${r1(bought)}% بأول بلوك${now < bought ? ` وضل معها ${r1(now)}%` : ''}، ${text}` });
  const r = await launchForensics(mint, { rpcUrl });
  if (!r.error && !r.tooMany && !(r.bundlePartial ?? r.partial)) {
    const seen = !(r.sniperPartial ?? r.partial);
    return ok(r.bundlePct, r.bundleNowPct, { snipers: seen ? r1(r.sniperPct) : NaN, ...(typeof r.devSold === 'boolean' ? { devSold: r.devSold } : {}) }, `${seen ? `والقنّاصين ${r1(r.sniperPct)}%` : 'والقنّاصين ما انقرأوا كلهم'}${r.mayhem ? ' (عملة Mayhem: من المليار العام)' : ''}`);
  }
  const b = await firstBlock(mint, { rpcUrl, createdAt, background: false });
  if (b.tooMany) return { kind: 'warn', text: `العملة فيها أكثر من ${b.txCount} عملية: قديمة كثير لهالفحص` };
  if (b.error) return { kind: 'err', text: b.error };
  // A reading that missed part of the block can hide a bundle, never invent one.
  if (b.partial && b.bundlePct < 10) return { kind: 'warn', text: `القراءة ناقصة: بنادل ${r1(b.bundlePct)}% على الأقل. ما عبّيناها لأن الحقيقة ممكن تكون أعلى، جرّب بعد شوي أو برابط RPC خاص` };
  return ok(b.bundlePct, b.bundleNowPct, {}, 'والقنّاصين ما انقرأوا');
}

export const actions = {
  'meme-onchain': async () => {
    const d = v.data;
    if (!d || v.onchainBusy) return;
    v.onchainBusy = true;
    rerender();
    try {
      const got = await readChain(d.mint, val(d.facts, 'createdAt'));
      toast(got.text, got.kind);
      if (got.onchain) {
        readings.set(d.mint, got.onchain);
        if (v.mint === d.mint) await load(d.mint);
      }
    } catch (e) {
      toast(e.message || 'تعذّر فحص السلسلة', 'err');
    } finally {
      v.onchainBusy = false;
      if (currentHash() === `#/meme/${encodeURIComponent(d.mint)}`) rerender();
    }
  },
  'reload-meme': () => { const m = v.mint; v = { mint: null }; location.hash = `#/meme/${encodeURIComponent(m)}`; rerender(); },
  'copy-meme': () => v.data && copyText(planText(v.data)),
  'watch-meme': () => {
    const d = v.data;
    if (!d) return;
    const p = d.plan;
    addWatch({
      kind: 'meme', key: d.mint, mint: d.mint, symbol: d.symbol, side: 'long', zone: p.zone, entry: p.entry,
      stop: p.stop, targets: p.ladder.map((x) => x.price), label: d.symbol,
    });
    toast('أُضيفت للمراقبة. فعّل المراقبة من صفحة التنبيهات.', 'ok');
  },
  'journal-meme': () => {
    const d = v.data;
    if (!d) return;
    addJournal({ kind: 'meme', symbol: d.symbol, mint: d.mint, side: 'long', entry: d.priceUsd, stop: d.plan.stop, target: d.plan.ladder[0].price, qty: d.plan.sizing.size / d.priceUsd });
    toast('سُجّلت في دفتر الصفقات', 'ok');
  },
};
