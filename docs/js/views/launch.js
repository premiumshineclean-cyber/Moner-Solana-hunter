// One launch: why it scored what it did, the safety checklist, the on-chain
// check of its first blocks, and the entry and exit plan.
import { html, toast } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { db, setSettings } from '../store.js';
import { radar } from '../radarRuntime.js';
import { STAGE_AR, VERDICT_AR, SNIPE_SLOTS, CHECK_WHY_AR, PUMP, checklist, shortAddr, isAddress } from '../engines/radar.js';
import { LAUNCH_PICK_MS } from '../engines/picks.js';
import { launchAsPick } from '../phonePicks.js';
import { judgement, verdictStrip } from '../ui/judge.js';
import { rerender, currentHash } from '../ui/bus.js';
import { progressLine, errorNote, disclaimer, screenDetails } from '../ui/parts.js';

let v = { mint: null, loading: false, error: null };

function load(mint) {
  v = { mint, loading: true, error: null };
  radar.lookup(mint)
    .catch((e) => { if (v.mint === mint) v.error = e.message || 'تعذّر جلب بيانات العملة'; })
    .finally(() => {
      if (v.mint !== mint) return;
      v.loading = false;
      if (currentHash() === `#/launch/${mint}`) rerender();
    });
}

const rule = (r) => (r ? html` <a class="rule" href="${r.url}" target="_blank" rel="noopener noreferrer">×${r.n} فيديو</a>` : '');
const pct = (x) => (Number.isFinite(x) ? `${x.toFixed(1)}%` : '—');
const signed = (x) => (Number.isFinite(x) ? f.pct(x, 0) : '—');

function marketPanel(m) {
  return html`<dl class="kv panel">
    <dt>السعر</dt><dd class="num">${f.price(m.priceUsd)}</dd>
    <dt>القيمة السوقية</dt><dd class="num">${f.usd(m.mcapUsd)}</dd>
    <dt>آخر 5 دقايق</dt><dd><span class="num ${m.chgM5 >= 0 ? 'long-t' : 'short-t'}">${signed(m.chgM5)}</span> · شراء <span class="num">${m.buysM5}</span> / بيع <span class="num">${m.sellsM5}</span> · حجم <span class="num">${f.usd(m.volM5)}</span></dd>
    <dt>آخر ساعة</dt><dd><span class="num ${m.chgH1 >= 0 ? 'long-t' : 'short-t'}">${signed(m.chgH1)}</span> · شراء <span class="num">${m.buysH1}</span> / بيع <span class="num">${m.sellsH1}</span> · حجم <span class="num">${f.usd(m.volH1)}</span></dd>
    <dt>السيولة</dt><dd class="num">${Number.isFinite(m.liqUsd) ? f.usd(m.liqUsd) : '—'}</dd>
    <dt>المنصة</dt><dd>${m.dex || '—'} <span class="fine">(DexScreener ${f.ago(m.at)})</span></dd>
  </dl>`;
}

