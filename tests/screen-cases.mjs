// Deterministic, boundary-heavy inputs for the safety-screen port. The same
// generator feeds tests/tools/gen_screen_reference.mjs (which runs the Python
// original) and tests/meme-safety.test.mjs (which runs the JavaScript port).
import { mulberry32 } from './helpers.mjs';

const BOOL_FIELDS = ['honeypot', 'can_sell_tested', 'mint_revoked', 'freeze_revoked', 'lp_burned_or_locked', 'has_socials', 'socials_recycled', 'copied_branding'];
const THRESHOLDS = {
  sell_tax: [10], buy_tax: [10], max_single_holder_pct: [5, 10], top10_pct: [20, 30], dev_pct: [5, 8],
  insiders_pct: [10, 20], bundled_pct: [10], snipers_pct: [15], cluster_max_pct: [5], dev_prev_rugs: [0],
  dev_launch_count: [5], liquidity_usd: [20000], holders: [100],
};

export function screenCases(count, seed = 20261220) {
  const rand = mulberry32(seed);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const cases = [];
  for (let n = 0; n < count; n++) {
    const t = {};
    for (const f of BOOL_FIELDS) {
      const r = rand();
      if (r < 0.15) continue;
      if (r < 0.23) t[f] = null;
      else if (r < 0.58) t[f] = true;
      else if (r < 0.93) t[f] = false;
      else if (r < 0.97) t[f] = pick([0, 1]);
      else t[f] = pick(['true', 'false']);
    }
    for (const [f, th] of Object.entries(THRESHOLDS)) {
      const r = rand();
      if (r < 0.15) continue;
      if (r < 0.22) { t[f] = null; continue; }
      if (r < 0.25) { t[f] = pick([true, false]); continue; }
      if (r < 0.28) { t[f] = pick(['25', 'abc', '']); continue; }
      const b = pick(th);
      t[f] = pick([b - 0.01, b, b + 0.01, b - 1, b + 1, 0, -1, Math.round(rand() * 2 * (b + 10) * 100) / 100]);
    }
    const mcR = rand();
    if (mcR > 0.15) t.market_cap_usd = mcR < 0.2 ? null : pick([0, 50000, 100000, 1e6, Math.round(rand() * 2e6)]);
    const volR = rand();
    if (volR > 0.15) {
      const mc = typeof t.market_cap_usd === 'number' ? t.market_cap_usd : 100000;
      t.volume_24h_usd = volR < 0.2 ? null : pick([0, mc * 3, mc * 3 + 1, mc * 3 - 1, Math.round(rand() * 5e6)]);
    }
    const ageR = rand();
    if (ageR > 0.15) t.age_minutes = ageR < 0.2 ? null : pick([0, 10079, 10080, 10081, true, Math.floor(rand() * 30000)]);
    cases.push(t);
  }
  return cases;
}
