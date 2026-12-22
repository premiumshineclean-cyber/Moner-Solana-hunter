// Safety screen for Solana meme coins. screen() is a line-by-line port of the
// owner's meme-coin-hunter skill (scripts/screen_token.py): same rules, same
// order, same output. tests/meme-safety.test.mjs replays cases that were run
// through the Python original. Arabic text is added alongside, never instead.

// Python semantics used by the original: `is True/False` is an identity check,
// numbers and booleans compare numerically, anything else raises TypeError and
// the rule is skipped.
const isNum = (v) => typeof v === 'number' || typeof v === 'boolean';
const num = (v) => Number(v);

// [field, test, verdict, reason (original), Arabic]
export const RULES = [
  ['honeypot', (v) => v === true, 'FAIL', 'Honeypot: you can buy but not sell.', 'فخ (Honeypot): تقدر تشتري بس ما تقدر تبيع.'],
  ['can_sell_tested', (v) => v === false, 'FAIL', 'A test sell did not go through.', 'تجربة البيع الصغيرة ما نجحت.'],
  ['mint_revoked', (v) => v === false, 'FAIL', 'Mint authority not revoked: the dev can print new tokens.', 'صلاحية السكّ (Mint) غير ملغاة: المطوّر يقدر يطبع عملات جديدة.'],
  ['freeze_revoked', (v) => v === false, 'FAIL', 'Freeze authority not revoked: the dev can freeze your tokens.', 'صلاحية التجميد (Freeze) غير ملغاة: المطوّر يقدر يجمّد عملاتك.'],
  ['lp_burned_or_locked', (v) => v === false, 'FAIL', 'Liquidity not burned or locked: the dev can pull it (rug pull).', 'السيولة غير محروقة أو مقفولة: المطوّر يقدر يسحبها (Rug pull).'],
  ['sell_tax', (v) => num(v) > 10, 'FAIL', 'Sell tax above 10% (bots often cap at 20-30%; most creators avoid any high tax).', 'ضريبة البيع فوق 10% (أغلب صناع المحتوى يتجنبون أي ضريبة عالية).'],
  ['buy_tax', (v) => num(v) > 10, 'WARN', 'Buy tax above 10%.', 'ضريبة الشراء فوق 10%.'],
  ['max_single_holder_pct', (v) => num(v) >= 10, 'FAIL', 'One wallet (not the LP) holds 10% or more; creators flag 10-20%+ as a huge red flag.', 'محفظة واحدة (غير السيولة) تملك 10% أو أكثر من المعروض: علامة خطر كبيرة.'],
  ['max_single_holder_pct', (v) => num(v) >= 5 && num(v) < 10, 'WARN', 'One wallet holds 5-10% of supply.', 'محفظة واحدة تملك 5-10% من المعروض.'],
  ['top10_pct', (v) => num(v) > 30, 'FAIL', 'Top 10 holders above 30% (most videos use 30%; strict ones use 15-25%).', 'أعلى 10 حاملين يملكون فوق 30% (المتشددون يستخدمون 15-25%).'],
  ['top10_pct', (v) => num(v) > 20 && num(v) <= 30, 'WARN', 'Top 10 holders 20-30%: acceptable to some creators, risky to others.', 'أعلى 10 حاملين بين 20-30%: مقبول عند البعض وخطر عند غيرهم.'],
  ['dev_pct', (v) => num(v) > 8, 'FAIL', 'Dev holds more than 8% (common filters cap dev at 5%).', 'المطوّر يملك أكثر من 8% (الفلاتر الشائعة تحدّه بـ 5%).'],
  ['dev_pct', (v) => num(v) > 5 && num(v) <= 8, 'WARN', 'Dev holds 5-8%.', 'المطوّر يملك 5-8%.'],
  ['insiders_pct', (v) => num(v) > 20, 'FAIL', 'Insiders above 20% (strict filters use 1-10%).', 'المطّلعون (Insiders) فوق 20%.'],
  ['insiders_pct', (v) => num(v) > 10 && num(v) <= 20, 'WARN', 'Insiders 10-20%.', 'المطّلعون (Insiders) بين 10-20%.'],
  ['bundled_pct', (v) => num(v) >= 10, 'FAIL', 'Bundled wallets hold 10% or more: they can dump together.', 'المحافظ المجمّعة (Bundles) تملك 10% أو أكثر: تقدر تبيع دفعة وحدة.'],
  ['snipers_pct', (v) => num(v) > 15, 'WARN', 'Snipers hold more than 15% and will sell into buyers.', 'القنّاصون يملكون أكثر من 15% وراح يبيعون على المشترين.'],
  ['cluster_max_pct', (v) => num(v) >= 5, 'WARN', 'A linked wallet cluster holds 5%+ on the bubble map; clusters of 5%+ can nuke the chart.', 'عنقود محافظ مرتبطة يملك 5% أو أكثر: يقدر يهدّ الشارت.'],
  ['dev_prev_rugs', (v) => num(v) > 0, 'FAIL', 'Dev wallet has previous rugs or dead launches.', 'محفظة المطوّر عندها سحب سيولة سابق أو عملات ميتة.'],
  ['dev_launch_count', (v) => num(v) >= 5, 'WARN', 'Dev has launched many tokens (serial launcher).', 'المطوّر أطلق عملات كثيرة (مُطلق متسلسل).'],
  ['liquidity_usd', (v) => num(v) < 20000, 'WARN', 'Liquidity under $20,000 (safer filters use $50K-$250K).', 'السيولة أقل من 20,000$ (الفلاتر الأحوط تستخدم 50-250 ألف$).'],
  ['holders', (v) => num(v) < 100, 'WARN', 'Fewer than 100 holders.', 'أقل من 100 حامل.'],
  ['has_socials', (v) => v === false, 'WARN', 'No website, X or Telegram.', 'لا يوجد موقع ولا X ولا تيليجرام.'],
  ['socials_recycled', (v) => v === true, 'FAIL', 'Recycled or fake X account.', 'حساب X معاد تدويره أو مزيّف.'],
  ['copied_branding', (v) => v === true, 'FAIL', 'Name, logo or links copied from another coin (clone).', 'الاسم أو الشعار أو الروابط منسوخة من عملة ثانية (استنساخ).'],
];

