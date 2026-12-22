// Early signals: what the world is starting to talk about, before a coin is
// named after it. For each story three separate answers, each with its reasons:
//
//   hot?           how far above its usual level, in how many places, and
//                  whether it is still climbing;
//   launch soon?   the chance that a coin with this name appears within 1, 6
//                  and 24 hours;
//   how sure?      on what evidence that chance stands.
//
// The chances are not taken on faith. The server hears every pump.fun launch,
// so each forecast is checked a day later against what really launched, and the
// rates shown are the ones measured, starting from a cautious guess. Stories of
// death and disaster are never offered: coins on them are scams on grief.
//
// Pure: feeds, launches and the clock come in.
import { TREND, SRC_AR, CRYPTO_GENERIC, TEAM_NAMES, CALENDAR_WORDS, FIRST_NAMES, normPhrase, itemTerms, nameMatch, warm } from './narratives.js';

const MIN = 60_000;
const HOUR = 3600_000;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const words = (s) => new Set(s.split(/\s+/).filter(Boolean));
const keyOf = (term) => term.replace(/ /g, '');

// --- what kind of story ----------------------------------------------------------

const LEX = {
  tragedy: words(`dead died dies death deaths killed kills killing killer shooting shootings gunman massacre murder murdered murders homicide stabbing
    stabbed suicide funeral obituary mourns mourning fatal fatally victims victim bombing bomb airstrike airstrikes genocide hostage hostages
    earthquake quake tsunami landslide rape raped assault assaulted trafficking overdose cancer drowned derailment casualties crash crashed
    collapse explosion terror terrorist kidnapped abducted missile missiles warhead warheads shelling artillery battlefield wounded injured`),
  sports: words(`match goal goals striker midfielder goalkeeper quarterback touchdown homer inning knockout boxer boxing fight fighter bout wrestling
    wrestler coach transfer league cup championship tournament olympics olympic racing driver grandprix tennis golf golfer cricket cricketer wicket
    rugby soccer football basketball baseball hockey injury playoff playoffs nfl nba mlb nhl wnba ncaa ufc wwe mma fifa uefa f1 nascar psg ipl
    batsman bowler halftime overtime scored stadium squad referee referees refs officiating linebacker touchdowns`),
  finance: words(`stock stocks share earnings revenue profit profits ipo bond bonds yields fed inflation jobs unemployment gdp mortgage bank banks
    layoffs recession nasdaq dow dividend merger acquisition lawsuit settlement recall quarterly investors ceo billion trillion tariff tariffs`),
  weather: words(`weather storm storms snow snowstorm blizzard hurricane tornado tornadoes typhoon cyclone flooding floods flood heatwave forecast rain
    winds freezing advisory evacuation clima tiempo tormenta lluvia nieve pronostico temperatura`),
  culture: words(`meme memes viral tiktok brainrot skibidi sigma rizz rizzler aura gyatt ohio goon npc slop challenge dance cringe copypasta catchphrase
    shitpost delulu looksmaxxing mewing yeet yapping trolling prank internet tiktoker streamer youtuber influencer emoji gen-z zoomer lore`),
  animal: words(`dog dogs puppy puppies cat cats kitten kittens kitty squirrel squirrels hippo hippos hippopotamus penguin penguins capybara raccoon
    raccoons monkey monkeys macaque ape apes gorilla chimp chimpanzee orangutan frog frogs toad duck ducks goose geese bear cub panda pandas koala
    kangaroo quokka wombat otter otters seal walrus whale whales shark dolphin orca octopus squid crab lobster fish goat goats sheep cow cows pig
    pigs piglet boar horse horses donkey mule zebra giraffe elephant elephants rhino lion lions tiger tigers leopard cheetah fox foxes wolf wolves
    hamster rat rats mouse rabbit bunny hedgehog ferret beaver moose deer elk owl owls pigeon pigeons crow crows parrot chicken rooster ostrich emu
    flamingo peacock swan turtle turtles tortoise lizard gecko iguana snake snakes crocodile alligator spider bee bees wasp moth butterfly snail
    slug axolotl sloth lemur platypus dinosaur dino mammoth zoo wildlife critter`),
  character: words(`mascot cartoon plush plushie toy toys doll dolls puppet robot robots alien aliens ufo ghost monster goblin gremlin wizard witch
    vampire zombie superhero villain pokemon pikachu mario sonic minecraft roblox fortnite simpsons spongebob batman superman spiderman joker grinch
    santa elf gnome yeti bigfoot lego barbie furby labubu statue balloon costume`),
  ai: words(`ai gpt chatgpt openai claude anthropic gemini grok xai deepseek llama copilot agi nvidia robotaxi humanoid optimus neuralink starship
    spacex tesla quantum chatbot algorithm startup gadget`),
  politics: words(`trump biden harris vance obama clinton congress senate senator governor mayor parliament referendum impeachment shutdown putin
    zelensky netanyahu starmer macron modi kremlin whitehouse epstein maga democrat democrats republican republicans election ballot candidate
    minister sanctions ceasefire summit`),
  screen: words(`movie film trailer netflix season actor actress album song singer rapper concert tour band oscar oscars grammy grammys emmys sequel
    premiere anime marvel disney kpop bts blackpink beyonce drake kanye finale cast series episode soundtrack billboard`),
};

