"use strict";
// Every string from an outside source goes through esc() before it touches innerHTML.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? esc(u) : "#");
const VERDICT_AR = { PASSED: "اجتازت الفحص", CAUTION: "حذر", INCOMPLETE: "بيانات ناقصة", AVOID: "مرفوضة" };
const STAGE_AR = { starting: "بدء", universe: "جمع الكون", enrich: "إثراء البيانات", filter: "الفلترة", deep: "الفحص العميق", done: "اكتمل", error: "خطأ", idle: "خامل" };
const PART_AR = { safety: "الأمان", liquidity: "السيولة والبنية", momentum: "الزخم", whales: "الحيتان والأموال الذكية", social: "الأخبار والتواصل", dev: "سمعة المطوّر" };

const fmtUsd = (v) => {
  if (v === null || v === undefined || isNaN(v)) return "—";
  const a = Math.abs(v);
  if (a >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
  return "$" + Number(v).toFixed(v < 1 ? 6 : 0);
};
const fmtPct = (v) => (v === null || v === undefined ? "—" : `<span class="${v >= 0 ? "pos" : "neg"}">${v > 0 ? "+" : ""}${Number(v).toFixed(1)}%</span>`);
const fmtAge = (h) => (h === null || h === undefined ? "—" : h < 1 ? Math.round(h * 60) + "د" : h < 48 ? h.toFixed(1) + "س" : Math.round(h / 24) + "ي");
const ago = (ts) => { if (!ts) return "—"; const s = Date.now() / 1000 - ts; return s < 60 ? "الآن" : s < 3600 ? Math.round(s / 60) + " د" : s < 86400 ? Math.round(s / 3600) + " س" : Math.round(s / 86400) + " ي"; };
const short = (a) => (a ? esc(a.slice(0, 4) + "…" + a.slice(-4)) : "—");
const avatar = (r) => {
  const letter = esc((r.symbol || "?").slice(0, 2).toUpperCase());
  return r.icon ? `<img src="${safeUrl(r.icon)}" loading="lazy" alt="" data-fallback="${letter}">` : `<span class="avatar">${letter}</span>`;
};
function bindAvatars(root) {
  $$("img[data-fallback]", root).forEach((img) => img.addEventListener("error", () => {
    const s = document.createElement("span"); s.className = "avatar"; s.textContent = img.dataset.fallback; img.replaceWith(s);
  }, { once: true }));
}
const yn = (v) => (v === true ? "✅ نعم" : v === false ? "⛔ لا" : "❔ غير معروف");

function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast"; t.textContent = msg; document.body.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

async function api(path, opts = {}) {
  const key = localStorage.getItem("accessKey") || "";
  const res = await fetch(path, { ...opts, headers: { "Content-Type": "application/json", ...(key ? { "X-Access-Key": key } : {}), ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
  return data;
}

// ---------------- tabs
$$("#tabs button").forEach((b) => b.addEventListener("click", () => {
  $$("#tabs button").forEach((x) => x.classList.toggle("active", x === b));
  $$(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
  ({ whales: loadWhales, devs: loadDevs, news: loadNews, system: loadSystem })[b.dataset.tab]?.();
}));
$("#access-key").value = localStorage.getItem("accessKey") || "";
$("#access-key").addEventListener("change", (e) => localStorage.setItem("accessKey", e.target.value.trim()));

// ---------------- hunt
let RESULTS = [], VERDICT = "", SORT = "score", polling = null;
const FILTER_KEYS = ["min_liq_usd", "min_vol24_usd", "min_mcap_usd", "max_mcap_usd", "max_age_hours", "min_txns_h1", "deep_limit", "universe_cap"];

async function loadStatus() {
  try {
    const s = await api("/api/status");
    const d = s.config.defaults;
    FILTER_KEYS.forEach((k) => { const el = $("#f-" + k); if (el && el.value === "") el.value = d[k]; });
    const pill = $("#pill-auto");
    pill.textContent = s.config.auto_hunt ? `صيد تلقائي كل ${s.config.hunt_interval_min} د` : "الصيد التلقائي متوقف";
    pill.classList.toggle("on", s.config.auto_hunt);
    if (s.hunt && !s.hunt.done) startPolling();
    return s;
  } catch (e) { console.warn(e); }
}

$("#hunt-btn").addEventListener("click", async () => {
  const params = {};
  FILTER_KEYS.forEach((k) => { const v = $("#f-" + k).value; if (v !== "") params[k] = Number(v); });
  params.exclude_avoid = $("#f-exclude_avoid").checked;
  try { await api("/api/hunt", { method: "POST", body: JSON.stringify(params) }); startPolling(); }
  catch (e) { toast("تعذّر بدء الصيد: " + e.message); }
});

function startPolling() {
  if (polling) return;
  $("#hunt-btn").classList.add("busy"); $("#hunt-btn .lbl").textContent = "جارٍ الصيد…";
  $("#progress-card").classList.remove("hidden");
  polling = setInterval(async () => {
    try {
      const st = await api("/api/hunt/current");
      renderProgress(st);
      if (st.done) {
        clearInterval(polling); polling = null;
        $("#hunt-btn").classList.remove("busy"); $("#hunt-btn .lbl").textContent = "🎯 ابدأ الصيد";
        if (st.error) toast("فشل الصيد: " + st.error); else loadLatest();
      }
    } catch (e) { console.warn(e); }
  }, 1500);
}

function renderProgress(st) {
  $("#prog-stage").textContent = STAGE_AR[st.stage] || st.stage;
  $("#prog-msg").textContent = st.message || "";
  $("#prog-bar").style.width = Math.round((st.progress || 0) * 100) + "%";
  const c = st.counts || {};
  const f = [["universe", "عملة مُجمَّعة"], ["with_pool", "لها مجمع سيولة"], ["passed_filters", "اجتازت الفلاتر"], ["deep_checked", "فحص عميق"], ["passed_safety", "اجتازت الأمان"]];
  $("#funnel").innerHTML = f.map(([k, l]) => `<div class="f"><b>${esc(c[k] ?? "—")}</b><span>${l}</span></div>`).join("");
}

async function loadLatest() {
  try {
    const d = await api("/api/hunt/latest");
    RESULTS = d.results || [];
    if (d.hunt) {
      const c = (d.hunt.stats || {}).counts || {};
      $("#results-meta").textContent = `· ${ago(d.hunt.finished)} · مسح ${c.universe ?? "?"} عملة · ${d.hunt.trigger}`;
      renderProgress({ stage: "done", progress: 1, counts: c, message: "" });
      $("#progress-card").classList.remove("hidden");
    }
    renderResults();
  } catch (e) { console.warn(e); }
}

const sortVal = (r) => {
  const p = r.pair || {};
  return { score: r.score, mcap: p.mcap_usd ?? p.fdv_usd ?? 0, liq: p.liquidity_usd ?? 0, vol: (p.volume || {}).h24 ?? 0,
    ch1: (p.price_change || {}).h1 ?? -1e9, whale: (r.whales || {}).buy_usd ?? 0, age: -(r.age_hours ?? 1e9) }[SORT];
};

function renderResults() {
  const q = $("#r-search").value.trim().toLowerCase();
  const rows = RESULTS.filter((r) => (!VERDICT || r.verdict === VERDICT) &&
    (!q || (r.symbol || "").toLowerCase().includes(q) || (r.name || "").toLowerCase().includes(q) || r.mint.toLowerCase().includes(q)))
    .sort((a, b) => sortVal(b) - sortVal(a));
  $("#results-empty").classList.toggle("hidden", rows.length > 0);
  $("#results tbody").innerHTML = rows.map((r, i) => {
    const p = r.pair || {}; const w = r.whales || {};
    const col = r.score >= 70 ? "var(--ok)" : r.score >= 45 ? "var(--warn)" : "var(--bad)";
    return `<tr data-mint="${esc(r.mint)}">
      <td class="num">${i + 1}</td>
      <td><div class="tok">${avatar(r)}
        <div><div class="sym">${esc(r.symbol || "?")}</div><div class="nm">${esc(r.name || "")}</div></div></div></td>
      <td><div class="score" style="--p:${r.score};--c:${col}"><span>${Math.round(r.score)}</span></div></td>
      <td><span class="badge ${esc(r.verdict)}">${VERDICT_AR[r.verdict] || esc(r.verdict)}</span></td>
      <td class="num">${fmtUsd(p.mcap_usd ?? p.fdv_usd)}</td>
      <td class="num">${fmtUsd(p.liquidity_usd)}</td>
      <td class="num">${fmtUsd((p.volume || {}).h24)}</td>
      <td class="num">${fmtPct((p.price_change || {}).h1)}</td>
      <td class="num">${esc((p.buys || {}).h1 ?? "—")}/${esc((p.sells || {}).h1 ?? "—")}</td>
      <td class="num">${w.buys ?? 0}🟢 ${w.sells ?? 0}🔴</td>
      <td>${(r.flags || []).map((f) => `<span class="flag ${esc(f)}">${esc(f)}</span>`).join("")}</td>
      <td class="num">${fmtAge(r.age_hours)}</td></tr>`;
  }).join("");
  bindAvatars($("#results tbody"));
  $$("#results tbody tr").forEach((tr) => tr.addEventListener("click", () => openDetail(RESULTS.find((r) => r.mint === tr.dataset.mint))));
}
$("#r-search").addEventListener("input", renderResults);
$$("#verdict-chips button").forEach((b) => b.addEventListener("click", () => {
  VERDICT = b.dataset.v; $$("#verdict-chips button").forEach((x) => x.classList.toggle("on", x === b)); renderResults();
}));
$$("#results th[data-sort]").forEach((th) => th.addEventListener("click", () => { SORT = th.dataset.sort; renderResults(); }));

// ---------------- detail
function detailHtml(r) {
  const p = r.pair || {}; const f = r.facts || {}; const prov = r.provenance || {}; const dev = r.dev || {}; const w = r.whales || {};
  const fact = (label, val, key) => `<div><span>${label}</span><b>${val}</b>${prov[key] ? `<small>المصدر: ${esc(prov[key])}</small>` : ""}</div>`;
  const pct = (v) => (v === null || v === undefined ? "❔" : Number(v).toFixed(2) + "%");
  const parts = Object.entries(r.parts || {}).map(([k, v]) => `<div class="part">
      <div class="lbl"><span>${PART_AR[k] || esc(k)}</span><span class="num">${v.points.toFixed(1)} / ${Number(v.max).toFixed(1)}${v.bonus ? ` (+${v.bonus} مكافأة)` : ""}</span></div>
      <div class="bar"><div style="width:${(v.points / v.max) * 100}%"></div></div>
      <ul>${(v.reasons || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`).join("");
  const list = (arr, cls) => (arr && arr.length ? `<ul class="${cls}">${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
  const ex = r.explore || {};
  const links = { ...ex, ...(r.links || {}) };
  return `<div class="detail-head">${avatar(r)}
      <div><h2>${esc(r.symbol || "?")} <small class="muted">${esc(r.name || "")}</small></h2>
      <div><span class="badge ${esc(r.verdict)}">${VERDICT_AR[r.verdict] || esc(r.verdict)}</span>
      <b class="num"> ${r.score}/100</b> <span class="muted">· الثقة ${Math.round((r.confidence || 0) * 100)}% · فُحصت ${ago(r.checked_at)}</span></div>
      <code dir="ltr">${esc(r.mint)}</code> <button class="btn ghost sm" data-copy="${esc(r.mint)}">نسخ</button></div></div>
    <div class="links">${Object.entries(links).map(([k, u]) => `<a href="${safeUrl(u)}" target="_blank" rel="noopener noreferrer">${esc(k)}</a>`).join("")}</div>
    ${r.fails?.length ? `<h3>⛔ أسباب الرفض</h3>${list(r.fails_ar || r.fails, "list-bad")}` : ""}
    ${r.warnings?.length ? `<h3>⚠️ تحذيرات</h3>${list(r.warnings_ar || r.warnings, "list-warn")}` : ""}
    ${r.unknown?.length ? `<h3>❔ حقول أساسية غير متوفرة</h3>${list(r.unknown, "list-info")}` : ""}
    ${r.notes?.length ? list(r.notes_ar || r.notes, "list-info") : ""}
    <h3>السوق</h3><div class="kv">
      ${fact("السعر", fmtUsd(p.price_usd))}${fact("القيمة السوقية", fmtUsd(p.mcap_usd ?? p.fdv_usd))}
      ${fact("السيولة", fmtUsd(p.liquidity_usd))}${fact("حجم 24س", fmtUsd((p.volume || {}).h24))}
      ${fact("حجم 1س", fmtUsd((p.volume || {}).h1))}${fact("تغير 5د", fmtPct((p.price_change || {}).m5))}${fact("تغير 1س", fmtPct((p.price_change || {}).h1))}${fact("تغير 24س", fmtPct((p.price_change || {}).h24))}
      ${fact("المنصة", esc(p.dex || "—"))}${fact("العمر", fmtAge(r.age_hours))}${fact("مصدر بيانات السوق", esc(p.source || "—"))}
    </div>
    <h3>الأمان</h3><div class="kv">
      ${fact("صلاحية السك ملغاة", yn(f.mint_revoked), "mint_revoked")}${fact("صلاحية التجميد ملغاة", yn(f.freeze_revoked), "freeze_revoked")}
      ${fact("السيولة مقفلة/محروقة", yn(f.lp_burned_or_locked), "lp_burned_or_locked")}${fact("نسبة قفل LP", pct(f.lp_locked_pct))}
      ${fact("أعلى 10 حاملين", pct(f.top10_pct), "top10_pct")}${fact("أكبر محفظة", pct(f.max_single_holder_pct), "max_single_holder_pct")}
      ${fact("حصة المطوّر", pct(f.dev_pct), "dev_pct")}${fact("المطّلعون", pct(f.insiders_pct))}
      ${fact("ضريبة التحويل", pct(f.sell_tax), "sell_tax")}${fact("عدد الحاملين", esc(f.holders ?? "❔"), "holders")}
      ${fact("مخاطر خطيرة (RugCheck)", esc(f.rugcheck_danger ?? "❔"))}${fact("مصنّفة مسحوبة (Rugged)", f.rugged === true ? "⛔ نعم" : f.rugged === false ? "✅ لا" : "❔ غير معروف")}
    </div>
    <h3>تفصيل النقاط</h3>${parts}
    <h3>المطوّر</h3><div class="kv">
      ${fact("العنوان", dev.address ? `<a href="https://solscan.io/account/${esc(dev.address)}" target="_blank" rel="noopener">${short(dev.address)}</a>` : "❔")}
      ${fact("الإطلاقات", esc(dev.launches ?? "❔"))}${fact("نجاحات", esc(dev.successes ?? "❔"))}
      ${fact("إطلاقات ميتة", esc(dev.dead_launches ?? "❔"))}${fact("تخرّجت (Jupiter)", esc(dev.migrations ?? "❔"))}
      ${fact("أفضل عملة", dev.best_mint ? `${esc(dev.best_symbol || short(dev.best_mint))} ${fmtUsd(dev.best_mcap)}` : "—")}
    </div>
    <h3>صفقات الحيتان (≥ ${fmtUsd(w.threshold_usd)})</h3>
    <div class="feed">${(w.recent || []).map((t) => `<div class="item"><div class="dot ${t.kind === "buy" ? "pos" : "neg"}"></div><div>
      <b>${t.kind === "buy" ? "شراء" : "بيع"}</b> ${fmtUsd(t.usd)} · <a href="https://solscan.io/account/${esc(t.wallet)}" target="_blank" rel="noopener">${short(t.wallet)}</a>
      <div class="meta">${esc(t.time || "")} · <a href="https://solscan.io/tx/${esc(t.tx)}" target="_blank" rel="noopener">tx</a></div></div></div>`).join("") || `<p class="muted">لا صفقات كبيرة حديثة أو البيانات غير متوفرة.</p>`}</div>
    <h3>أكبر الحاملين (بدون مجمع السيولة)</h3>
    <div class="feed">${(r.holders || []).map((h) => `<div class="item"><div class="dot"></div><div><a href="https://solscan.io/account/${esc(h.owner)}" target="_blank" rel="noopener">${short(h.owner)}</a> · <b class="num">${Number(h.pct).toFixed(2)}%</b></div></div>`).join("") || `<p class="muted">غير متوفر</p>`}</div>
    <h3>ذكر في الأخبار/التواصل (24س): ${esc((r.mentions || {}).count ?? 0)}</h3>
    <div class="feed">${((r.mentions || {}).items || []).map((m) => `<div class="item"><div class="dot"></div><div><a href="${safeUrl(m.url)}" target="_blank" rel="noopener noreferrer">${esc(m.title)}</a><div class="meta">${esc(m.source)}</div></div></div>`).join("")}</div>
    ${(r.rugcheck_risks || []).length ? `<h3>مخاطر RugCheck</h3>${list(r.rugcheck_risks.map((x) => `[${x.level}] ${x.name}: ${x.description || ""}`), "list-warn")}` : ""}
    <h3>حالة الفحوصات</h3><div>${Object.entries(r.checks || {}).map(([k, v]) => `<div class="src"><span>${esc(k)}</span><span class="${v === "ok" ? "ok" : "err"}">${esc(v)}</span></div>`).join("")}</div>
    <p class="disclaimer">اكتشفها: ${esc((r.discovered_by || []).join(", "))} · فحص آلي، ليس نصيحة مالية.</p>`;
}

function bindCopy(root) {
  $$("[data-copy]", root).forEach((b) => b.addEventListener("click", () => { navigator.clipboard.writeText(b.dataset.copy); toast("تم النسخ"); }));
}
function openDetail(r) {
  if (!r) return;
  $("#drawer-body").innerHTML = detailHtml(r); bindCopy($("#drawer-body")); bindAvatars($("#drawer-body"));
  $("#drawer").classList.remove("hidden");
}
$("#drawer-close").addEventListener("click", () => $("#drawer").classList.add("hidden"));
$("#drawer").addEventListener("click", (e) => { if (e.target.id === "drawer") $("#drawer").classList.add("hidden"); });

// ---------------- token lookup
$("#token-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const mint = $("#token-input").value.trim();
  if (!mint) return;
  $("#token-result").innerHTML = `<p class="muted">جارٍ الفحص العميق… (RugCheck، السلسلة، الحيتان، المطوّر، الأخبار)</p>`;
  try { const r = await api("/api/token/" + encodeURIComponent(mint) + "?fresh=true"); $("#token-result").innerHTML = detailHtml(r); bindCopy($("#token-result")); bindAvatars($("#token-result")); }
  catch (err) { $("#token-result").innerHTML = `<p class="neg">${esc(err.message)}</p>`; }
});

// ---------------- whales
async function loadWhales() {
  try {
    const d = await api("/api/whales");
    $("#whale-tracked").innerHTML = d.tracked.map((w) => `<div class="src"><span><b>${esc(w.label || "—")}</b> <code dir="ltr">${short(w.address)}</code></span>
      <span>${w.last_checked ? "آخر فحص " + ago(w.last_checked) : "بانتظار الفحص"} <button class="btn ghost sm" data-rm="${esc(w.address)}">إزالة</button></span></div>`).join("")
      || `<p class="muted">لا محافظ بعد. أضف محفظة حوت لتتبع صفقاتها على السلسلة.</p>`;
    $("#whale-discovered").innerHTML = d.discovered.slice(0, 40).map((w) => `<div class="src"><span><a href="https://solscan.io/account/${esc(w.address)}" target="_blank" rel="noopener">${short(w.address)}</a>
      <span class="muted">${esc(((w.stats || {}).tokens || []).slice(0, 5).join(", "))}</span></span>
      <span class="num">${fmtUsd((w.stats || {}).bought_usd)} <button class="btn ghost sm" data-track="${esc(w.address)}">تتبّع</button></span></div>`).join("")
      || `<p class="muted">تظهر بعد أول عملية صيد.</p>`;
    $("#whale-events").innerHTML = d.events.map((e) => `<div class="item"><div class="dot ${e.action === "buy" ? "pos" : "neg"}"></div><div>
      <b>${e.action === "buy" ? "شراء" : "بيع"}</b> <a href="https://dexscreener.com/solana/${esc(e.mint)}" target="_blank" rel="noopener">${short(e.mint)}</a>
      · كمية ${esc(e.token_amount !== null && e.token_amount !== undefined ? Number(e.token_amount).toLocaleString() : "—")} · SOL ${esc(e.sol_change ?? "—")}
      <div class="meta">${short(e.wallet)} · ${ago(e.time)} · <a href="https://solscan.io/tx/${esc(e.signature)}" target="_blank" rel="noopener">tx</a></div></div></div>`).join("")
      || `<p class="muted">لا حركات مسجلة بعد.</p>`;
    $$("[data-rm]").forEach((b) => b.addEventListener("click", async () => { try { await api("/api/whales/" + b.dataset.rm, { method: "DELETE" }); loadWhales(); } catch (e) { toast(e.message); } }));
    $$("[data-track]").forEach((b) => b.addEventListener("click", async () => { try { await api("/api/whales", { method: "POST", body: JSON.stringify({ address: b.dataset.track, label: "auto" }) }); loadWhales(); } catch (e) { toast(e.message); } }));
  } catch (e) { toast(e.message); }
}
$("#whale-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try { await api("/api/whales", { method: "POST", body: JSON.stringify({ address: $("#whale-addr").value.trim(), label: $("#whale-label").value.trim() }) });
    $("#whale-addr").value = ""; $("#whale-label").value = ""; loadWhales(); toast("تمت الإضافة"); }
  catch (err) { toast(err.message); }
});
$("#whale-poll").addEventListener("click", async () => { try { const r = await api("/api/whales/poll", { method: "POST" }); toast(`حركات جديدة: ${r.new_events}`); loadWhales(); } catch (e) { toast(e.message); } });

// ---------------- devs
async function loadDevs() {
  try {
    const d = await api("/api/devs");
    $("#devs-table tbody").innerHTML = d.map((x) => `<tr><td><a href="https://solscan.io/account/${esc(x.address)}" target="_blank" rel="noopener">${short(x.address)}</a></td>
      <td>${x.best_mint ? `<a href="https://dexscreener.com/solana/${esc(x.best_mint)}" target="_blank" rel="noopener">${esc(x.best_symbol || short(x.best_mint))}</a>` : "—"}</td>
      <td class="num">${fmtUsd(x.best_mcap)}</td><td class="num">${esc(x.successes)}</td><td class="num">${esc(x.launches)}</td>
      <td class="num">${esc(x.rugs)}</td><td>${ago(x.updated)}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">يتعلّم النظام المطورين الناجحين أثناء عمليات الصيد.</td></tr>`;
  } catch (e) { toast(e.message); }
}

// ---------------- news
let NEWS = [];
async function loadNews() {
  try {
    const d = await api("/api/news?hours=72&limit=600");
    NEWS = d.items;
    const ok = Object.values(d.sources || {}).filter((s) => s.startsWith("ok")).length;
    $("#news-meta").textContent = `· ${NEWS.length} عنصر · ${ok}/${Object.keys(d.sources || {}).length} مصدر يعمل`;
    renderNews();
  } catch (e) { toast(e.message); }
}
function renderNews() {
  const q = $("#news-search").value.trim().toLowerCase(); const k = $("#news-kind").value;
  $("#news-feed").innerHTML = NEWS.filter((n) => (!k || n.kind === k) && (!q || (n.title + " " + n.summary).toLowerCase().includes(q))).slice(0, 300)
    .map((n) => `<div class="item"><div class="dot ${n.sentiment > 0.2 ? "pos" : n.sentiment < -0.2 ? "neg" : ""}"></div><div>
      <a href="${safeUrl(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a>
      <div class="meta">${esc(n.source)} · ${ago(n.published)}${(n.tickers || []).length ? " · " + esc(n.tickers.slice(0, 6).map((t) => "$" + t).join(" ")) : ""}</div></div></div>`).join("")
    || `<p class="muted">لا توجد عناصر.</p>`;
}
$("#news-search").addEventListener("input", renderNews);
$("#news-kind").addEventListener("change", renderNews);
$("#news-refresh").addEventListener("click", async () => { try { await api("/api/news/refresh", { method: "POST" }); loadNews(); } catch (e) { toast(e.message); } });

// ---------------- system
async function loadSystem() {
  const s = await loadStatus(); if (!s) return;
  const src = { ...((s.hunt || {}).sources || {}), ...(s.news_sources || {}) };
  $("#sys-sources").innerHTML = Object.entries(src).map(([k, v]) => `<div class="src"><span>${esc(k)}</span><span class="${String(v).startsWith("ok") ? "ok" : "err"}">${esc(v)}</span></div>`).join("")
    + Object.entries(s.http || {}).map(([h, c]) => `<div class="src"><span class="mono">${esc(h)}</span><span>${c.ok} ✓ · ${c.error} ✗</span></div>`).join("")
    || `<p class="muted">لا بيانات بعد.</p>`;
  const r = await api("/api/rules");
  $("#sys-rules").innerHTML = r.rules.map((x) => `<div class="src"><span>${esc(x.reason)}</span><span class="badge ${x.level === "FAIL" ? "AVOID" : "CAUTION"}">${esc(x.level)}</span></div>`).join("");
  $("#sys-hunts").innerHTML = (s.last_hunts || []).map((h) => `<div class="src"><span class="mono">${esc(h.id)} · ${esc(h.trigger)}</span>
    <span>${esc(h.status)} · ${ago(h.started)} · ${esc(JSON.stringify((h.stats || {}).counts || {}))}</span></div>`).join("");
}

loadStatus().then(loadLatest);