// Boolean rules use identity checks; every other rule compares numbers.
const BOOLEAN_FIELDS = new Set(['honeypot', 'can_sell_tested', 'mint_revoked', 'freeze_revoked', 'lp_burned_or_locked', 'has_socials', 'socials_recycled', 'copied_branding']);

export const REQUIRED = ['honeypot', 'mint_revoked', 'freeze_revoked', 'lp_burned_or_locked', 'top10_pct', 'max_single_holder_pct', 'dev_pct', 'bundled_pct'];

export const FIELD_AR = {
  honeypot: 'فحص الفخ (Honeypot)',
  can_sell_tested: 'تجربة بيع صغيرة',
  mint_revoked: 'إلغاء صلاحية السكّ (Mint)',
  freeze_revoked: 'إلغاء صلاحية التجميد (Freeze)',
  lp_burned_or_locked: 'حرق أو قفل السيولة (LP)',
  sell_tax: 'ضريبة البيع %',
  buy_tax: 'ضريبة الشراء %',
  max_single_holder_pct: 'أكبر محفظة منفردة %',
  top10_pct: 'أعلى 10 حاملين %',
  dev_pct: 'نسبة المطوّر %',
  insiders_pct: 'المطّلعون (Insiders) %',
  bundled_pct: 'المحافظ المجمّعة (Bundles) %',
  snipers_pct: 'القنّاصون (Snipers) %',
  cluster_max_pct: 'أكبر عنقود محافظ مرتبطة %',
  dev_prev_rugs: 'عدد عمليات سحب سابقة للمطوّر',
  dev_launch_count: 'عدد عملات أطلقها المطوّر',
  liquidity_usd: 'السيولة $',
  holders: 'عدد الحاملين',
  has_socials: 'حسابات تواصل موجودة',
  socials_recycled: 'حساب X معاد تدويره',
  copied_branding: 'هوية منسوخة (استنساخ)',
};

// A field's name inside a sentence, without the unit its label ends with.
export const fieldName = (label) => String(label).replace(/\s*[%$]$/, '');