function forensicsPanel(l) {
  const z = l.forensics;
  if (!z) {
    return html`<div class="panel">
      <p>بيقرأ أول ${SNIPE_SLOTS + 1} بلوكات بعد الإنشاء: مين اشترى مع المطوّر بنفس البلوك (بنادل)، مين قنص بعده، قديش معه المطوّر هلق، وقديش معهم أعلى 10 حاملين.</p>
      <button class="btn primary" data-act="launch-inspect">افحص على السلسلة</button>
    </div>`;
  }
  if (z.running) return progressLine('عم يقرأ أول البلوكات على السلسلة…');
  if (z.error) return html`${errorNote(z.error, 'launch-inspect')}${safetyPanel(l)}`;
  if (z.tooMany) return html`<div class="note">العملة فيها أكثر من ${z.txCount} عملية: قديمة أو نشطة كثير لنلاقي بلوك إنشائها، فجرّبنا فحص قسم الميم بدالها (تحت). البنادل كمان على Bubblemaps أو GMGN من الروابط تحت.</div>${safetyPanel(l)}`;
  return html`
    <dl class="kv panel">
      <dt>بلوك الإنشاء</dt><dd>${z.bundleTx} عملية؛ ${z.bundlers} محفظة غير المطوّر اشترت <b class="num ${z.bundlePct >= 10 ? 'short-t' : ''}">${pct(z.bundlePct)}</b></dd>
      <dt>قنّاصين (${SNIPE_SLOTS} بلوكات بعده)</dt><dd>${z.snipers} محفظة اشترت <b class="num ${z.sniperPct > 15 ? 'short-t' : ''}">${pct(z.sniperPct)}</b></dd>
      <dt>المطوّر</dt><dd>${z.dev ? html`<a href="https://solscan.io/account/${encodeURIComponent(z.dev)}" target="_blank" rel="noopener noreferrer" dir="ltr">${shortAddr(z.dev)}</a>` : '—'}: اشترى ${pct(z.devBoughtPct)} ومعه هلق ${pct(z.devNowPct)}${z.devSold ? html` <b class="short-t">باع</b>` : ''}</dd>
      <dt>أعلى 10 حاملين</dt><dd><b class="num ${z.top10Pct >= 30 ? 'short-t' : ''}">${pct(z.top10Pct)}</b>${z.excludedPool ? html` <span class="fine">بدون حساب المنحنى أو المسبح</span>` : ''}</dd>
    </dl>
    ${z.partial ? html`<p class="fine">ما قدرنا نقرأ كل العمليات (حد الـ RPC): النسب «على الأقل».</p>` : ''}
    <p class="fine">فُحص ${f.ago(z.checkedAt)}. <button class="btn small" data-act="launch-inspect">أعد الفحص</button></p>`;
}

// The meme safety screen, for a launch the on-chain check could not measure.
function safetyPanel(l) {
  const sc = l.safety;
  if (!sc) return '';
  if (sc.running) return progressLine('عم يفحصها على RugCheck وtrench.bot…');
  if (sc.error) return html`<p class="fine">الفحص الأمني ما اكتمل: ${sc.error}</p>`;
  return screenDetails(sc);
}

function planSection(l) {
  const p = radar.plan(l.mint);
  if (!p) return '';
  return html`
    <h2>الخطة</h2>
    <div class="panel plan">
      <p>الحجم المقترح: <b class="num">${f.money(p.size)}</b> <span class="fine">(${db.settings.launchSizePct}% من صفقة ميم عادية <span class="num">${f.money(p.perTrade)}</span>، لأن الإطلاقات أخطر)</span></p>
      <h3>الدخول</h3>
      <ul>${p.entry.map((x) => html`<li>${x.text}${rule(x.rule)}</li>`)}</ul>
      <h3>الخروج</h3>
      <ul>${p.exits.map((x) => html`<li>${x.text}${rule(x.rule)}${p.levels ? html` <span class="num fine">${f.price(x.mult === 2 ? p.levels.x2 : p.levels.x4)}</span>` : ''}</li>`)}</ul>
      <h3>الحماية</h3>
      <ul>${p.stops.map((x) => html`<li>${x.text}${rule(x.rule)}</li>`)}</ul>
      ${p.levels?.anchor === 'graduation'
        ? html`<p class="fine">الأسعار محسوبة من مستوى التخرج ${f.price(p.levels.entry)}، يعني إذا دخلت عند الرجعة: الوقف −30% عند ${f.price(p.levels.stop)}.${p.levels.price > 0 ? ` السعر هلق ${f.price(p.levels.price)}.` : ''} احسبها من سعر دخولك الفعلي.</p>`
        : p.levels ? html`<p class="fine">الأسعار مثال إذا دخلت هلق على ${f.price(p.levels.entry)}: الوقف −30% عند ${f.price(p.levels.stop)}. احسبها من سعر دخولك الفعلي.</p>` : ''}
    </div>`;
}

