// Wallet (read-only), trade journal and the leverage calculator.
import { html, toast } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { db, setSettings, closeJournal, removeJournal } from '../store.js';
import { state, loadPositions } from '../state.js';
import { walletTokens, pairsFor } from '../data/solana.js';
import { positionSize, maxSafeLeverage, mmrFromMaxLeverage, liquidationPrice } from '../ta/risk.js';
import { PHANTOM_FEE_PCT } from '../engines/perps.js';
import { rerender } from '../ui/bus.js';

const SOL_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
let holdings = { addr: null, data: null, error: null, loading: false };

async function loadHoldings() {
  const addr = db.settings.solAddress;
  if (!SOL_RE.test(addr || '')) return;
  holdings = { addr, data: null, error: null, loading: true };
  rerender();
  try {
    const w = await walletTokens(addr, db.settings.rpcUrl || undefined);
    const pairs = await pairsFor(w.tokens.map((t) => t.mint).slice(0, 60));
    const tokens = w.tokens.map((t) => {
      const p = pairs.get(t.mint);
      const px = Number(p?.priceUsd);
      return { ...t, symbol: p?.baseToken?.symbol || `${t.mint.slice(0, 4)}…`, value: Number.isFinite(px) ? px * t.amount : null };
    }).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
    holdings = { addr, data: { sol: w.sol, tokens }, error: null, loading: false };
  } catch (e) {
    holdings = { addr, data: null, error: e.message, loading: false };
  }
  rerender();
}

export function renderWallet() {
  const s = db.settings;
  if (SOL_RE.test(s.solAddress || '') && holdings.addr !== s.solAddress && !holdings.loading) loadHoldings();
  const inPhantom = Boolean(globalThis.phantom?.solana?.isPhantom);
  const openInPhantom = `https://phantom.app/ul/browse/${encodeURIComponent(location.href)}?ref=${encodeURIComponent(location.origin + location.pathname)}`;
  const acct = state.positions;
  return html`
    <h1>محفظتك</h1>
    <p>قراءة فقط. التطبيق لا يطلب توقيعاً ولا يرسل أي معاملة، ولا يرى مفتاحك الخاص أبداً.</p>
    ${inPhantom ? html`<div class="btn-row"><button class="btn primary" data-act="connect-sol">اربط عنوان سولانا من Phantom</button><button class="btn" data-act="connect-evm">اربط عنوان Perps (إيثريوم)</button></div>`
      : html`<div class="note calm">للربط بضغطة افتح التطبيق داخل متصفح Phantom، أو الصق العناوين بالأسفل. <a href="${openInPhantom}" rel="noopener noreferrer">افتح داخل Phantom</a></div>`}
    <div class="field"><label for="sol">عنوان سولانا (للميم)</label><input id="sol" class="ltr" value="${s.solAddress}" spellcheck="false" data-change="addr" data-key="solAddress" placeholder="مثال: 7xKX…"></div>
    <div class="field"><label for="evm">عنوان إيثريوم في Phantom (لمراكز Perps)</label><input id="evm" class="ltr" value="${s.evmAddress}" spellcheck="false" data-change="addr" data-key="evmAddress" placeholder="0x…"><span class="hint">Phantom Perps مبنية على Hyperliquid وتستخدم عنوان إيثريوم في محفظتك.</span></div>

    <h2>Phantom Perps</h2>
    ${!EVM_RE.test(s.evmAddress || '') ? html`<p class="muted">أضف عنوان إيثريوم لتشوف رصيد Perps ومراكزك ومسافة التصفية.</p>` : state.positionsError ? html`<div class="note danger">${state.positionsError}</div>` : acct ? html`
      <dl class="kv panel"><dt>قيمة الحساب</dt><dd class="num">${f.money(acct.accountValue)}</dd><dt>قابل للسحب</dt><dd class="num">${f.money(acct.withdrawable)}</dd></dl>
      ${acct.positions.length ? html`<ul class="rows">${acct.positions.map((p) => html`<li class="row compact"><div class="name"><b>${p.coin}</b><small>${f.SIDE_AR[p.side]} <span class="num">${f.lev(p.leverage)}</span></small></div>
        <div class="sub"><span>الدخول <span class="num">${f.price(p.entryPx)}</span></span><span>التصفية <span class="num">${f.price(p.liquidationPx)}</span></span><span>التمويل المدفوع <span class="num">${f.money(p.fundingPaid)}</span></span></div>
        <div class="end"><span class="num ${p.unrealizedPnl >= 0 ? 'long-t' : 'short-t'}">${f.money(p.unrealizedPnl)}</span></div></li>`)}</ul>` : html`<p class="muted">لا توجد مراكز مفتوحة.</p>`}` : html`<button class="btn" data-act="load-positions">اعرض المراكز</button>`}

    <h2>رصيد سولانا</h2>
    ${!SOL_RE.test(s.solAddress || '') ? html`<p class="muted">أضف عنوان سولانا لتشوف عملاتك وقيمتها.</p>` : holdings.loading ? html`<p class="muted">جاري القراءة…</p>` : holdings.error ? html`<div class="note danger">تعذّرت قراءة المحفظة: ${holdings.error}. جرّب رابط RPC خاص من الإعدادات.</div>` : holdings.data ? html`
      <dl class="kv panel"><dt>SOL</dt><dd class="num">${holdings.data.sol.toFixed(4)}</dd></dl>
      <ul class="rows">${holdings.data.tokens.slice(0, 40).map((t) => html`<li><a class="row compact" href="#/meme/${encodeURIComponent(t.mint)}"><div class="name"><b>${t.symbol}</b></div><div class="sub"><span class="num">${t.amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}</span></div><div class="end"><span class="num">${t.value !== null ? f.money(t.value) : '—'}</span></div></a></li>`)}</ul>` : ''}
    ${s.solAddress || s.evmAddress ? html`<div class="btn-row"><button class="btn danger" data-act="forget-wallet">انسَ العناوين</button></div>` : ''}`;
}