// How often stories of a kind turn into coins, before any result is in.
const MEME = { culture: 0.85, animal: 0.8, character: 0.7, ai: 0.5, person: 0.45, politics: 0.45, other: 0.35, screen: 0.3, sports: 0.1, finance: 0.08, weather: 0.05, calendar: 0.05, tragedy: 0 };
export const KIND_AR = {
  culture: 'ثقافة إنترنت', animal: 'حيوان', character: 'شخصية أو لعبة', ai: 'ذكاء صناعي وتقنية', person: 'شخص معروف', politics: 'سياسة',
  other: 'موضوع عام', screen: 'فن وترفيه', sports: 'رياضة', finance: 'مال وأعمال', weather: 'طقس', calendar: 'مناسبة', tragedy: 'خبر مأساوي',
};
// Never offered: there is no meme in them, or there should not be.
export const DROP_KINDS = new Set(['sports', 'finance', 'weather', 'calendar', 'tragedy']);
const SOCIAL = ['bsky', 'reddit', 'masto', 'kym'];

// The kind of a story from its own words first, then from the headlines around
// it. A death or a disaster wins over everything else.
export function kindOf(term, titles = []) {
  const own = term.split(' ');
  const ctx = titles.map((t) => normPhrase(t).split(' '));
  const share = (set) => (ctx.length ? ctx.filter((ws) => ws.some((w) => set.has(w))).length / ctx.length : 0);
  if (own.some((w) => LEX.tragedy.has(w)) || share(LEX.tragedy) >= 0.4) return 'tragedy';
  if (own.some((w) => CALENDAR_WORDS.has(w))) return 'calendar';
  if (own.some((w) => TEAM_NAMES.has(w))) return 'sports';
  for (const k of ['sports', 'weather', 'finance', 'culture', 'animal', 'character', 'ai', 'politics', 'screen']) if (own.some((w) => LEX[k].has(w))) return k;
  let best = null;
  // On a tie the kinds never offered win: a mascot behind an angry coach is sport.
  for (const k of ['sports', 'weather', 'finance', 'culture', 'animal', 'character', 'ai', 'politics', 'screen']) {
    const s = share(LEX[k]);
    if (s >= 0.34 && (!best || s > best.s)) best = { k, s };
  }
  if (best) return best.k;
  return own.length >= 2 && own.length <= 3 && FIRST_NAMES.has(own[0]) ? 'person' : 'other';
}

// An ordinary word, however hot: "overnight", "export". The words memes are made
// of are ordinary too ("capybara"), so those stay.
const MEME_KINDS = new Set(['animal', 'character', 'culture']);
export const isPlain = (h) => Boolean(h.plain) && !MEME_KINDS.has(kindOf(h.term));

// How likely a story like this is to be made a coin of, 0 to 1.
export function memeability(t) {
  let m = MEME[t.kind] ?? 0.35;
  if (!m) return 0;
  const len = keyOf(t.term).length;
  if (len <= 10) m += 0.08;
  else if (len > 16) m -= 0.12;
  if (t.term.split(' ').length >= 4) m -= 0.1;
  if (t.sources.some((s) => SOCIAL.includes(s))) m += 0.07;
  if (t.search?.geo.length >= 2) m += 0.05;
  return clamp(m, 0.02, 0.97);
}