const VERDICTS = {
  AVOID: ['avoid', 'تجنّبها'],
  'INCOMPLETE - check the unknown fields before deciding': ['incomplete', 'ناقصة — افحص الحقول المجهولة قبل أي قرار'],
  'CAUTION - small size only': ['caution', 'حذر — بحجم صغير فقط'],
  'PASSED SAFETY SCREEN - now judge narrative, volume and entry': ['passed', 'اجتازت الفحص الأمني — الآن قيّم السرد والحجم ونقطة الدخول'],
};

const NOTE_WASH = '24h volume is several times market cap: check for wash trading or bots.';
const NOTE_AGE = 'Younger than 7 days: most rugs happen in the first week.';
const NOTES_AR = {
  [NOTE_WASH]: 'حجم تداول 24 ساعة أضعاف القيمة السوقية: تحقق من وجود تداول وهمي أو بوتات.',
  [NOTE_AGE]: 'عمرها أقل من 7 أيام: أغلب عمليات السحب تصير في الأسبوع الأول.',
};

const present = (t, f) => Object.prototype.hasOwnProperty.call(t, f) && t[f] !== null && t[f] !== undefined;
const pyTruthy = (v) => (typeof v === 'number' ? v !== 0 : Boolean(v));

export function screen(t) {
  const fails = [];
  const warns = [];
  const unknown = [];
  for (const [field, test, verdict, reason] of RULES) {
    if (!present(t, field)) continue;
    const v = t[field];
    if (!BOOLEAN_FIELDS.has(field) && !isNum(v)) continue; // TypeError in the original
    if (test(v)) (verdict === 'FAIL' ? fails : warns).push(reason);
  }
  for (const f of REQUIRED) if (!present(t, f)) unknown.push(f);
  const notes = [];
  const mc = t.market_cap_usd;
  const vol = t.volume_24h_usd;
  if (pyTruthy(mc) && pyTruthy(vol) && isNum(mc) && isNum(vol) && num(vol) > num(mc) * 3) notes.push(NOTE_WASH);
  const age = t.age_minutes;
  if (age !== null && age !== undefined && isNum(age) && num(age) < 60 * 24 * 7) notes.push(NOTE_AGE);
  let verdict;
  if (fails.length) verdict = 'AVOID';
  else if (unknown.length) verdict = 'INCOMPLETE - check the unknown fields before deciding';
  else if (warns.length) verdict = 'CAUTION - small size only';
  else verdict = 'PASSED SAFETY SCREEN - now judge narrative, volume and entry';
  return { verdict, hard_red_flags: fails, warnings: warns, unknown_required: unknown, notes };
}

const AR_BY_REASON = new Map(RULES.map((r) => [r[3], r[4]]));

// screen() plus Arabic text and a short level code for the UI.
export function screenAr(t) {
  const r = screen(t);
  const [level, verdictAr] = VERDICTS[r.verdict];
  return {
    ...r,
    level,
    ar: {
      verdict: verdictAr,
      hard_red_flags: r.hard_red_flags.map((x) => AR_BY_REASON.get(x)),
      warnings: r.warnings.map((x) => AR_BY_REASON.get(x)),
      unknown_required: r.unknown_required.map((f) => FIELD_AR[f]),
      notes: r.notes.map((x) => NOTES_AR[x]),
    },
  };
}

// ---------------------------------------------------------------------------
// Building the screen input from public data. Each field records its source.
// Nothing is guessed: a field the sources do not cover stays missing, and the
// screen reports it as unknown (bundles, snipers, dev history, clones).

const AMM_TYPES = new Set(['AMM', 'LOCKER']);
const SPL_TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
// Token-2022 extensions that let the issuer block or take tokens.
const BLOCKING_EXTENSIONS = ['nonTransferable', 'permanentDelegate', 'transferHook', 'pausableConfig'];

function poolAddresses(rug, pair) {
  const s = new Set();
  for (const [addr, info] of Object.entries(rug?.knownAccounts || {})) if (AMM_TYPES.has(info?.type)) s.add(addr);
  for (const m of rug?.markets || []) {
    for (const k of ['pubkey', 'liquidityA', 'liquidityB', 'liquidityAAccount', 'liquidityBAccount']) if (typeof m?.[k] === 'string') s.add(m[k]);
  }
  if (pair?.pairAddress) s.add(pair.pairAddress);
  return s;
}

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const round2 = (x) => Math.round(x * 100) / 100;

