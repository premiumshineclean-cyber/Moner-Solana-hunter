// The Telegram bot's replies, written from the same snapshot the app reads, so
// the two never disagree. Plain text: coin names and headlines come from
// strangers, and nothing they contain may format a message or become a link.
import * as f from '../docs/js/ui/format.js';
import { SRC_AR } from '../docs/js/engines/narratives.js';
import { KIND_AR as STORY_AR } from '../docs/js/engines/early.js';
import { ENTER_MIN } from '../docs/js/engines/score.js';
import { factorAr } from '../docs/js/engines/judge.js';
import { movedWeights, waitAr } from '../docs/js/engines/outcomes.js';
import { PICK_STRONG } from '../docs/js/engines/picks.js';

export const DISCLAIMER = 'هذه معلومات تعليمية، وليست نصيحة مالية.';

// A token's name or a headline can hold a domain, and Telegram turns a bare
// domain into a link. Breaking its dot keeps only our own links clickable.
export const defang = (s) => String(s || '').replace(/([a-z0-9-])\.([a-z]{2,})/gi, '$1․$2');

const VERDICT_ICON = { enter: '✅', wait: '⏳', risky: '⛔' };
const KIND = { launch: 'إطلاق جديد', meme: 'ميم' };
const LEV_ICON = { safe: '✓', tight: '⚠' };
const DIR_ICON = { up: '↗', down: '↘', flat: '→', new: '🆕' };
const LAUNCHES = ['إطلاق واحد', 'إطلاقين', 'إطلاقات', 'إطلاق'];
const pc = (x) => (Number.isFinite(x) ? `${Math.round(x)}%` : '—');
const has = (x) => x !== null && x !== undefined && Number.isFinite(x);
const keep = (list) => list.filter((x) => x !== '' && x !== null && x !== undefined && x !== false);

// --- one trade ------------------------------------------------------------------------

function levelLines(p) {
  const lv = p.levels;
  if (!lv) return [];
  const goals = (lv.targets || []).slice(0, 3).map((t) => f.price(t.px)).join(' ثم ');
  const zone = has(lv.lo) && has(lv.hi) ? `ادخل بين ${f.price(lv.lo)} و${f.price(lv.hi)}` : `ادخل ${f.price(lv.entry)}`;
  return [`${zone} · وقف ${f.price(lv.stop)} (${lv.stopPct.toFixed(1)}%)`, goals ? `الأهداف ${goals}` : ''];
}

function levLine(p) {
  if (!p.lev?.rows?.length) return '';
  const rows = p.lev.rows.map((r) => `${r.lev}x ${LEV_ICON[r.status] || '✗'}${r.lev === p.lev.pick ? '⭐' : ''}`).join(' · ');
  return `الرافعة ${rows} (آمنة لحد ${p.lev.safeMax ?? p.plan?.safeLeverage}x)`;
}

// A judged trade in full: what it is, what to do, how sure, where, and why.
export function tradeLines(p, { n = 0, deep = false } = {}) {
  const v = p.verdict;
  const good = p.parts.filter((x) => x.pts > 0).sort((a, b) => b.pts - a.pts);
  const bad = p.parts.filter((x) => x.pts < 0).sort((a, b) => a.pts - b.pts);
  const what = p.kind === 'perp' ? `${p.title} ${f.SIDE_AR[p.side]}` : `${defang(p.title)} (${KIND[p.kind] || 'ميم'})`;
  const c = p.confidence;
  const m = deep ? 4 : 2;
  const body = keep([
    v ? `${VERDICT_ICON[v.key] || ''} ${v.ar}${v.key !== 'enter' && v.need ? ` — ${v.need}` : ''}` : '',
    [c && `الثقة ${pc(c.pct)}`, p.explosive && `قابلية الانفجار ${p.explosive.ar} (${p.explosive.score})`, p.risk && `المخاطرة ${p.risk.ar}`].filter(Boolean).join(' · '),
    ...levelLines(p),
    levLine(p),
    ...good.slice(0, m).map((x) => `＋ ${x.label}`),
    ...(p.limits || []).slice(0, deep ? 3 : 1).map((x) => `⚠️ ${x.text}`),
    ...bad.filter((x) => !(p.limits || []).slice(0, 3).some((l) => l.text === x.label)).slice(0, deep ? 4 : 1).map((x) => `－ ${x.label}`),
    c?.missing?.length ? `ناقص: ${c.missing.slice(0, deep ? 6 : 3).map((x) => x.ar || x).join('، ')}` : '',
    p.odds ? `بهالدرجة نجح ${pc(p.odds.upPct)} من ${p.odds.n} قبلها (طلعت 50% قبل ما تنزل 30%)` : '',
  ]);
  return [`${n ? `${n}) ` : ''}${what} — ${p.score}/100`, ...body.map((x) => `   ${x}`)];
}