// The story's name as the headline writes it: "Moo Deng", not "moo deng".
export function displayName(term, titles = []) {
  const want = keyOf(term);
  for (const title of titles) {
    const ws = String(title || '').split(/\s+/);
    for (let i = 0; i < ws.length; i++) {
      let acc = '';
      for (let j = i; j < ws.length && acc.length < want.length; j++) {
        acc += keyOf(normPhrase(ws[j]));
        if (acc === want) return ws.slice(i, j + 1).join(' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').slice(0, 60);
      }
    }
  }
  return term;
}

// Tickers a coin on this story would likely take: the whole name when it is
// short, and its last word, which is usually the noun ("moo DENG").
export function tickersOf(term) {
  const ws = term.toUpperCase().split(' ');
  const all = ws.join('');
  const last = ws[ws.length - 1];
  return [...new Set([all.length <= 12 ? all : '', last.length >= 3 && last.length <= 10 ? last : ''].filter(Boolean))];
}

// Whether a launch (its launchKey) is named after a story. The story's own name
// may be anywhere in the coin's; one word of a longer name counts only when it
// is the coin's whole name or ticker, or every "gold" would be the golden ferret.
export function namedAfter(k, alias) {
  const [head, ...rest] = alias;
  if (nameMatch(k, { term: head, key: keyOf(head) })) return true;
  return rest.some((a) => {
    const m = nameMatch(k, { term: a, key: keyOf(a) });
    return m === 'strong' || (m === 'word' && (a.includes(' ') || !head.includes(' ')));
  });
}

// --- one story, many words ----------------------------------------------------------

const within = (a, b) => a.split(' ').every((w) => b.split(' ').includes(w));

// Hot terms that are the same story, joined: they share words, or most of the
// items that carry one carry the other. The strongest term names the story.
export function clusterTopics(hot, items = []) {
  const idx = new Map(hot.map((h) => [h.term, new Set()]));
  items.forEach((it, i) => { for (const t of itemTerms(it)) idx.get(t)?.add(i); });
  const topics = [];
  for (const h of hot) {
    const mine = idx.get(h.term);
    const home = topics.find((t) => {
      if (t.crypto !== h.crypto) return false;
      if (within(h.term, t.term) || within(t.term, h.term)) return true;
      let both = 0;
      for (const i of mine) if (t.items.has(i)) both += 1;
      // Two phrases cut from the same one headline are one story.
      if (both && mine.size <= 2 && t.items.size <= 2) return true;
      return both >= 2 && both / Math.min(mine.size, t.items.size) >= 0.6;
    });
    if (!home) {
      topics.push({ ...h, alias: [h.term], items: mine });
      continue;
    }
    home.alias.push(h.term);
    home.sources = [...new Set([...home.sources, ...h.sources])];
    home.first = Math.min(home.first, h.first);
    home.heat = Math.max(home.heat, h.heat);
  }
  for (const t of topics) {
    const mine = [...t.items].map((i) => items[i]).sort((a, b) => (b.w || 1) - (a.w || 1));
    t.titles = [...new Set(mine.flatMap((it) => [it.headline, it.title]).filter(Boolean))].slice(0, 8);
    // The name a trend list gave it, when the story is only a part of that name.
    t.listed = mine.find((it) => it.phrase && (it.src === 'bsky' || it.src === 'kym') && it.title.length <= 60 && within(t.term, normPhrase(it.title)))?.title || '';
  }
  return topics;
}

// --- hot? ---------------------------------------------------------------------------

export const HEAT_AR = { blaze: 'مشتعل', hot: 'ساخن', warming: 'عم يسخن', calm: 'هادي' };
export const heatLevel = (s) => (s >= 65 ? 'blaze' : s >= 45 ? 'hot' : s >= 28 ? 'warming' : 'calm');
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

// The search for a story: what Google prints now, against its first reading.
export function searchOf(t, state) {
  let best = null;
  for (const a of t.alias || [t.term]) {
    const s = state?.search?.[a];
    if (s && s.at === state.updatedAt && (!best || s.t > best.t)) best = s;
  }
  return best && { now: best.t, growth: best.t0 > 0 ? best.t / best.t0 : 1, sinceMs: best.at - best.at0, geo: best.geo || [] };
}

