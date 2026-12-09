"use strict";
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (v, d = 1) => (v === null || v === undefined ? "—" : (v * 100).toFixed(d) + "%");
const CAT = { forex: "عملات", crypto: "كريبتو", commodity: "سلع", index: "مؤشرات", stock: "أسهم" };
const ST = { ok: "متاح", closed: "مغلق", error: "خطأ مصدر", news: "خبر قوي", volatility: "تذبذب", insufficient: "بيانات قليلة" };

const state = {
  key: localStorage.getItem("trader_key") || "",
  payout: Number(localStorage.getItem("trader_payout") || 80),
  category: localStorage.getItem("trader_cat") || "watchlist",
  auto: localStorage.getItem("trader_auto") === "1",
  sound: localStorage.getItem("trader_sound") !== "0",
  validUntil: null,
  lastStrong: null,
  busy: false,
  lastMinute: null,
};

async function api(path) {
  const res = await fetch(path, { headers: state.key ? { "X-Access-Key": state.key } : {} });
  if (res.status === 401) { $("#keybox").classList.remove("hidden"); throw new Error("مفتاح الدخول مطلوب"); }
  if (!res.ok) { let m = res.statusText; try { m = (await res.json()).detail || m; } catch (_) {} throw new Error(m); }
  return res.json();
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.18].forEach((t) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.15, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.15);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.16);
    });
  } catch (_) {}
}