export function fromRugcheck(rug, pair) {
  const out = {};
  const src = {};
  const details = {};
  if (!rug || typeof rug !== 'object') return { out, src, details };
  const set = (f, v, s) => { if (v !== undefined) { out[f] = v; src[f] = s; } };
  if ('mintAuthority' in rug) set('mint_revoked', rug.mintAuthority === null, 'rugcheck');
  if ('freezeAuthority' in rug) set('freeze_revoked', rug.freezeAuthority === null, 'rugcheck');

  const ext = rug.token_extensions;
  const isPumpCurve = pair?.dexId === 'pumpfun' || rug.markets?.some?.((m) => m?.marketType === 'pump_fun');
  if (rug.tokenProgram === SPL_TOKEN) {
    set('honeypot', false, 'rugcheck');
    set('sell_tax', 0, 'rugcheck');
    set('buy_tax', 0, 'rugcheck');
  } else if (ext && typeof ext === 'object') {
    const blocking = BLOCKING_EXTENSIONS.filter((k) => ext[k] != null && ext[k] !== false);
    if (ext.defaultAccountState && /frozen/i.test(JSON.stringify(ext.defaultAccountState))) blocking.push('defaultAccountState');
    set('honeypot', blocking.length > 0, 'rugcheck');
    details.blockingExtensions = blocking;
    const fee = rug.transferFee?.pct;
    if (finite(fee)) { set('sell_tax', fee, 'rugcheck'); set('buy_tax', fee, 'rugcheck'); }
  }

  const locked = finite(rug.lpLockedPct)
    ? rug.lpLockedPct
    : Math.max(-1, ...(rug.markets || []).map((m) => (finite(m?.lp?.lpLockedPct) ? m.lp.lpLockedPct : -1)));
  if (isPumpCurve) {
    set('lp_burned_or_locked', true, 'rugcheck');
    details.lpNote = 'السيولة داخل منحنى pump.fun، المطوّر ما يقدر يسحبها قبل التخرّج.';
  } else if (locked >= 0) {
    set('lp_burned_or_locked', locked >= 90, 'rugcheck');
    details.lpLockedPct = locked;
  }

  const pools = poolAddresses(rug, pair);
  if (Array.isArray(rug.topHolders) && rug.topHolders.length) {
    const holders = rug.topHolders.filter((h) => !pools.has(h?.address) && !pools.has(h?.owner) && finite(h?.pct));
    const top = holders.slice().sort((a, b) => b.pct - a.pct);
    set('top10_pct', round2(top.slice(0, 10).reduce((s, h) => s + h.pct, 0)), 'rugcheck');
    set('max_single_holder_pct', round2(top.length ? top[0].pct : 0), 'rugcheck');
    const insiders = top.filter((h) => h.insider === true).reduce((s, h) => s + h.pct, 0);
    if (insiders > 0) set('insiders_pct', round2(insiders), 'rugcheck');
    details.excludedPools = rug.topHolders.length - holders.length;
  }
  const supply = Number(rug.token?.supply);
  if (finite(rug.creatorBalance) && supply > 0) set('dev_pct', round2((rug.creatorBalance / supply) * 100), 'rugcheck');
  if (Array.isArray(rug.creatorTokens)) set('dev_launch_count', rug.creatorTokens.length, 'rugcheck');
  if (finite(rug.totalHolders)) set('holders', rug.totalHolders, 'rugcheck');
  if (finite(rug.totalMarketLiquidity)) details.rugcheckLiquidity = rug.totalMarketLiquidity;
  if (rug.rugged === true) details.rugged = true;
  if (Array.isArray(rug.risks)) details.risks = rug.risks.map((r) => ({ name: String(r?.name ?? ''), level: String(r?.level ?? ''), description: String(r?.description ?? '') }));
  if (finite(rug.score_normalised)) details.rugcheckScore = rug.score_normalised;
  return { out, src, details };
}