export function heatOf(t, state, now, C = TREND) {
  const known = warm(state, C);
  const hist = (state?.hist?.[t.term] || []).map(([, w]) => w);
  const recent = avg(hist.slice(-2));
  const before = avg(hist.slice(-6, -2));
  const dir = hist.length < 4 ? 'new' : recent >= before * 1.15 ? 'up' : recent <= before * 0.75 ? 'down' : 'flat';
  const s = t.search;
  let score = (known ? 30 * clamp(Math.log2(1 + Math.min(t.rise, 15)) / 4, 0, 1) : 0)
    + 20 * clamp(Math.log10(1 + t.heat) / 1.5, 0, 1)
    + 20 * clamp((t.sources.length - 1) / 3, 0, 1)
    + (s ? 8 * clamp(Math.log10(Math.max(1, s.now)) / 6, 0, 1) + 14 * clamp(Math.log10(Math.max(1, s.growth)) / 1.3, 0, 1) : 0)
    + 8 * clamp(1 - (now - t.first) / C.freshMs, 0, 1);
  // Until the usual levels are known, nothing can be called above them.
  if (!known) score = Math.min(60, score * 1.3);
  if (dir === 'down') score *= 0.7;
  score = Math.round(clamp(score, 0, 100));
  const level = heatLevel(score);
  return { score, level, ar: HEAT_AR[level], dir, hist: hist.slice(-18) };
}

// --- launch soon? -------------------------------------------------------------------

export const FORECAST = {
  horizons: [['h1', HOUR], ['h6', 6 * HOUR], ['h24', 24 * HOUR]],
  bands: [0, 0.3, 0.45, 0.6, 1.01],
  // The guess each band starts from, worth `strength` results.
  prior: { h1: [0.02, 0.06, 0.13, 0.22], h6: [0.06, 0.16, 0.32, 0.5], h24: [0.1, 0.25, 0.45, 0.65] },
  strength: 8,
  againMs: 24 * HOUR,
  maxOpen: 200,
  keepDone: 800,
  cover: 0.8, // share of the day the launch stream must have been heard
};

const bandAt = (q) => FORECAST.bands.findIndex((b, i) => q >= b && q < FORECAST.bands[i + 1]);

// Forecasts, checked against the launch stream. `saved` is toJSON() of an
// earlier one.
export function createForecaster(saved = null) {
  const st = saved && saved.v === 1 ? { open: [], done: [], ...saved } : { v: 1, open: [], done: [] };
  let cache = null;

  function rates() {
    if (cache) return cache;
    cache = FORECAST.prior.h24.map((_, b) => {
      const mine = st.done.filter((f) => f.b === b);
      return {
        n: mine.length,
        ...Object.fromEntries(FORECAST.horizons.map(([k, ms]) => {
          const hits = mine.filter((f) => f.lag !== null && f.lag <= ms).length;
          return [k, { hits, p: (hits + FORECAST.prior[k][b] * FORECAST.strength) / (mine.length + FORECAST.strength) }];
        })),
      };
    });
    return cache;
  }

  return {
    // A story with no coin yet. One forecast per story per day.
    note(t, now) {
      const keys = t.alias.slice(0, 6);
      const taken = (f) => f.a.some((x) => keys.includes(x));
      if (st.open.some(taken) || st.done.some((f) => now - f.at < FORECAST.againMs && taken(f)) || st.open.length >= FORECAST.maxOpen) return false;
      st.open.push({ a: keys, at: now, q: Math.round(t.q * 100) / 100, b: bandAt(t.q), k: t.kind, lag: null, n: 0, heard: 0 });
      return true;
    },
    // A coin just launched; `k` is its launchKey.
    launch(k, at) {
      for (const f of st.open) {
        if (!namedAfter(k, f.a)) continue;
        f.n += 1;
        if (f.lag === null) f.lag = Math.max(0, at - f.at);
      }
    },
    // Closes the day-old ones. Time when the stream was not heard does not count,
    // and a forecast that missed too much of it is dropped, not called wrong.
    step(now, listening) {
      const dt = st.stepAt ? Math.min(3 * MIN, Math.max(0, now - st.stepAt)) : 0;
      st.stepAt = now;
      const left = [];
      for (const f of st.open) {
        if (listening) f.heard += Math.min(dt, now - f.at);
        if (now - f.at < FORECAST.againMs) { left.push(f); continue; }
        if (f.lag !== null || f.heard >= FORECAST.cover * FORECAST.againMs) {
          st.done.push({ a: f.a.slice(0, 2), at: f.at, q: f.q, b: f.b, k: f.k, lag: f.lag, n: f.n });
          cache = null;
        }
      }
      st.open = left;
      if (st.done.length > FORECAST.keepDone) { st.done = st.done.slice(-FORECAST.keepDone); cache = null; }
    },
    predict(q) {
      const r = rates()[bandAt(q)];
      return { h1: r.h1.p, h6: r.h6.p, h24: r.h24.p, n: r.n };
    },
    // The record of past forecasts, by how strong they were.
    summary() {
      const lags = st.done.map((f) => f.lag).filter((x) => x !== null).sort((a, b) => a - b);
      return {
        n: st.done.length,
        open: st.open.length,
        hit: st.done.filter((f) => f.lag !== null).length,
        medianLagMs: lags.length ? lags[lags.length >> 1] : null,
        bands: rates().map((r, i) => ({
          from: Math.round(FORECAST.bands[i] * 100), to: Math.min(100, Math.round(FORECAST.bands[i + 1] * 100)), n: r.n,
          said: Math.round(FORECAST.prior.h24[i] * 100), hits: r.h24.hits, p24: Math.round(r.h24.p * 100),
        })),
      };
    },
    toJSON: () => st,
  };
}