function linksRow(l) {
  const m = l.mint;
  const own = [l.meta?.twitter, l.meta?.telegram, l.meta?.website].filter(Boolean);
  const items = [
    [`https://pump.fun/coin/${m}`, 'pump.fun'],
    [l.market?.url || `https://dexscreener.com/solana/${m}`, 'DexScreener'],
    [`https://phantom.app/ul/v1/fungible?token=${encodeURIComponent(`solana:101/address:${m}`)}`, 'افتح في Phantom'],
    [`https://x.com/search?q=${encodeURIComponent(m)}&f=live`, 'مين بينشر العنوان على X'],
    l.symbol ? [`https://x.com/search?q=${encodeURIComponent(`$${l.symbol}`)}&f=live`, `$${l.symbol} على X الآن`] : null,
    l.meta?.twitter ? [l.meta.twitter, 'X المشروع'] : null,
    l.meta?.telegram ? [l.meta.telegram, 'تيليجرام'] : null,
    l.meta?.website ? [l.meta.website, 'موقع المشروع'] : null,
    ...(l.market?.links || []).filter((x) => !own.includes(x.url)).slice(0, 3).map((x) => [x.url, x.type]),
    l.creator ? [`https://solscan.io/account/${l.creator}`, 'محفظة المطوّر'] : null,
    [`https://gmgn.ai/sol/token/${m}`, 'GMGN'],
    [`https://app.bubblemaps.io/sol/token/${m}`, 'Bubblemaps'],
  ].filter(Boolean);
  return html`<div class="links">${items.map(([u, t]) => html`<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`)}</div>`;
}

// The recommendation, or why the hunt does not rank this launch.
function verdictSection(l) {
  const p = launchAsPick(l);
  if (p) return judgement(p);
  const dangers = (l.flags || []).filter((x) => x.level === 'danger').map((x) => x.text);
  const later = 'شوفها بفاحص الميم: هونيك بتنفحص متل أي ميم كوين';
  const [key, why, need] = l.verdict === 'danger' || dangers.length ? ['risky', dangers.length ? dangers : ['الرادار لقى فيها علامات خطر'], 'ابعد عنها، في فرص غيرها']
    : l.migrated ? ['wait', ['تخرّجت من منحنى pump.fun، فما عادت إطلاق جديد'], later]
      : Date.now() - (l.createdAt || 0) >= LAUNCH_PICK_MS ? ['wait', ['مرق على إطلاقها أكتر من نص ساعة'], later]
        : l.verdict === 'weak' ? ['wait', ['الرادار ما لقى فيها إشارة قوية لهلق'], 'استنى لحد ما تكمل بنود الفحص']
          : ['wait', ['لسا ما في معلومات كافية لنحكم عليها'], 'افحصها على السلسلة من الزر تحت'];
  return html`<section class="judge" aria-label="التوصية">${verdictStrip({ kind: 'launch', verdict: { key, why, need } })}</section>`;
}