function fmtTime(ts) { return new Date(ts * 1000).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" }); }
function fmtPrice(p) { if (p === null || p === undefined) return "—"; return p >= 100 ? p.toFixed(2) : p >= 1 ? p.toFixed(4) : p.toFixed(6); }

// ---------- signals ----------
async function refresh(force = true) {
  if (state.busy) return;
  state.busy = true;
  const btn = $("#refresh"); btn.disabled = true; btn.textContent = "⏳ جارٍ التحليل…";
  $("#status").textContent = "";
  try {
    const d = await api(`/api/scan?category=${encodeURIComponent(state.category)}&payout=${state.payout}&force=${force ? 1 : 0}`);
    $("#breakeven").textContent = `التعادل: ${pct(d.breakeven)}`;
    renderSessions(d.sessions);
    renderHero(d);
    renderTable(d);
    $("#status").textContent = `آخر تحديث ${fmtTime(d.generated_at)} · ${(d.took_ms / 1000).toFixed(1)} ث`;
    const b = d.best && d.best.decision;
    if (b && b.tier === "strong") {
      const id = `${d.best.asset.id}:${b.expiry_min}:${b.entry_time}`;
      if (state.sound && state.lastStrong !== id) beep();
      state.lastStrong = id;
    }
  } catch (e) {
    $("#status").textContent = "⚠ " + e.message;
  } finally {
    state.busy = false; btn.disabled = false; btn.textContent = "🔄 تحديث الإشارة";
  }
}

function renderSessions(s) {
  if (!s) return;
  const parts = s.sessions.map((x) => `<span class="sess ${x.open ? "on" : ""}">${x.open ? "●" : "○"} ${esc(x.name_ar)} ${esc(x.local_time)}</span>`);
  if (s.overlap) parts.push(`<span class="sess on">⚡ ${esc(s.overlap)}</span>`);
  if (s.weekend_note) parts.push(`<span class="sess note">${esc(s.weekend_note)}</span>`);
  $("#sessbar").innerHTML = parts.join("");
}

function reasonsHtml(a) {
  const d = a.decision, out = [];
  const t = d.test;
  out.push(`في الاختبار على بيانات لم يرها النموذج: فاز في <b>${t.wins}</b> من <b>${t.trades}</b> صفقة (${pct(t.win_rate)})، والحد الأدنى بثقة 95%: ${pct(t.ci_low)}.`);
  if (d.baseline && d.baseline.momentum !== undefined) out.push(`للمقارنة: تكرار اتجاه الشمعة الأخيرة يحقق ${pct(d.baseline.momentum)} في نفس الفترة.`);
  (d.drivers || []).slice(0, 4).forEach((x) => out.push(`${esc(x.label)} ${x.push > 0 ? "يدعم الصعود" : "يدعم الهبوط"}`));
  if (a.technical) out.push(`ملخص المؤشرات الكلاسيكية: <b>${esc(a.technical.label)}</b>`);
  (a.warnings || []).forEach((w) => out.push(`<span class="warn">⚠ ${esc(w)}</span>`));
  return out.map((x) => `<li>${x}</li>`).join("");
}

function renderHero(d) {
  const a = d.best;
  if (!a) {
    state.validUntil = null;
    $("#hero").innerHTML = `<div class="nosignal"><div class="big">⏸ لا توجد صفقة بميزة مثبتة الآن</div>
      <p class="muted">لم تتجاوز أي مدة على أي أصل نقطة التعادل (${pct(d.breakeven)}) في الاختبار. الانتظار هنا قرار رابح: التداول بدون ميزة يخسر العائد للوسيط مع الوقت.</p>
      <p class="muted">${d.counts.blocked} أصل محجوب (مغلق/أخبار/تذبذب) من ${d.counts.total}. جرّب سوقًا آخر أو حدّث بعد الشمعة القادمة.</p></div>`;
    return;
  }
  const dec = a.decision, up = dec.direction === "up";
  state.validUntil = a.valid_until;
  const p = Math.round((dec.probability || 0) * 1000) / 10;
  $("#hero").innerHTML = `
    <div>
      <div class="asset">${esc(a.asset.name)} <small>${esc(a.asset.name_ar)} · ${esc(CAT[a.asset.category] || "")}</small></div>
      <div class="dir ${up ? "up" : "down"}">${up ? "⬆ صعود (CALL)" : "⬇ هبوط (PUT)"}</div>
      <div class="badges">
        <span class="badge ${esc(dec.tier)}">إشارة ${esc(dec.tier_ar)}</span>
        <span class="badge">⏱ مدة الصفقة: ${dec.expiry_min} دقيقة</span>
        <span class="badge">السعر: ${fmtPrice(a.last_price)}</span>
        <span class="badge">العائد المتوقع لكل 10$: ${dec.ev >= 0 ? "+" : ""}${(dec.ev * 10).toFixed(2)}$</span>
      </div>
      <div class="countdown">ادخل قبل إغلاق الشمعة الحالية: <b id="cd">--</b></div>
      <ul class="reasons">${reasonsHtml(a)}</ul>
      <p class="muted">المصدر: ${esc(a.source)} · أسعار Pocket Option قد تختلف قليلًا؛ استخدم الأصل الحقيقي وليس OTC.</p>
    </div>
    <div>
      <div class="ring" style="--p:${p};--ringc:${up ? "var(--up)" : "var(--down)"}"><div><b>${p.toFixed(1)}%</b><small>احتمال الفوز المختبر</small></div></div>
      <p class="muted" style="text-align:center">نقطة التعادل لعائد ${state.payout}%: ${pct(d.breakeven)}</p>
      <p style="text-align:center"><button class="refresh" data-detail="${esc(a.asset.id)}">🔍 التحليل الكامل</button></p>
    </div>`;
  const b = $("#hero [data-detail]"); if (b) b.onclick = () => showDetail(b.dataset.detail);
}

function renderTable(d) {
  $("#counts").textContent = `(${d.counts.strong} قوية · ${d.counts.moderate} متوسطة · ${d.counts.total} أصل)`;
  $("#table tbody").innerHTML = d.assets.map((r) => `
    <tr data-id="${esc(r.asset.id)}">
      <td><b>${esc(r.asset.name)}</b> <small>${esc(r.asset.name_ar)}</small></td>
      <td class="st-${esc(r.status)}" title="${esc(r.status_text)}">${esc(ST[r.status] || r.status)}</td>
      <td class="${r.direction === "up" ? "up" : r.direction === "down" ? "down" : ""}">${r.direction === "up" ? "⬆ صعود" : r.direction === "down" ? "⬇ هبوط" : "—"}</td>
      <td>${r.probability ? pct(r.probability) : "—"} ${r.tier !== "none" ? `<span class="badge ${esc(r.tier)}">${r.tier === "strong" ? "قوية" : "متوسطة"}</span>` : ""}</td>
      <td>${r.expiry_min ? r.expiry_min + " د" : r.best_tested_expiry ? `<small>أفضل تاريخيًا ${r.best_tested_expiry} د</small>` : "—"}</td>
      <td>${r.ev !== null && r.ev !== undefined ? (r.ev >= 0 ? "+" : "") + (r.ev * 100).toFixed(1) + "%" : "—"}</td>
      <td>${esc(r.technical || "—")}</td>
    </tr>`).join("");
  document.querySelectorAll("#table tbody tr").forEach((tr) => (tr.onclick = () => showDetail(tr.dataset.id)));
}

async function showDetail(id) {
  const box = $("#detail");
  box.classList.remove("hidden");
  box.innerHTML = `<p class="muted">⏳ جارٍ تحليل ${esc(id)}…</p>`;
  box.scrollIntoView({ behavior: "smooth" });
  try {
    const a = await api(`/api/analyze/${encodeURIComponent(id)}?payout=${state.payout}`);
    renderDetail(a);
  } catch (e) {
    box.innerHTML = `<p class="warn">⚠ ${esc(e.message)}</p>`;
  }
}

function renderDetail(a) {
  const t = a.technical || {}, r = t.readings || {};
  const rows = (a.expiries || []).map((e) => `
    <tr><td>${e.minutes} د</td>
    <td class="${e.direction === "up" ? "up" : e.direction === "down" ? "down" : ""}">${e.direction === "up" ? "⬆" : e.direction === "down" ? "⬇" : "—"} ${e.model_p !== null ? pct(e.model_p) : ""}</td>
    <td>${e.test.trades ? `${e.test.wins}/${e.test.trades} (${pct(e.test.win_rate)})` : "—"}</td>
    <td>${e.test.trades ? pct(e.test.ci_low) : "—"}</td>
    <td>${e.baseline && e.baseline.momentum !== undefined ? pct(e.baseline.momentum) : "—"}</td>
    <td>${e.probability ? pct(e.probability) : "—"}</td>
    <td><span class="badge ${esc(e.tier)}">${esc(e.tier_ar)}</span></td>
    <td><small>${esc(e.note || e.reason)}</small></td></tr>`).join("");
  const votes = (t.votes || []).map((v) => `<li class="${v.vote > 0 ? "up" : v.vote < 0 ? "down" : ""}">${v.vote > 0 ? "▲" : v.vote < 0 ? "▼" : "•"} <b>${esc(v.name)}</b>: ${esc(v.text)}</li>`).join("");
  const news = (a.upcoming_news || []).map((n) => `<li>${fmtTime(n.time)} · <b>${esc(n.currency)}</b> ${esc(n.title)} <small>(${esc(n.impact_ar)})</small></li>`).join("") || "<li class='muted'>لا أخبار مهمة قريبة لعملات هذا الأصل</li>";
  const hours = a.decision && a.decision.hours ? a.decision.hours : null;
  $("#detail").innerHTML = `
    <h2>${esc(a.asset.name)} <small>${esc(a.asset.name_ar)}</small> — <span class="st-${esc(a.status)}">${esc(a.status_text || "")}</span></h2>
    <div class="grid2">
      <div><canvas id="chart" width="900" height="420"></canvas><small class="muted">آخر 120 شمعة دقيقة · EMA 9 (سماوي) · EMA 21 (بنفسجي) · بولينجر (رمادي)</small></div>
      <div>
        <div class="kv">
          <div><small>السعر</small><b>${fmtPrice(a.last_price)}</b></div>
          <div><small>RSI</small><b>${r.rsi ?? "—"}</b></div>
          <div><small>ADX</small><b>${r.adx ?? "—"}</b></div>
          <div><small>Stoch %K</small><b>${r.stoch_k ?? "—"}</b></div>
          <div><small>Bollinger %B</small><b>${r.bb_pct ?? "—"}</b></div>
          <div><small>CCI</small><b>${r.cci ?? "—"}</b></div>
          <div><small>ملخص المؤشرات</small><b>${esc(t.label || "—")}</b></div>
          <div><small>آخر تدريب</small><b>${a.trained_at ? fmtTime(a.trained_at) : "—"}</b></div>
        </div>
        <h3>تصويت المؤشرات</h3><ul class="reasons">${votes}</ul>
      </div>
    </div>
    <h3>كل المدد (الإطار الزمني للصفقة)</h3>
    <div class="tablewrap"><table><thead><tr><th>المدة</th><th>اتجاه النموذج الآن</th><th>الاختبار (فوز/صفقات)</th><th>الحد الأدنى 95%</th><th>خط الأساس</th><th>الاحتمال المعدّل</th><th>الحكم</th><th>السبب</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${hours ? `<h3>أداء الإشارة حسب ساعة اليوم (UTC)</h3><div class="hours">${hoursStrip(hours)}</div><small class="muted">أخضر = نسبة فوز أعلى. الأرقام من صفقات الاختبار.</small>` : ""}
    <h3>أخبار قادمة</h3><ul class="reasons">${news}</ul>`;
  if (a.chart) drawChart($("#chart"), a.chart);
}

function hoursStrip(h) {
  let out = "";
  for (let i = 0; i < 24; i++) {
    const x = h[String(i)];
    if (!x || !x.trades) { out += `<div style="background:#24304d;color:#8b97b3" title="${i}:00">${i}</div>`; continue; }
    const wr = x.wins / x.trades, g = Math.max(0, Math.min(1, (wr - 0.4) / 0.25));
    out += `<div style="background:hsl(${g * 120},70%,50%)" title="${i}:00 · ${x.wins}/${x.trades}">${i}</div>`;
  }
  return out;
}

function drawChart(cv, d) {
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height, pad = 30;
  ctx.clearRect(0, 0, W, H);
  const vals = [...d.h, ...d.l, ...d.bb_up.filter(Boolean), ...d.bb_low.filter(Boolean)];
  const hi = Math.max(...vals), lo = Math.min(...vals), n = d.c.length, cw = (W - pad * 2) / n;
  const y = (v) => pad + (hi - v) / (hi - lo || 1) * (H - pad * 2);
  const line = (arr, color) => {
    ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.beginPath(); let started = false;
    arr.forEach((v, i) => { if (!v) return; const X = pad + i * cw + cw / 2; started ? ctx.lineTo(X, y(v)) : ctx.moveTo(X, y(v)); started = true; });
    ctx.stroke();
  };
  line(d.bb_up, "#4b5563"); line(d.bb_low, "#4b5563");
  for (let i = 0; i < n; i++) {
    const X = pad + i * cw, up = d.c[i] >= d.o[i];
    ctx.strokeStyle = ctx.fillStyle = up ? "#22c55e" : "#ef4444";
    ctx.beginPath(); ctx.moveTo(X + cw / 2, y(d.h[i])); ctx.lineTo(X + cw / 2, y(d.l[i])); ctx.stroke();
    const top = y(Math.max(d.o[i], d.c[i])), bot = y(Math.min(d.o[i], d.c[i]));
    ctx.fillRect(X + cw * 0.15, top, cw * 0.7, Math.max(1, bot - top));
  }
  line(d.ema9, "#22d3ee"); line(d.ema21, "#a78bfa");
  ctx.fillStyle = "#8b97b3"; ctx.font = "16px Cairo";
  ctx.fillText(fmtPrice(hi), 4, pad - 8); ctx.fillText(fmtPrice(lo), 4, H - 8);
}

// ---------- other tabs ----------
async function loadStats() {
  const [s, sig] = await Promise.all([api("/api/stats?days=30"), api("/api/signals?limit=60")]);
  const o = s.overall;
  const pl = (v) => `<span class="${v > 0 ? "up" : v < 0 ? "down" : ""}">${v > 0 ? "+" : ""}${v}</span>`;
  const grp = (obj, label) => Object.entries(obj).map(([k, v]) => `<tr><td>${esc(label(k))}</td><td>${v.trades}</td><td>${pct(v.win_rate)}</td><td>${pl(v.profit_units)}</td></tr>`).join("") || "<tr><td colspan=4 class='muted'>لا صفقات محسومة بعد</td></tr>";
  const rows = sig.signals.map((x) => `<tr><td>${fmtTime(x.created_at)}</td><td>${esc(x.asset)}</td><td class="${x.direction === "up" ? "up" : "down"}">${x.direction === "up" ? "⬆" : "⬇"}</td><td>${x.expiry_min} د</td><td>${esc(x.tier === "strong" ? "قوية" : "متوسطة")}</td><td>${pct(x.probability)}</td><td>${{ win: "✅ ربح", loss: "❌ خسارة", tie: "↔ تعادل", pending: "⏳ جارية", void: "— ملغاة" }[x.status] || esc(x.status)}</td></tr>`).join("");
  $("#stats").innerHTML = `
    <h2>سجل الأداء الحقيقي (آخر 30 يومًا)</h2>
    <p class="muted">كل إشارة يصدرها البوت تُسجَّل تلقائيًا، ثم تُحسم بسعر الإغلاق الحقيقي عند انتهاء المدة. هذا هو المقياس الصادق للبوت.</p>
    <div class="kv">
      <div><small>صفقات محسومة</small><b>${o.trades}</b></div>
      <div><small>نسبة الفوز</small><b>${pct(o.win_rate)}</b></div>
      <div><small>ربح/خسارة (وحدات رهان)</small><b>${pl(o.profit_units)}</b></div>
      <div><small>جارية</small><b>${s.pending}</b></div>
    </div>
    <div class="grid2">
      <div><h3>حسب قوة الإشارة</h3><table><thead><tr><th>النوع</th><th>صفقات</th><th>فوز</th><th>صافي</th></tr></thead><tbody>${grp(s.by_tier, (k) => (k === "strong" ? "قوية" : "متوسطة"))}</tbody></table></div>
      <div><h3>حسب المدة</h3><table><thead><tr><th>المدة</th><th>صفقات</th><th>فوز</th><th>صافي</th></tr></thead><tbody>${grp(s.by_expiry, (k) => k + " دقيقة")}</tbody></table></div>
    </div>
    <h3>آخر الإشارات</h3><div class="tablewrap"><table><thead><tr><th>الوقت</th><th>الأصل</th><th>الاتجاه</th><th>المدة</th><th>القوة</th><th>الاحتمال</th><th>النتيجة</th></tr></thead><tbody>${rows || "<tr><td colspan=7 class='muted'>لا إشارات بعد</td></tr>"}</tbody></table></div>`;
}

async function loadNews() {
  const d = await api("/api/calendar");
  const rows = d.events.map((e) => `<tr><td>${new Date(e.time * 1000).toLocaleString("ar", { weekday: "short", hour: "2-digit", minute: "2-digit" })}</td><td><b>${esc(e.currency)}</b></td><td class="${e.impact === "High" ? "down" : e.impact === "Medium" ? "warn" : ""}">${esc(e.impact_ar)}</td><td>${esc(e.title)}</td><td>${esc(e.forecast || "—")}</td><td>${esc(e.previous || "—")}</td></tr>`).join("");
  $("#news").innerHTML = `<h2>التقويم الاقتصادي (ForexFactory)</h2>
    <p class="muted">الأخبار القوية تحرك السوق بعشوائية: البوت يوقف إشارات الأصول المتأثرة قبل الخبر وبعده.</p>
    <div class="tablewrap"><table><thead><tr><th>الوقت</th><th>العملة</th><th>التأثير</th><th>الحدث</th><th>المتوقع</th><th>السابق</th></tr></thead><tbody>${rows || "<tr><td colspan=6 class='muted'>لا بيانات (المصدر غير متاح الآن)</td></tr>"}</tbody></table></div>`;
}

async function loadSessions() {
  const s = await api("/api/sessions");
  $("#sessions").innerHTML = `<h2>جلسات التداول</h2>
    <p>${s.forex_open ? "✅ سوق العملات مفتوح" : "⛔ " + esc(s.weekend_note)}</p>
    ${s.overlap ? `<p class="up">⚡ ${esc(s.overlap)}</p>` : ""}
    <table><thead><tr><th>الجلسة</th><th>الحالة</th><th>الوقت المحلي</th><th>ساعات العمل</th><th>العملات الأنشط</th><th>الافتتاح القادم</th></tr></thead><tbody>
    ${s.sessions.map((x) => `<tr><td>${esc(x.name_ar)}</td><td class="${x.open ? "up" : ""}">${x.open ? "مفتوحة" : "مغلقة"}</td><td>${esc(x.local_time)}</td><td>${esc(x.hours)}</td><td>${esc(x.currencies.join("، "))}</td><td>${x.next_open ? new Date(x.next_open * 1000).toLocaleString("ar", { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "—"}</td></tr>`).join("")}
    </tbody></table>
    <p class="muted">أفضل وقت لأزواج العملات غالبًا عند تداخل لندن ونيويورك. لكن البوت لا يعتمد على هذه القاعدة وحدها: جدول «حسب ساعة اليوم» في التحليل الكامل يقيس الأداء الفعلي لكل ساعة.</p>`;
}

async function loadSources() {
  const s = await api("/api/sources");
  const prov = Object.entries(s.providers).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.ok}</td><td>${v.errors}</td><td>${v.last_ok ? fmtTime(v.last_ok) : "—"}</td><td><small>${v.last_error ? esc(v.last_error.detail) : ""}</small></td></tr>`).join("");
  $("#sources").innerHTML = `<h2>مصادر البيانات</h2>
    <table><thead><tr><th>المصدر</th><th>الاستخدام</th><th>يحتاج مفتاح؟</th></tr></thead><tbody>${s.catalog.map((c) => `<tr><td><b>${esc(c.name)}</b></td><td>${esc(c.use)}</td><td>${c.key ? "نعم" : "لا (مجاني)"}</td></tr>`).join("")}</tbody></table>
    <h3>الحالة الحية</h3>
    <table><thead><tr><th>المزوّد</th><th>نجاح</th><th>أخطاء</th><th>آخر نجاح</th><th>آخر خطأ</th></tr></thead><tbody>${prov || "<tr><td colspan=5 class='muted'>لم يُستخدم أي مصدر بعد</td></tr>"}</tbody></table>`;
}

function loadGuide() {
  const be = [60, 65, 70, 75, 80, 85, 90, 92].map((p) => `<tr><td>${p}%</td><td>${(100 / (1 + p / 100)).toFixed(1)}%</td></tr>`).join("");
  $("#guide").innerHTML = `<div class="guide">
    <h2>📚 دليل استخدام البوت مع Pocket Option</h2>
    <h3>كيف تستخدم الإشارة</h3>
    <ol>
      <li>في Pocket Option افتح نفس الأصل <b>الحقيقي</b> (مثل EUR/USD وليس EUR/USD OTC).</li>
      <li>اضبط مدة الصفقة على المدة التي يعرضها البوت (مثلًا 3 دقائق).</li>
      <li>ادخل في الاتجاه المعروض (صعود = CALL / أعلى، هبوط = PUT / أسفل) قبل انتهاء العداد.</li>
      <li>اكتب العائد الذي يعرضه Pocket Option لهذا الأصل في خانة «العائد» حتى يحسب البوت نقطة التعادل الصحيحة.</li>
    </ol>
    <h3>لماذا «احتمال الفوز» وليس وعدًا بالربح</h3>
    <p>البوت يدرّب نموذجًا على بيانات الأيام الماضية، ثم يختبره على فترة لاحقة لم يرها أبدًا، ويحاكي الصفقات واحدة تلو الأخرى كما يفعل المتداول. النسبة المعروضة هي نسبة الفوز في هذا الاختبار، معدّلة نحو 50% عندما تكون العينة صغيرة. الإشارة «قوية» فقط إذا كان الحد الأدنى للنسبة (بثقة 95%) أعلى من نقطة التعادل.</p>
    <h3>نقطة التعادل حسب العائد</h3>
    <table><thead><tr><th>العائد</th><th>نسبة الفوز المطلوبة لعدم الخسارة</th></tr></thead><tbody>${be}</tbody></table>
    <p>مثال: بعائد 80% تحتاج أن تفوز في 55.6% من الصفقات فقط لتبقى على الصفر. لذلك الإشارة بنسبة 58% ليست «ممتازة» كما تبدو.</p>
    <h3>إدارة رأس المال (الأهم من أي إشارة)</h3>
    <ul>
      <li>لا تخاطر بأكثر من 1-2% من رصيدك في الصفقة الواحدة.</li>
      <li><b>لا تستخدم المضاعفة (مارتينجال)</b>: سلسلة خسائر عادية تمسح الحساب.</li>
      <li>حد خسارة يومي (مثلًا 3 صفقات خاسرة متتالية أو 6% من الرصيد) ثم توقف.</li>
      <li>جرّب على الحساب التجريبي (Demo) وراقب تبويب «سجل الأداء الحقيقي» أسبوعين قبل المال الحقيقي.</li>
    </ul>
    <h3>ما يتجنبه البوت عمدًا</h3>
    <ul>
      <li><b>أصول OTC</b>: أسعارها يولّدها الوسيط ولا يراها أي مصدر خارجي، فلا يمكن تحليلها بصدق.</li>
      <li><b>الأخبار القوية</b> (الفائدة، التضخم، الوظائف): يوقف الأصول المتأثرة 30 دقيقة قبل وبعد.</li>
      <li><b>السوق الميت أو المتذبذب بعنف</b>: الحركة فيه عشوائية.</li>
      <li>المدد الأقل من دقيقة: البيانات المجانية بدقة دقيقة واحدة.</li>
    </ul>
    <h3>حقائق عن Pocket Option</h3>
    <ul>
      <li>العائد يتغير حسب الأصل والوقت والحساب (غالبًا 62%-92%؛ متوسط الأزواج الرئيسية حوالي 74% في مراجعات مستقلة).</li>
      <li>التعادل التام في السعر يعيد مبلغ الصفقة.</li>
      <li>أسعار المنصة للأصول الحقيقية قريبة من السوق العالمي لكن قد تختلف بفارق صغير، وهذا يؤثر أكثر على مدة الدقيقة الواحدة.</li>
    </ul></div>`;
}

// ---------- wiring ----------
function tick() {
  const now = new Date();
  $("#clock").textContent = now.toLocaleTimeString("ar", { hour12: false });
  $("#utc").textContent = "UTC " + now.toISOString().slice(11, 16);
  const cd = $("#cd");
  if (cd && state.validUntil) {
    const left = Math.round(state.validUntil - now.getTime() / 1000);
    cd.textContent = left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "انتهت — حدّث";
    cd.className = left > 10 ? "" : "warn";
  }
  const m = now.getUTCMinutes();
  if (state.auto && now.getUTCSeconds() >= 4 && state.lastMinute !== m) { state.lastMinute = m; refresh(true); }
}

function init() {
  $("#payout").value = state.payout;
  $("#category").value = state.category;
  $("#auto").checked = state.auto;
  $("#sound").checked = state.sound;
  $("#refresh").onclick = () => refresh(true);
  $("#payout").onchange = (e) => { state.payout = Number(e.target.value) || 80; localStorage.setItem("trader_payout", state.payout); refresh(false); };
  $("#category").onchange = (e) => { state.category = e.target.value; localStorage.setItem("trader_cat", state.category); refresh(false); };
  $("#auto").onchange = (e) => { state.auto = e.target.checked; localStorage.setItem("trader_auto", state.auto ? "1" : "0"); state.lastMinute = new Date().getUTCMinutes(); };
  $("#sound").onchange = (e) => { state.sound = e.target.checked; localStorage.setItem("trader_sound", state.sound ? "1" : "0"); };
  $("#keysave").onclick = () => { state.key = $("#keyinput").value.trim(); localStorage.setItem("trader_key", state.key); $("#keybox").classList.add("hidden"); refresh(false); };
  const loaders = { stats: loadStats, news: loadNews, sessions: loadSessions, sources: loadSources, guide: loadGuide };
  document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => {
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
    const fn = loaders[b.dataset.tab];
    if (fn) Promise.resolve(fn()).catch((e) => { $("#" + b.dataset.tab).innerHTML = `<p class="warn">⚠ ${esc(e.message)}</p>`; });
  }));
  setInterval(tick, 1000); tick();
  api("/api/sessions").then(renderSessions).catch(() => {});
}
init();
