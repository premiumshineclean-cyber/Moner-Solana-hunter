// The market around every trade, as one number from -100 (everything falling)
// to +100 (everything rising). Meme coins are bought with SOL and sold back
// into it, so SOL weighs the most, then Bitcoin, then how many of the scanned
// markets point up. It moves a score by a few points and never makes a trade
// on its own. Pure: the scan results and the clock come in.

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : NaN);

export const REGIME_AR = { on: 'السوق مساعد', neutral: 'السوق محايد', off: 'السوق ضدك' };
export const regimeLevel = (score) => (score >= 25 ? 'on' : score <= -25 ? 'off' : 'neutral');

const dirWord = (d) => (d > 0 ? 'صاعد' : d < 0 ? 'هابط' : 'محايد');

// One market's push: its higher trend, its trend now, and a sharp day.
function push(r, w) {
  if (!r) return null;
  const hi = Math.sign(num(r.trend?.high) || 0);
  const base = Math.sign(num(r.trend?.base) || 0);
  const chg = num(r.change24h);
  let s = hi * 0.55 + base * 0.25;
  if (chg >= 4) s += 0.2;
  else if (chg <= -7) s -= 0.75;
  else if (chg <= -4) s -= 0.4;
  return { pts: clamp(s, -1, 1) * w, hi, chg };
}

const pctText = (x) => (Number.isFinite(x) ? ` (${x >= 0 ? '+' : ''}${x.toFixed(1)}% باليوم)` : '');

export function marketRegime({ perps = null, fng = null, global = null, now = Date.now(), at = null } = {}) {
  const rows = (perps || []).filter((r) => r && !r.error && r.trend);
  const sol = push(rows.find((r) => r.coin === 'SOL'), 45);
  const btc = push(rows.find((r) => r.coin === 'BTC'), 30);
  const parts = [];
  let known = 0;
  if (sol) { known += 45; parts.push({ key: 'sol', pts: sol.pts, text: `SOL ${dirWord(sol.hi)} على الإطار الأكبر${pctText(sol.chg)}` }); }
  if (btc) { known += 30; parts.push({ key: 'btc', pts: btc.pts, text: `بيتكوين ${dirWord(btc.hi)} على الإطار الأكبر${pctText(btc.chg)}` }); }
  if (rows.length >= 5) {
    known += 15;
    const up = rows.filter((r) => r.trend.high > 0).length / rows.length;
    parts.push({ key: 'breadth', pts: clamp((up - 0.5) * 2, -1, 1) * 15, text: `${Math.round(up * 100)}% من الأسواق المفحوصة صاعدة` });
  }
  const chg = num(global?.chg24);
  if (Number.isFinite(chg)) {
    known += 10;
    parts.push({ key: 'global', pts: clamp(chg / 4, -1, 1) * 10, text: `السوق كله ${chg >= 0 ? 'زاد' : 'نزل'} ${Math.abs(chg).toFixed(1)}% خلال يوم` });
  }
  // Extremes of mood are a warning in both directions, never a push up.
  const mood = num(fng?.value);
  if (mood >= 80) parts.push({ key: 'mood', pts: -6, text: `طمع شديد (${mood}): التصحيح بيجي من هون` });
  else if (mood <= 20) parts.push({ key: 'mood', pts: -4, text: `خوف شديد (${mood}): السيولة ضعيفة` });
  if (!known) return null;
  const score = Math.round(clamp(parts.reduce((s, p) => s + p.pts, 0), -100, 100));
  const level = regimeLevel(score);
  parts.sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts));
  return { score, level, ar: REGIME_AR[level], known, parts, at: at || now };
}

// What the market adds to a spot buy: -7 to +5. Falling markets take more than
// rising ones give.
export function regimeSpotPts(regime) {
  if (!regime) return 0;
  return regime.score >= 0 ? clamp(regime.score * 0.06, 0, 5) : clamp(regime.score * 0.09, -7, 0);
}

// What it adds to a leverage trade: with the market +3, against it -4. Bitcoin
// and SOL are judged by their own trend already.
export function regimePerpPts(regime, side, coin) {
  if (!regime || regime.level === 'neutral' || coin === 'BTC' || coin === 'SOL') return 0;
  const withIt = (regime.level === 'on') === (side === 'long');
  return withIt ? 3 : -4;
}