export function render({ mint }) {
  if (!isAddress(mint)) return html`<h1>إطلاق</h1>${errorNote('عنوان العملة مش صالح')}<div class="btn-row"><a class="btn" href="#/radar">الرادار</a></div>`;
  const known = radar.open(mint);
  if (v.mint !== mint) {
    if (!known || !known.market) load(mint);
    else v = { mint, loading: false, error: null };
  }
  const l = radar.get(mint);
  if (!l) return html`<h1>إطلاق</h1>${v.error ? errorNote(v.error, 'launch-reload') : progressLine('جلب بيانات العملة…')}`;
  const p = Number.isFinite(l.progress) ? Math.round(l.progress * 100) : null;
  const followed = (db.settings.trackedDevs || []).includes(l.creator);
  return html`
    <h1>${l.symbol || shortAddr(l.mint)} <span class="h-sub">${l.name}</span></h1>
    <div class="brief-meta">
      <span>${l.seen === 'created' ? `انطلقت ${f.ago(l.createdAt)}` : `أول ما شفناها ${f.ago(l.createdAt)}`}</span>
      <span>${STAGE_AR[l.stage] || ''}</span>
      <span class="lr-score ${l.verdict || 'weak'}">الرادار ${l.score ?? '—'}/100 · ${VERDICT_AR[l.verdict] || ''}</span>
    </div>
    ${v.loading ? progressLine('جلب بيانات السوق…') : ''}
    ${v.error ? errorNote(v.error, 'launch-reload') : ''}
    ${verdictSection(l)}
    ${p !== null ? html`<div class="curve"><progress max="100" value="${p}" aria-label="منحنى الإطلاق ${p}%"></progress><span class="fine">${l.migrated ? 'تخرجت من منحنى pump.fun' : `منحنى الإطلاق تقريباً ${p}%: التخرج عند 100% (قيمة سوقية حوالي ${l.market?.solUsd > 0 ? f.usd(PUMP.gradMcapSol * l.market.solUsd) : '70 ألف دولار'})`}</span></div>` : ''}
    ${l.market ? marketPanel(l.market) : ''}

    <h2>شو شاف الرادار</h2>
    ${l.flags?.length ? html`<ul class="flags">${l.flags.map((x) => html`<li class="${x.level}">${x.text}${rule(x.rule)}</li>`)}</ul>` : html`<p class="muted">لسا ما في معلومات كافية.</p>`}

    <h2>قائمة الفحص قبل الشراء</h2>
    <ul class="checklist">${checklist(l).map((c) => html`<li class="${c.ok === true ? 'ok' : c.ok === false ? 'bad' : 'unk'}"><span aria-hidden="true">${c.ok === true ? '✓' : c.ok === false ? '✗' : '؟'}</span> ${c.text}${c.ok === null ? html` <span class="fine">(${CHECK_WHY_AR[c.why] || 'مش معروف'})</span>` : ''}</li>`)}</ul>

    <h2>فحص السلسلة</h2>
    ${forensicsPanel(l)}

    ${planSection(l)}

    <h2>روابط</h2>
    ${linksRow(l)}
    <p class="fine">بحث X المباشر بيوريك مين عم ينشر العملة هلق: حسابات حقيقية بمتابعين ولا بوتات بتكرر نفس الكلام.</p>
    <div class="btn-row">
      <button class="btn" data-act="launch-copy">انسخ العنوان</button>
      ${l.creator ? html`<button class="btn" data-act="${followed ? 'launch-unfollow' : 'launch-follow'}">${followed ? 'وقّف متابعة المطوّر' : 'تابع هذا المطوّر'}</button>` : ''}
      ${l.market ? html`<a class="btn" href="#/meme/${l.mint}">افحصها بفاحص الميم</a>` : ''}
      <a class="btn" href="#/radar">الرادار</a>
    </div>
    ${disclaimer()}`;
}

function setDevs(list) {
  setSettings({ trackedDevs: [...new Set(list.filter(isAddress))].slice(0, 50) });
  radar.refresh();
  rerender();
}

export const actions = {
  'launch-inspect': () => { if (v.mint) radar.inspect(v.mint); rerender(); },
  'launch-reload': () => { v = { mint: null, loading: false, error: null }; rerender(); },
  'launch-follow': () => {
    const l = radar.get(v.mint);
    if (!l?.creator) return;
    setDevs([...(db.settings.trackedDevs || []), l.creator]);
    toast('رح ينبهك أول ما يطلق هالمطوّر عملة جديدة', 'ok');
  },
  'launch-unfollow': () => {
    const l = radar.get(v.mint);
    setDevs((db.settings.trackedDevs || []).filter((d) => d !== l?.creator));
    toast('وقفت المتابعة', 'ok');
  },
  'launch-copy': async () => {
    try {
      await navigator.clipboard.writeText(v.mint);
      toast('انتسخ عنوان العملة', 'ok');
    } catch {
      toast('النسخ غير متاح هنا', 'warn');
    }
  },
};