export function topText(s, n = 3) {
  const { list, compare } = s.picks;
  if (!list.length) return ['ما في صفقة بتستاهل هلق: لا إشارة رافعة مجرّبة ولا إطلاق نظيف ولا ميم بمنطقة الدخول.', 'الانتظار كمان قرار.', DISCLAIMER].join('\n');
  const best = list[0];
  const out = [best.score >= PICK_STRONG
    ? '🎯 أقوى الصفقات هلق'
    : `⚠️ ولا صفقة قوية هلق: أعلى تقييم ${best.score}/100 وأقل درجة للدخول ${ENTER_MIN}. هدول الأقرب، والانتظار كمان قرار.`];
  if (s.market) out.push(`السوق العام: ${s.market.ar}`);
  for (const [i, p] of list.slice(0, n).entries()) out.push('', ...tradeLines(p, { n: i + 1 }));
  if (compare.length) out.push('', `ليش الأولى أفضل: ${compare.slice(0, 3).join('؛ ')}`);
  if (list.slice(0, n).some((p) => p.lev)) out.push('', 'الرافعة: ✓ آمنة · ⚠ ضيّقة · ✗ بتتصفّى قبل الوقف · ⭐ المقترحة');
  out.push(DISCLAIMER);
  return out.join('\n');
}

// --- one coin the user asked about -------------------------------------------------------