export function renderJournal() {
  const all = db.journal;
  const closed = all.filter((j) => j.status === 'closed' && Number.isFinite(j.R));
  const wins = closed.filter((j) => j.R > 0).length;
  const totalR = closed.reduce((s, j) => s + j.R, 0);
  const pnl = closed.reduce((s, j) => s + (Number.isFinite(j.pnlUsd) ? j.pnlUsd : 0), 0);
  return html`
    <h1>دفتر الصفقات</h1>
    <p class="fine">سجّل كل صفقة تدخلها لتعرف نتيجتك الحقيقية، لا نتيجة الاختبار التاريخي.</p>
    ${closed.length ? html`<div class="meter">
      <div><span>صفقات مغلقة</span><b class="num">${closed.length}</b></div>
      <div><span>نسبة الربح</span><b class="num">${Math.round((wins / closed.length) * 100)}%</b></div>
      <div><span>المجموع</span><b class="num ${totalR >= 0 ? 'long-t' : 'short-t'}">${f.r(totalR, 1)}</b></div>
      <div><span>الربح/الخسارة</span><b class="num ${pnl >= 0 ? 'long-t' : 'short-t'}">${f.money(pnl)}</b></div>
    </div>` : ''}
    ${all.length ? html`<ul class="rows">${all.map((j) => html`<li class="row compact">
      <div class="name"><b>${j.symbol}</b><small>${f.SIDE_AR[j.side] || ''} ${j.kind === 'perp' && j.leverage ? f.lev(j.leverage) : ''}</small></div>
      <div class="sub"><span>${f.day(j.openedAt)}</span><span>الدخول <span class="num">${f.price(j.entry)}</span></span><span>الوقف <span class="num">${f.price(j.stop)}</span></span>
        ${j.status === 'closed' ? html`<span>الخروج <span class="num">${f.price(j.exit)}</span></span>` : html`<span class="field" style="margin:0"><input type="number" inputmode="decimal" step="any" placeholder="سعر الخروج" aria-label="سعر الخروج" data-change="close-journal" data-id="${j.id}"></span>`}</div>
      <div class="end">${j.status === 'closed' ? html`<span class="num ${j.R > 0 ? 'long-t' : 'short-t'}">${f.r(j.R)}</span>` : html`<span class="muted">مفتوحة</span>`}<button class="btn danger" data-act="del-journal" data-id="${j.id}">احذف</button></div>
    </li>`)}</ul>` : html`<p class="muted">الدفتر فارغ. من أي صفقة اضغط «سجّل في الدفتر».</p>`}`;
}

let calc = { side: 'long', entry: 100000, stop: 99000, maxLev: 40, lev: 20 };