// --- all together ---------------------------------------------------------------------

const CONF_AR = { high: 'عالية', medium: 'متوسطة', low: 'منخفضة' };

// How much the forecast can be trusted, with what holds it down.
export function forecastConfidence({ n, sources, known, listening, search }) {
  let pct = 15 + 35 * Math.min(1, n / 30) + 20 * Math.min(1, (sources - 1) / 2) + (known ? 15 : 0) + (listening ? 10 : 0) + (search ? 5 : 0);
  if (!known) pct = Math.min(pct, 40);
  pct = Math.round(pct);
  const level = pct >= 70 ? 'high' : pct >= 45 ? 'medium' : 'low';
  const holds = [];
  if (!known) holds.push('لسا عم نتعلّم المستوى العادي للأخبار (أول ساعتين)');
  if (n === 0) holds.push('النسبة تقدير أولي: لسا ما في توقعات سابقة متل هاد لنقيس عليها');
  else if (n < 10) holds.push(`انقاست على ${n === 1 ? 'توقع سابق واحد' : n === 2 ? 'توقعين سابقين' : `${n} توقعات سابقة`} بس`);
  if (sources < 2) holds.push('مصدر واحد بس');
  if (!listening) holds.push('الرادار مو عم يسمع الإطلاقات هلق');
  return { pct, level, ar: CONF_AR[level], holds: holds.slice(0, 2), basis: n };
}

const times = (x) => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10);
const compact = (x) => (x >= 1e6 ? `${times(x / 1e6)} مليون` : x >= 1e3 ? `${times(x / 1e3)} ألف` : String(Math.round(x)));
// Arabic counted nouns: one, two, 3-10, then 11 and up; a fraction takes the last form.
const nOf = (n, [one, two, few, many]) => (n === 1 ? one : n === 2 ? two : `${n} ${Number.isInteger(n) && n >= 3 && n <= 10 ? few : many}`);
const TIMES = ['مرة', 'مرتين', 'مرات', 'مرة'];
const since = (ms) => (ms < 59.5 * MIN ? nOf(Math.max(1, Math.round(ms / MIN)), ['دقيقة', 'دقيقتين', 'دقايق', 'دقيقة']) : nOf(Math.round(ms / HOUR), ['ساعة', 'ساعتين', 'ساعات', 'ساعة']));

function reasons(t) {
  const out = [];
  if (t.search?.growth >= 2) out.push(`البحث عنه على جوجل زاد ${nOf(times(t.search.growth), TIMES)} خلال ${since(t.search.sinceMs)}`);
  else if (t.search) out.push(`أكتر من ${compact(t.search.now)} بحث على جوجل`);
  if (t.sources.length >= 2) out.push(`منتشر ${t.sources.length === 2 ? 'بمصدرين' : `بـ${t.sources.length} مصادر`}: ${t.sources.map((s) => SRC_AR[s] || s).join('، ')}`);
  if (t.known && t.rise >= 3) out.push(`فوق مستواه المعتاد بـ${nOf(times(Math.min(t.rise, 50)), TIMES)}`);
  if (t.search?.geo.length >= 2) out.push(`ترند ${t.search.geo.length === 2 ? 'بدولتين' : `بـ${t.search.geo.length} دول`}`);
  if (t.meme >= 0.7) out.push(`${KIND_AR[t.kind]}: نوع بتطلع عليه عملات ميم كتير`);
  else if (t.meme < 0.35) out.push(`${KIND_AR[t.kind]}: نوع قليل ما بيصير عملة`);
  if (t.heat.dir === 'down') out.push('الاهتمام فيه عم ينزل');
  return out.slice(0, 4);
}