export function fromPair(pair) {
  const out = {};
  const src = {};
  if (!pair) return { out, src };
  const set = (f, v) => { if (v !== undefined) { out[f] = v; src[f] = 'dexscreener'; } };
  if (finite(pair.liquidity?.usd)) set('liquidity_usd', pair.liquidity.usd);
  const mc = finite(pair.marketCap) ? pair.marketCap : pair.fdv;
  if (finite(mc)) set('market_cap_usd', mc);
  if (finite(pair.volume?.h24)) set('volume_24h_usd', pair.volume.h24);
  if (finite(pair.pairCreatedAt)) set('age_minutes', Math.max(0, Math.floor((Date.now() - pair.pairCreatedAt) / 60000)));
  if (pair.info) set('has_socials', Boolean(pair.info.socials?.length || pair.info.websites?.length));
  return { out, src };
}

// trench.bot bundle report (optional source): bundles and creator history.
export function fromTrench(tr) {
  const out = {};
  const src = {};
  if (!tr || typeof tr !== 'object') return { out, src };
  const set = (f, v) => { if (v !== undefined) { out[f] = v; src[f] = 'trench'; } };
  const held = tr.total_holding_percentage;
  if (finite(held)) set('bundled_pct', round2(held));
  const hist = tr.creator_analysis?.history;
  if (hist && typeof hist === 'object') {
    if (finite(hist.total_coins_created)) set('dev_launch_count', hist.total_coins_created);
    if (finite(hist.rug_count)) set('dev_prev_rugs', hist.rug_count);
  }
  return { out, src };
}

// What the chain and Jupiter know of the same fields. They fill what RugCheck
// left empty (or all of it, when it does not answer) and never replace it, with
// one exception below. Field meanings match: a revoked authority, the top ten
// holders' share, the developer's share.
export function fromBackup({ mintAcc = null, jup = null } = {}) {
  const out = {};
  const src = {};
  const set = (f, v, s) => { if (v !== undefined && !(f in out)) { out[f] = v; src[f] = s; } };
  if (typeof mintAcc?.mintRevoked === 'boolean') set('mint_revoked', mintAcc.mintRevoked, 'chain');
  if (typeof mintAcc?.freezeRevoked === 'boolean') set('freeze_revoked', mintAcc.freezeRevoked, 'chain');
  const a = jup?.audit;
  if (typeof a?.mintAuthorityDisabled === 'boolean') set('mint_revoked', a.mintAuthorityDisabled, 'jupiter');
  if (typeof a?.freezeAuthorityDisabled === 'boolean') set('freeze_revoked', a.freezeAuthorityDisabled, 'jupiter');
  if (finite(a?.topHoldersPercentage)) set('top10_pct', round2(a.topHoldersPercentage), 'jupiter');
  if (finite(a?.devBalancePercentage)) set('dev_pct', round2(a.devBalancePercentage), 'jupiter');
  if (finite(jup?.holderCount)) set('holders', jup.holderCount, 'jupiter');
  return { out, src };
}

// What was read from the chain about the first blocks.
export function fromOnchain(oc) {
  const out = {};
  const src = {};
  const set = (f, v) => { if (finite(v)) { out[f] = round2(v); src[f] = 'onchain'; } };
  set('bundled_pct', oc?.bundled);
  set('snipers_pct', oc?.snipers);
  return { out, src };
}

// Merge order: public sources first, the owner's own entries win. The chain
// saying an authority is still there beats any scanner that says it is gone.
export function buildScreenInput({ rug, pair, trench, jup, mintAcc, onchain, manual } = {}) {
  const backup = fromBackup({ mintAcc, jup });
  const parts = [fromPair(pair), fromRugcheck(rug, pair), fromTrench(trench), fromOnchain(onchain), backup];
  const input = {};
  const sources = {};
  for (const p of parts) {
    for (const [k, v] of Object.entries(p.out)) {
      if (k in input) continue;
      input[k] = v;
      sources[k] = p.src[k];
    }
  }
  for (const k of ['mint_revoked', 'freeze_revoked']) {
    if (backup.src[k] === 'chain' && backup.out[k] === false) { input[k] = false; sources[k] = 'chain'; }
  }
  // Two readings of the bundle: the larger one is the risk.
  const chainBundle = parts[3].out.bundled_pct;
  if (chainBundle > input.bundled_pct) { input.bundled_pct = chainBundle; sources.bundled_pct = 'onchain'; }
  for (const [k, v] of Object.entries(manual || {})) {
    if (v === null || v === undefined || v === '') continue;
    input[k] = v;
    sources[k] = 'manual';
  }
  return { input, sources, details: parts[1].details || {} };
}