function calcOut() {
  const s = db.settings;
  const c = calc;
  if (!(c.entry > 0) || !(c.stop > 0) || c.entry === c.stop) return html`<p class="muted">أدخل سعر دخول ووقف مختلفين.</p>`;
  const side = c.stop < c.entry ? 'long' : 'short';
  const mmr = mmrFromMaxLeverage(c.maxLev);
  const lev = Math.min(c.lev, c.maxLev);
  const z = positionSize({ balance: s.accountUsd, riskPct: s.riskPct, entry: c.entry, stop: c.stop, leverage: lev, feePct: PHANTOM_FEE_PCT, maxLeverage: c.maxLev });
  const safe = maxSafeLeverage({ entry: c.entry, stop: c.stop, side, mmr, maxLeverage: c.maxLev });
  const liqMax = liquidationPrice({ entry: c.entry, leverage: c.maxLev, side, mmr });
  return html`
    <dl class="kv panel">
      <dt>الاتجاه</dt><dd>${f.SIDE_AR[side]}</dd>
      <dt>مسافة الوقف</dt><dd class="num">${z.stopDistPct.toFixed(2)}%</dd>
      <dt>أعلى رافعة آمنة</dt><dd class="num">${f.lev(safe)}</dd>
      <dt>الكمية</dt><dd class="num">${z.qty.toPrecision(6)}</dd>
      <dt>قيمة المركز</dt><dd class="num">${f.money(z.notional)}</dd>
      <dt>الهامش</dt><dd class="num">${f.money(z.margin)}</dd>
      <dt>الخسارة عند الوقف</dt><dd class="num short-t">${f.money(z.riskUsd)}</dd>
      <dt>الرسوم</dt><dd class="num">${f.money(z.feesUsd)}</dd>
      <dt>التصفية بهذه الرافعة</dt><dd class="num">${f.price(z.liqPrice)} (${z.liqDistPct.toFixed(2)}%)</dd>
      <dt>التصفية بأقصى رافعة</dt><dd class="num">${f.price(liqMax)}</dd>
    </dl>
    ${z.liqBeforeStop ? html`<div class="note danger">التصفية قبل الوقف! خفّض الرافعة.</div>` : !z.safe ? html`<div class="note">التصفية قريبة من الوقف. الرافعة الآمنة حتى ${safe}×.</div>` : ''}`;
}

export function renderCalc() {
  const s = db.settings;
  return html`
    <h1>حاسبة الرافعة والحجم</h1>
    <p class="fine">الحجم يُحسب من المخاطرة: كم تخسر إذا ضرب الوقف. الرافعة تحدد الهامش ومكان التصفية فقط. الحساب يطابق صيغة Hyperliquid للهامش المعزول ورسوم Phantom.</p>
    <div class="grid2">
      <div class="field"><label for="c-entry">سعر الدخول</label><input id="c-entry" type="number" inputmode="decimal" step="any" value="${calc.entry}" data-input="calc" data-key="entry"></div>
      <div class="field"><label for="c-stop">وقف الخسارة</label><input id="c-stop" type="number" inputmode="decimal" step="any" value="${calc.stop}" data-input="calc" data-key="stop"></div>
      <div class="field"><label for="c-lev">الرافعة</label><input id="c-lev" type="number" inputmode="numeric" min="1" max="100" value="${calc.lev}" data-input="calc" data-key="lev"></div>
      <div class="field"><label for="c-max">أقصى رافعة للسوق</label>
        <select id="c-max" data-input="calc" data-key="maxLev">${[3, 5, 10, 20, 25, 40, 50].map((x) => html`<option value="${x}" ${calc.maxLev === x ? 'selected' : ''}>${x}×</option>`)}</select></div>
      <div class="field"><label for="c-acct">رصيد الحساب $</label><input id="c-acct" type="number" inputmode="decimal" value="${s.accountUsd}" data-change="setting" data-key="accountUsd"></div>
      <div class="field"><label for="c-risk">المخاطرة %</label><input id="c-risk" type="number" inputmode="decimal" step="0.1" value="${s.riskPct}" data-change="setting" data-key="riskPct"></div>
    </div>
    <div id="calc-out">${calcOut()}</div>`;
}

export const inputs = {
  calc: (el) => {
    calc[el.dataset.key] = Number(el.value);
    const out = document.getElementById('calc-out');
    if (out) out.innerHTML = calcOut().toString();
  },
};

export const changes = {
  addr: (el) => {
    const key = el.dataset.key;
    const val = el.value.trim();
    const ok = val === '' || (key === 'solAddress' ? SOL_RE.test(val) : EVM_RE.test(val));
    if (!ok) { toast('العنوان غير صالح', 'warn'); return; }
    setSettings({ [key]: val });
    if (key === 'evmAddress') loadPositions().then(rerender);
    else { holdings = { addr: null }; rerender(); }
  },
  'close-journal': (el) => { closeJournal(el.dataset.id, Number(el.value)); rerender(); },
};

export const actions = {
  'connect-sol': async () => {
    try {
      const r = await globalThis.phantom.solana.connect();
      setSettings({ solAddress: r.publicKey.toString() });
      holdings = { addr: null };
      rerender();
    } catch { toast('لم يتم الربط', 'warn'); }
  },
  'connect-evm': async () => {
    try {
      const [a] = await globalThis.phantom.ethereum.request({ method: 'eth_requestAccounts' });
      if (EVM_RE.test(a)) { setSettings({ evmAddress: a }); await loadPositions(); rerender(); }
    } catch { toast('لم يتم الربط', 'warn'); }
  },
  'load-positions': async () => { await loadPositions(); rerender(); },
  'forget-wallet': () => { setSettings({ solAddress: '', evmAddress: '' }); holdings = { addr: null }; loadPositions(); rerender(); },
  'del-journal': (el) => { removeJournal(el.dataset.id); rerender(); },
};