// The coins launched on a story in the last six hours, oldest first.
export function launchesOn(alias, recent, now, C = TREND) {
  return (recent || []).filter((k) => now - k.at <= C.freshMs && namedAfter(k, alias)).sort((a, b) => a.at - b.at);
}
export const coinStatus = (n) => (n === 0 ? 'none' : n <= 3 ? 'first' : n <= 10 ? 'some' : 'crowded');

// The early-signal board. `recent` holds the launchKey of every coin launched
// lately, `older` the coins of a story's name already trading (from a search).
export function earlySignals({ hot = [], items = [], state, now, forecaster, recent = [], older = new Map(), listening = false, limit = 20, C = TREND }) {
  const known = warm(state, C);
  const dropped = {};
  const list = [];
  // One word shared by two headlines is not a story: on its own a word needs a
  // trend list to name it, or three sources, and never an ordinary word. Taken out
  // before the words are joined, or it would name the story it was found in.
  const thin = (h) => !h.term.includes(' ') && (isPlain(h) || (h.sources.length < 3 && !h.solo));
  const fit = hot.filter((h) => h.crypto || !thin(h));
  const lost = hot.filter((h) => !h.crypto && thin(h) && !fit.some((k) => within(h.term, k.term))).length;
  if (lost) dropped.thin = lost;
  for (const raw of clusterTopics(fit, items)) {
    if (raw.crypto) continue;
    // "Dog" is a whole shelf of coins, not a story still waiting for its first.
    if (raw.term.split(' ').every((w) => CRYPTO_GENERIC.has(w))) { dropped.generic = (dropped.generic || 0) + 1; continue; }
    const kind = kindOf(raw.term, raw.titles);
    if (DROP_KINDS.has(kind)) { dropped[kind] = (dropped[kind] || 0) + 1; continue; }
    const t = { ...raw, kind, known, search: searchOf(raw, state) };
    t.heat = heatOf(t, state, now, C);
    t.meme = memeability(t);
    t.q = clamp(0.55 * t.meme + 0.3 * (t.heat.score / 100) + 0.15 * Math.min(1, (t.sources.length - 1) / 3), 0, 1);
    const on = launchesOn(t.alias, recent, now, C);
    const coins = { n: on.length, status: coinStatus(on.length), first: on.slice(0, 3).map((k) => ({ mint: k.mint, sym: k.sym, at: k.at })) };
    if (known && listening && !on.length) forecaster?.note(t, now);
    const p = coins.status === 'none' ? forecaster?.predict(t.q) || null : null;
    const confidence = forecastConfidence({ n: p?.n ?? 0, sources: t.sources.length, known, listening, search: Boolean(t.search) });
    const old = older.get(t.term) || null;
    let score = 100 * (0.35 * (t.heat.score / 100) + 0.35 * (p ? p.h24 : 1) + 0.3 * t.meme);
    score *= { none: 1, first: 0.92, some: 0.7, crowded: 0.45 }[coins.status];
    if (old?.length) score *= 0.85;
    if (t.heat.dir === 'down') score *= 0.75;
    score = Math.round(clamp(score, 0, 100));
    const early = coins.status === 'none' || coins.status === 'first';
    list.push({
      term: t.term,
      name: t.listed || displayName(t.term, t.titles),
      alias: t.alias.slice(0, 6),
      kind,
      kindAr: KIND_AR[kind],
      heat: t.heat,
      rise: t.rise,
      sources: t.sources,
      search: t.search,
      first: t.first,
      coins,
      older: old,
      meme: Math.round(t.meme * 100),
      p: p && { h1: Math.round(p.h1 * 100), h6: Math.round(p.h6 * 100), h24: Math.round(p.h24 * 100) },
      confidence,
      score,
      level: early && score >= 58 && confidence.level !== 'low' && t.heat.dir !== 'down' ? 'strong' : early && score >= 40 ? 'watch' : 'weak',
      why: reasons(t),
      tickers: tickersOf(t.term),
      sample: t.sample,
    });
  }
  const order = { strong: 0, watch: 1, weak: 2 };
  list.sort((a, b) => order[a.level] - order[b.level] || b.score - a.score);
  return { list: list.slice(0, limit), dropped, known };
}