export function coinText(p, { mint = '', name = '', price = NaN, mcap = NaN, market = null } = {}) {
  return keep([
    `🔎 ${defang(name || p.title)}`,
    keep([has(price) && `السعر ${f.price(price)}$`, has(mcap) && `القيمة ${f.usd(mcap)}`]).join(' · '),
    '',
    ...tradeLines(p, { deep: true }),
    p.explosive?.why?.length ? `   قابلية الانفجار: ${p.explosive.why.join('، ')}` : '',
    market ? `   السوق العام: ${market.ar}` : '',
    '',
    mint ? `العنوان: ${mint}` : '',
    DISCLAIMER,
  ].map((x) => (x === '' ? '\n' : x))).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// --- stories before their coin ----------------------------------------------------------

const srcs = (list) => list.map((x) => SRC_AR[x] || x).join('، ');

export function earlyText(s, n = 4) {
  const e = s.trends?.early;
  if (!e?.list?.length) return ['🌅 ما في موضوع بيستاهل هلق: ولا خبر عم يسخن وما إله عملة.', e?.known === false ? 'السيرفر لسا عم يتعلّم المستوى العادي للأخبار (أول ساعتين).' : ''].filter(Boolean).join('\n');
  const strong = e.list.filter((x) => x.level === 'strong');
  const shown = (strong.length ? strong : e.list.filter((x) => x.level === 'watch')).slice(0, n);
  const out = [strong.length ? '🌅 إشارات مبكرة قوية' : '🌅 ما في إشارة مبكرة قوية هلق.'];
  if (!strong.length && shown.length) out.push('هدول للمراقبة بس:');
  for (const [i, x] of shown.entries()) {
    out.push('', `${i + 1}) «${defang(x.name)}» — ${x.heat.ar} ${x.heat.score}/100 ${DIR_ICON[x.heat.dir] || ''} (${x.kindAr || STORY_AR[x.kind] || ''})`);
    out.push(`   ${x.p ? `احتمال عملة عليه: ساعة ${x.p.h1}% · 6 ساعات ${x.p.h6}% · يوم ${x.p.h24}%` : `انطلقت عليه ${f.count(x.coins.n, f.COINS)} بآخر 6 ساعات`}`);
    out.push(`   الثقة ${x.confidence.ar} (${x.confidence.pct}%)${x.confidence.holds.length ? `: ${x.confidence.holds[0]}` : ''}`);
    for (const w of x.why.slice(0, 3)) out.push(`   • ${w}`);
    if (x.p && x.tickers?.length) out.push(`   رموز متوقعة: ${x.tickers.join('، ')}`);
  }
  const r = e.record;
  if (r?.n) out.push('', `سجل التوقعات: ${r.hit} من ${r.n} انطلقت عليهم عملة خلال يوم.`);
  if (!e.known) out.push('', 'السيرفر لسا عم يتعلّم المستوى العادي للأخبار (أول ساعتين).');
  out.push('', 'لا تشتري عملة بس لأنها على اسم ترند: افحصها أول.', DISCLAIMER);
  return out.join('\n');
}

export function trendsText(s) {
  const list = (s.trends?.hot || []).filter((h) => !h.crypto).slice(0, 8);
  if (!list.length) return 'ما في ترند عالمي قوي هلق (أو لسا عم نقرأ الأخبار).';
  const out = ['🌍 الترندات العالمية هلق:'];
  for (const h of list) out.push(`• «${defang(h.term)}» — ${srcs(h.sources)} — ${h.launches ? `${f.count(h.launches, f.COINS)} انطلقت عليه آخر 6 ساعات` : 'لسا ما في عملة عليه'}`);
  if (!s.trends.warm) out.push('', 'السيرفر لسا عم يتعلّم المستوى العادي للأخبار (أول ساعتين).');
  out.push('', 'المواضيع اللي ممكن تصير عملة: /early', DISCLAIMER);
  return out.join('\n');
}

// --- the market --------------------------------------------------------------------------

const MARKET_SO = {
  on: 'السوق مساعد: الإشارات الجيدة إلها ظهر، بس قواعد الوقف والحجم ما بتتغيّر.',
  neutral: 'السوق محايد: اعتمد على جودة الصفقة نفسها.',
  off: 'أغلب العملات بتنزل مع السوق: حجم أصغر، أو استنى.',
};

export function marketText(s) {
  const m = s.market;
  if (!m) return 'لسا ما قدرنا نقرأ السوق العام. جرّب بعد كم دقيقة.';
  return keep([
    `📊 السوق العام: ${m.ar} (${m.score > 0 ? '+' : ''}${m.score} من 100)`,
    ...m.parts.map((p) => `${p.pts > 0 ? '＋' : p.pts < 0 ? '－' : '•'} ${p.text}`),
    MARKET_SO[m.level] || '',
    `آخر قراءة ${f.ago(m.at, s.at)}`,
    DISCLAIMER,
  ]).join('\n');
}

// --- paper trades --------------------------------------------------------------------------

const HORIZON_AR = { h1: 'ساعة', h4: '4 ساعات', h24: 'يوم' };

function kindLine(label, k) {
  if (!k.n) return `${label}: ولا صفقة مسكّرة لسا (${k.open} مفتوحة)`;
  return `${label}: ${f.count(k.n, f.TRADES)} مسكّرة، ربح ${pc(k.winRate)}، متوسط ${f.pct(k.avgPct)}، وصل 2x ${k.hit2x}`;
}

export function paperText(s) {
  const pp = s.paper.perps;
  const sp = s.paper.spot.stats;
  const { enter, test } = sp.byTier || {};
  const marks = Object.entries(sp.horizons || {}).filter(([, v]) => v.n);
  return keep([
    '📒 الصفقات الوهمية على السيرفر',
    pp.stats.n ? `الرافعة: ${f.count(pp.stats.n, f.TRADES)} مسكّرة، ربح ${pc(pp.stats.winRate)}، المجموع ${f.r(pp.stats.totalR || 0)}` : `الرافعة: ولا صفقة مسكّرة لسا (${pp.open.length} مفتوحة)`,
    kindLine('الإطلاقات', sp.byKind.launch),
    kindLine('الميمز', sp.byKind.meme),
    marks.length ? `\nبعد الشراء بـ: ${marks.map(([k, v]) => `${HORIZON_AR[k]} ربحانة ${pc(v.winRate)} (وسطي ${f.pct(v.medianPct)})`).join(' · ')}` : '',
    has(sp.avgUpPct) ? `وسطياً طلعت لأعلى ${f.pct(sp.avgUpPct, 0)} ونزلت لأدنى ${f.pct(sp.avgDownPct, 0)}` : '',
    enter?.n || test?.n ? `«مناسبة للدخول»: ${enter?.n ? `ربح ${pc(enter.winRate)} على ${enter.n}` : 'لسا ولا وحدة'} · التجريبية: ${test?.n ? `ربح ${pc(test.winRate)} على ${test.n}` : 'لسا ولا وحدة'}` : '',
    `\nمفتوحة هلق: ${pp.open.length} رافعة و${sp.open} سبوت`,
    DISCLAIMER,
  ]).join('\n');
}

// --- what the results taught ---------------------------------------------------------------

function outcomeLines(label, k) {
  if (!k) return [];
  const { all, bands, verdicts } = k;
  if (!all.n) return [`${label}: لسا ولا نتيجة كاملة (${k.open} عم تنتابع 24 ساعة)`];
  const rate = (x) => (x?.n >= 5 ? `${pc(x.upPct)} (${x.n})` : `— (${x?.n || 0})`);
  return [
    `${label}: ${all.n} نتيجة، نجح ${pc(all.upPct)}، ووصل 2x ${pc(all.x2Pct)}`,
    `   حسب الدرجة: ${bands.map((b) => `${b.to >= 100 ? `${b.from}+` : b.from === 0 ? `تحت ${b.to}` : `${b.from}-${b.to - 1}`} ${rate(b)}`).reverse().join(' · ')}`,
    `   ✅ ${rate(verdicts.enter)} · ⏳ ${rate(verdicts.wait)} · ⛔ ${rate(verdicts.risky)}`,
  ];
}

export function learnText(s) {
  const o = s.outcomes;
  if (!o) return 'التعلّم من النتائج لسا ما بلّش.';
  const kinds = Object.entries(o.learn || {});
  const moved = kinds.flatMap(([kind, v]) => movedWeights(v).map(([k, w]) => ({ kind, k, w }))).sort((a, b) => Math.abs(b.w - 1) - Math.abs(a.w - 1)).slice(0, 6);
  const wait = kinds.map(([, v]) => waitAr(v)).find(Boolean) || '';
  return keep([
    '🧠 شو علّمتنا النتائج',
    `النجاح = طلعت ${o.rule.upPct}% قبل ما تنزل ${o.rule.downPct}% خلال ${o.rule.hours} ساعة، لكل عملة انحكم عليها، اشتريناها أو لأ.`,
    '',
    ...outcomeLines('الميمز', o.kinds.meme),
    ...outcomeLines('الإطلاقات', o.kinds.launch),
    '',
    moved.length ? `أوزان تغيّرت من النتائج: ${moved.map((x) => `${factorAr(x.kind, x.k)} ×${x.w.toFixed(2)}`).join('، ')}` : 'الأوزان لسا الأصلية: ما بتتغيّر إلا بدليل واضح من النتائج.',
    moved.length ? '' : wait,
    s.trends?.early?.record?.n ? `توقعات الترندات: ${s.trends.early.record.hit} من ${s.trends.early.record.n} صارت عملة خلال يوم.` : '',
    DISCLAIMER,
  ].map((x) => (x === '' ? '\n' : x))).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// --- the server ------------------------------------------------------------------------------

export function statusText(s, { feedsOk = 0, feeds = 0, upMin = 0 } = {}) {
  const q = s.quality || [];
  const bad = (st) => q.filter((x) => x.state === st).map((x) => x.ar);
  const L = s.learn;
  return keep([
    '🖥 حالة السيرفر',
    `شغّال من ${f.duration(upMin * 60_000)}${s.server.version ? ` (نسخة ${s.server.version.slice(0, 7)})` : ''}`,
    s.radar ? `الرادار: ${s.radar.state === 'open' ? 'عم يسمع' : s.radar.state}، ${f.count(s.radar.hour, LAUNCHES)} بآخر ساعة` : 'الرادار: مطفي',
    `آخر مسح: ${s.scans ? f.ago(s.scans.at, s.at) : 'لسا'}`,
    `مصادر الأخبار الشغّالة: ${feedsOk} من ${feeds}`,
    q.length ? `مصادر الأسعار والفحص: ${q.filter((x) => x.state === 'ok').length} شغّالة${bad('shaky').length ? ` · متقطّعة: ${bad('shaky').join('، ')}` : ''}${bad('down').length ? ` · واقفة: ${bad('down').join('، ')}` : ''}` : '',
    `التعلّم من الإطلاقات: ${L.labelled} مصنّف (${L.graduated} تخرّجت)، ${L.ready ? 'شغّال' : `بيشتغل بعد ${L.needN}`}`,
    s.server.persistent ? 'الذاكرة محفوظة على قرص ثابت ✓' : '⚠️ ما في قرص ثابت: التعلّم بيضيع مع كل نشر جديد',
  ]).join('\n');
}

// The lines the daily summary adds from the server's own record.
export function digestLines(s) {
  const sp = s.paper.spot.stats;
  const best = s.picks.list[0];
  const early = (s.trends?.early?.list || []).filter((x) => x.level === 'strong').slice(0, 2);
  const o = s.outcomes?.kinds?.meme?.all;
  return keep([
    best ? `أعلى تقييم هلق: ${defang(best.title)} ${best.score}/100 (${best.verdict?.ar || ''})` : 'ما في صفقة بتستاهل هلق.',
    s.market ? `السوق العام: ${s.market.ar}` : '',
    sp.n ? `الميمز والإطلاقات الوهمية: ${f.count(sp.n, f.TRADES)} مسكّرة، ربح ${pc(sp.winRate)}` : '',
    o?.n >= 20 ? `من كل ${o.n} ميم انحكم عليها نجح ${pc(o.upPct)}` : '',
    early.length ? `مواضيع بلا عملة: ${early.map((x) => `«${defang(x.name)}» ${x.p?.h24 ?? '—'}%`).join('، ')}` : '',
  ]);
}
