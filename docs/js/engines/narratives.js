// World trends for the launch hunt. Meme coins are named after whatever the
// world is talking about, so the server reads public trend feeds (Google
// Trends, Google News, Bluesky, Mastodon, Reddit, Hacker News, Wikipedia's most
// read, CoinGecko and DexScreener trending) every few minutes and keeps, for every word and
// two-word phrase, how much it is in the feeds now against its usual level.
// A phrase that is suddenly everywhere is hot; a launch named after a hot
// phrase gets a score boost and, if it is among the first few, an alert. Hot
// phrases with no coin yet are the "before launch" list.
//
// Pure functions: the server fetches, these parse and count.
import { normKey } from './radar.js';

export const SRC_AR = {
  gtrends: 'ترند جوجل',
  gnews: 'أخبار جوجل',
  reddit: 'ريديت',
  bsky: 'بلوسكاي',
  masto: 'ماستودون',
  kym: 'Know Your Meme',
  hn: 'Hacker News',
  wiki: 'الأكثر قراءة بويكيبيديا',
  coingecko: 'الرائج بـ CoinGecko',
  dexmetas: 'سرديات DexScreener',
};

const SRC_W = { gtrends: 3, gnews: 1.5, reddit: 1, bsky: 2, masto: 1.2, kym: 2, hn: 1, wiki: 2, coingecko: 2, dexmetas: 2 };
// Feeds that are themselves a list of what is trending, not a page of posts.
const TREND_FEEDS = new Set(['gtrends', 'bsky', 'kym', 'coingecko', 'dexmetas']);
// The ones that name a story: a word one of them lists by itself is a story.
const NAMING_FEEDS = new Set(['gtrends', 'bsky', 'kym']);

export const TREND = {
  alpha: 1 / 144,        // baseline follows about a day of 10-minute ticks
  warmTicks: 12,         // two hours of ticks before rising means anything
  srcWindowMs: 6 * 3600_000,
  freshMs: 6 * 3600_000,
  keepTerms: 15000,
  keepSeen: 4000,
  firstLaunches: 3,      // alert for the first three coins on a phrase
  histTerms: 80,         // terms whose heat is remembered tick by tick
  histPoints: 36,        // six hours of ten-minute ticks
  searchKeepMs: 48 * 3600_000,
};

export const STOP = new Set(`a an the and or but if then than so of to in on at by for from with without into onto over under about after before
again against all also am are as be been being both can could did do does doing down during each few further had has have having he her here
hers him his how i is it its itself just me more most my no nor not now off once only other our ours out own same she should some such that
their theirs them they this those through too until up very was we were what when where which while who whom why will would you your yours
says said say new news live update updates video videos watch photos photo report reports latest breaking today yesterday tomorrow week weeks
year years day days month months time times first last next one two three four five six seven eight nine ten more most many much people man
woman men women world amid could make makes made get gets got take takes took back like look looks know knows see sees use uses used want wants
way ways may might must still even ever every need needs show shows shown via per vs inc ltd co com www http https html reddit post posts thread
comment comments discussion question help anyone does dont doesnt didnt cant wont isnt arent im ive youre thats theres whats lets just really
best top good bad big small high low old young long short free full part another around while near since among across along behind beyond
official officials government state states city country countries company companies group groups team teams game games season seasons
play plays player players win wins won lose loses lost match final finals league cup home away early late open close set sets end ends
how-to guide review reviews deal deals sale sales price prices market markets stock stocks share shares percent million billion trillion`.split(/\s+/));

// Words every second launch is named with: not a trend, whatever the feeds say.
export const CRYPTO_GENERIC = new Set('coin coins token tokens pump pumps moon sol solana crypto meme memes inu cat cats dog dogs pepe frog based chad degen gm wagmi lfg bonk elon doge shib baby mini super mega the official real'.split(' '));

export function normPhrase(s) {
  return typeof s === 'string'
    ? s.toLowerCase().normalize('NFKC').replace(/[\u2019']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ')
    : '';
}

// Everyday headline words: in the news every day, never what a coin is named
// after on their own ("killing", "series", "launch"). A two-word phrase needs
// at least one word that is not here.
export const COMMON = new Set(`kill kills killed killing killer dies died death deaths dead dying shooting shootings shooter shot shots attack attacks
attacked war wars crash crashes crashed fire fires storm storms police court courts judge judges trial trials election elections vote votes voters
voting president presidents minister ministers prime leader leaders party parties bill bills law laws ban bans banned talks peace protest protests
protesters strike strikes record records star stars fans fan film films movie movies music song songs album albums tour tours series episode
episodes trailer release released releases launch launched launches launching version versions app apps phone phones internet online social
media data security privacy secret secrets source sources future past history story stories life lives love family families kids child children
school schools student students college university health doctor doctors hospital hospitals cancer study studies research science scientists
space earth water food money tax taxes bank banks jobs job work workers worker union energy oil gas climate weather heat cold snow rain flood
floods rare bear bears bull bulls athletic athletics boss bosses chief director ceo founder owner king queen royal army military troops soldiers
navy force forces plane planes flight flights airport train trains car cars road roads bridge building buildings house houses office case cases
charges charged arrest arrested arrests prison jail crime crimes murder murders victim victims suspect suspects missing found search rescue
emergency disaster quake earthquake hurricane tornado wildfire border borders migrants immigration refugee refugees budget economy economic
inflation rates rate interest debt trade tariffs tariff plan plans planned policy policies reform warns warning warnings calls called tells told
asks asked claims claim denies denied faces facing hits hit slams blasts reveals revealed announces announced confirms confirmed begins began
start starts started ended returns return worst least major minor real true false fake paid public private local national international global
nation nations region area areas north south east west central western eastern northern southern american americans british european russian
chinese indian african tech technology model models chip chips software hardware computer computers code cloud network networks device devices
system systems platform platforms service services users user account accounts feature features tool tools site sites page pages email image
images gaming stream streaming android ios windows iphone ipad browser sport sports football soccer basketball baseball tennis golf cricket rugby
hockey boxing racing race races club clubs coach coaches manager goal goals points point title titles champion champions championship tournament
olympics olympic medal medals transfer transfers injury injuries squad stadium premier division united sporting actor actress actors singer
rapper band concert festival awards award oscar oscars grammy grammys emmy emmys premiere cast drama comedy horror romance anime manga character
characters amazing incredible huge massive tiny strange weird funny viral trending popular famous iconic legendary historic shocking stunning
dramatic tragic terrible horrible beautiful exclusive special classic modern ancient older younger little great better worse right wrong left
hard easy simple common unique different same other each several multiple single double triple tonight morning evening night weekend decade
century hour hours minute minutes moment moments era hundred thousand dozen thing things stuff person persons guy guys girl girls boy boys lady
ladies kid mom dad mother father son daughter brother sister wife husband friend friends member members community communities business businesses
industry brand brands store stores shop shops product products cost costs delay delays delayed speak speaks spoke speech visit visits
visited meet meets met meeting goes going gone comes coming came give gives gave given find finds keep keeps kept hold holds held leave leaves
join joins joined sign signs signed move moves moved closes closed pay pays buy buys bought sell sells sold drop drops dropped rise rises rising
rose fall falls fell jump jumps surge surges soars plunge plunges slides tumbles rally rallies beat beats tops lead leads led try tries tried
fail fails failed save saves saved send sends sent put puts run runs ran explain explains explained admit admits admitted slammed praise
praised mocked spark sparks sparked fuel fuels fueled break breaks broke broken hits killed wounded injured rescued expected expects expect
reportedly allegedly officially finally again ahead mission missions hearing hearings outlook legend legends appeal appeals disease
diseases forecast forecasts review reviews preview previews update
overnight midnight afternoon nearly almost already soon later instead rather quite sometimes often always never maybe perhaps together apart
inside outside above below despite unless whether although however therefore plus minus roughly approximately mostly mainly partly usually
generally especially particularly certainly recently currently formerly previously potentially suddenly directly exactly entirely completely
quickly slowly possible impossible likely unlikely certain uncertain clear unclear ready available unavailable current former recent previous
potential serious severe strong stronger weak weaker heavy light deep wide sudden direct exact entire whole complete various total average
access export exports import imports replace replaces replaced replacement operation operations operate cyber detect detects detected detector
detectors block blocks blocked blocking resign resigns resigned resignation donate donates donated donation donations pledge pledges pledged
propose proposes proposed proposal proposals allow allows allowed approve approves approved approval reject rejects rejected rejection restrict
restricts restricted restriction restrictions remove removes removed removal add adds added offer offers offered accept accepts accepted agree
agrees agreed agreement agreements argue argues argued debate debates criticize criticizes criticized criticism respond responds responded
response responses react reacts reacted reaction reactions consider considers considered decide decides decided decision decisions seek seeks
sought urge urges urged push pushes pushed pull pulls pulled raise raises raised cut cuts increase increases increased decrease decreases
decreased grow grows grew growth shrink expand expands expanded expansion build builds built create creates created creation develop develops
developed development change changes changed turn turns turned opens opened opening restore restores restored fix fixes fixed repair repairs
test tests tested testing measure measures program programs programme project projects process processes effort efforts issue issues problem
problems solution solutions result results effect effects impact impacts cause causes caused reason reasons answer answers idea ideas example
examples number numbers amount amounts level levels rank ranks ranked ranking rankings quarter majority minority option options choice choices
chance chances risk risks threat threats danger concern concerns fear fears hope hopes outrage backlash controversy dispute disputes feud clash
clashes tension tensions pressure crisis scandal anger angry sideline headquarters staff employee employees customer customers client clients
consumer consumers citizen citizens resident residents population audience audiences visitor visitors passenger passengers interview interviews
statement statements announcement announcements conference event events ceremony anniversary document documents seat seats term terms district
districts province provinces illegal legal criminal criminals civil federal regional rural urban domestic foreign overseas unauthorised
unauthorized safety secure secured alignment misalignment refund refunds closure closures
status server servers purchase purchases prize prizes payment payments payout date dates funding fund funds funded
self pension benefit benefits apply deadline quote quotes`.split(/\s+/));

// A first name alone is noise ("ben", "pedro"); the full name is the trend.
export const FIRST_NAMES = new Set(`john robert michael david james william richard joseph thomas charles chris christopher daniel matthew anthony mark
donald paul steven steve andrew kevin brian george edward ronald timothy tim jason jeffrey ryan jacob gary nicholas nick eric jonathan stephen larry
justin scott brandon benjamin ben samuel sam frank gregory raymond alexander alex patrick jack dennis jerry tyler aaron jose adam henry nathan
douglas zachary peter kyle walter ethan jeremy harold keith christian roger noah gerald carl terry sean austin arthur lawrence jesse dylan bryan
joe jordan billy bruce albert willie gabriel logan alan juan wayne roy ralph randy eugene vincent russell louis bobby philip johnny mary
patricia jennifer linda elizabeth barbara susan jessica sarah karen nancy lisa betty margaret sandra ashley kimberly emily donna michelle
dorothy carol amanda melissa deborah stephanie rebecca sharon laura cynthia kathleen amy shirley angela helen anna brenda pamela nicole emma
samantha katherine christine rachel catherine carolyn janet ruth maria heather diane virginia julie joyce victoria olivia kelly christina lauren
joan evelyn judith megan andrea hannah martha jacqueline frances gloria ann teresa kathryn sara janice jean alice madison julia judy grace denise
amber marilyn danielle theresa sophia marie diana natalie isabella charlotte rose alexis kayla pedro carlos luis miguel antonio manuel francisco
javier diego jorge alejandro fernando ricardo mohamed mohammed muhammad ahmed ali omar hassan hussein ivan sergei vladimir dmitry andrei
pierre jean luca marco giovanni hans karl lars erik charlie mike dave jim jimmy tom tommy bob rob danny matt tony andy jeff greg joey josh jake
luke max sophie kate katie liz beth jen jenny meg molly lucy ella mia zoe chloe`.split(/\s+/));

// Names that are in the news every day and say nothing alone: who published
// it, where, when, and which team played.
const PUBLISHERS = `bbc cnn reuters nyt nytimes guardian msnbc nbc cbs npr pbs forbes bloomberg politico axios verge techcrunch wired espn yahoo
buzzfeed newsweek telegraph independent mirror dailymail tmz variety billboard ign cnet engadget gizmodo mashable aljazeera substack youtube
facebook instagram tiktok twitter linkedin whatsapp telegram discord twitch netflix hulu disney spotify wikipedia google microsoft amazon apple
newsmax breitbart sky itv channel4 ap afp cnbc marketwatch barrons fortune insider vox slate salon atlantic economist
costco walmart target kroger aldi lidl tesco asda sainsburys ikea starbucks mcdonalds wendys kfc subway chipotle dominos walgreens cvs publix
lowes nike adidas paypal venmo zelle fedex usps irs medicare`;
const PLACES = `italian french german spanish japanese korean mexican canadian australian irish scottish welsh dutch swiss swedish polish
ukrainian turkish iranian israeli palestinian arab brazilian usa america britain england scotland wales ireland london manchester liverpool birmingham leeds paris france germany berlin munich
italy rome milan spain madrid barcelona portugal lisbon netherlands amsterdam belgium brussels switzerland geneva austria vienna poland warsaw
ukraine kyiv russia moscow belarus romania bulgaria greece athens turkey istanbul ankara sweden norway denmark finland iceland israel gaza
palestine lebanon beirut syria damascus iraq baghdad iran tehran yemen saudi arabia qatar doha dubai emirates kuwait jordan egypt cairo libya
tunisia algeria morocco sudan nigeria lagos kenya nairobi ethiopia ghana congo somalia uganda zimbabwe china beijing shanghai taiwan taipei
hong kong japan tokyo korea seoul pyongyang india delhi mumbai pakistan islamabad lahore bangladesh dhaka lanka nepal afghanistan kabul
thailand bangkok vietnam hanoi malaysia singapore indonesia jakarta philippines manila australia sydney melbourne brisbane perth zealand
auckland canada toronto vancouver montreal ottawa alberta ontario quebec mexico cuba havana haiti jamaica venezuela caracas colombia bogota
ecuador peru lima chile santiago argentina brazil paulo alabama alaska arizona arkansas california colorado connecticut delaware florida
hawaii idaho illinois indiana iowa kansas kentucky louisiana maine maryland massachusetts michigan minnesota mississippi missouri montana
nebraska nevada hampshire jersey york carolina dakota ohio oklahoma oregon pennsylvania rhode tennessee texas utah vermont virginia washington
wisconsin wyoming chicago houston phoenix philadelphia dallas austin seattle denver boston detroit nashville portland vegas memphis louisville
baltimore milwaukee albuquerque tucson fresno sacramento atlanta miami oakland minneapolis tulsa tampa orleans cleveland honolulu anaheim
orlando pittsburgh cincinnati angeles francisco diego antonio brooklyn manhattan queens bronx europe asia africa pacific atlantic arctic
antarctica gulf mediterranean caribbean`;
const CALENDAR = `january february march april june july august september october november december monday tuesday wednesday thursday friday
saturday sunday christmas xmas easter thanksgiving halloween hanukkah ramadan eid diwali valentines nye`;
const TEAMS = `cardinals falcons ravens bills panthers bears bengals browns cowboys broncos lions packers texans colts jaguars chiefs raiders
chargers rams dolphins vikings patriots saints giants jets eagles steelers 49ers niners seahawks buccaneers bucs titans commanders hawks celtics
nets hornets bulls cavaliers cavs mavericks mavs nuggets pistons warriors rockets pacers clippers lakers grizzlies heat bucks timberwolves
wolves pelicans knicks thunder magic sixers 76ers suns blazers spurs raptors jazz wizards diamondbacks braves orioles cubs reds guardians rockies
tigers astros royals angels dodgers marlins brewers twins mets yankees athletics phillies pirates padres mariners rays rangers bluejays nationals
bruins sabres flames hurricanes blackhawks avalanche oilers kraken wild canadiens predators devils islanders senators flyers penguins sharks blues
lightning leafs canucks knights capitals arsenal chelsea tottenham everton villa newcastle fulham brentford wolverhampton bournemouth
sunderland burnley benfica porto juventus napoli inter roma lazio atalanta bayern dortmund leverkusen leipzig psg marseille lyon ajax feyenoord
psv celtic sevilla villarreal betis valencia bilbao sociedad galatasaray fenerbahce besiktas flamengo palmeiras corinthians hilal nassr ittihad`;
export const TEAM_NAMES = new Set(TEAMS.split(/\s+/).filter(Boolean));
export const CALENDAR_WORDS = new Set(CALENDAR.split(/\s+/).filter(Boolean));
export const NAMES_ALONE = new Set(`${PUBLISHERS} ${PLACES} ${CALENDAR} ${TEAMS}`.split(/\s+/).filter(Boolean));

// Searches people make every day for a fact, not a story: a fixture, a score, a
// draw, a forecast, a puzzle, a listing, a share price.
const QUERY = new Set(`vs v versus fixture fixtures score scores standings schedule lineup lineups roster kickoff playoff playoffs odds
prediction predictions fantasy betting weather forecast radar temperature snowfall lottery lotto powerball millions euromillions jackpot numbers
wordle quordle strands connections crossword sudoku horoscope horoscopes hints answers stock stocks shares earnings premarket futures dividend
nasdaq dow s&p ftse login password tickets ticket showtimes episode episodes recap spoilers finale timetable obituary obituaries coupon
coupons outage nfl nba mlb nhl wnba ncaa ufc wwe mls epl f1 nascar pga lpga atp wta fifa uefa laliga bundesliga ipl odi t20 semifinal
semifinals quarterfinal quarterfinals highlights fc afc cf solstice equinox moonrise sunrise sunset salary networth hours price prices
symptoms alert alerts warning advisory recall near`.split(/\s+/));

const isWord = (w) => w.length >= 3 && /\p{L}/u.test(w) && !STOP.has(w);
const isTerm = (w) => isWord(w) && !COMMON.has(w) && !FIRST_NAMES.has(w) && !NAMES_ALONE.has(w) && !QUERY.has(w);

// How running text writes a word: 1 as a name ("while Glorbo danced"), -1 as an
// ordinary word ("struck overnight"), 0 when the text cannot tell: a title that
// capitalises everything, a search typed in small letters, the first word.
export function wordCase(text, word) {
  const raw = String(text || '').split(/\s+/).filter(Boolean);
  const ws = raw.map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''));
  const small = (w) => /^\p{Ll}/u.test(w);
  const capital = ws.some((w) => /^\p{Lu}/u.test(w));
  const running = ws.some((w) => w.length >= 4 && small(w) && !STOP.has(w) && normPhrase(w) !== word);
  let sum = 0;
  ws.forEach((w, i) => {
    if (normPhrase(w) !== word) return;
    if (small(w)) sum -= capital ? 1 : 0;
    else if (running && i > 0 && !/[.!?:]["'\u201d\u2019)]*$/.test(raw[i - 1])) sum += 1;
  });
  return Math.sign(sum);
}

// A search for a fact rather than a story. Used on whole titles of trend feeds.
export const isQuery = (words) => words.some((w) => QUERY.has(w));

// Distinctive words and two-word phrases of a headline: everyday words and
// first names never stand alone, and a phrase needs one distinctive word.
export function termsOf(title) {
  const words = normPhrase(title).split(' ').filter(Boolean);
  const out = new Set();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (isTerm(w)) out.add(w);
    const nx = words[i + 1];
    if (nx && isWord(w) && isWord(nx) && (isTerm(w) || isTerm(nx))) out.add(`${w} ${nx}`);
  }
  return [...out];
}

// A whole title as one phrase (a search trend, an article, a coin): one to
// four words without anything in brackets, never a fixture, and a single word
// only if it is distinctive.
export function phraseOf(title) {
  const p = normPhrase(String(title || '').replace(/\s*\([^)]*\)/g, ''));
  const words = p.split(' ').filter(Boolean);
  if (!words.length || words.length > 4 || isQuery(words)) return '';
  if (p.length < 3 || STOP.has(p) || (words.length === 1 && !isTerm(p))) return '';
  // A place, a date, a team or a publisher with only everyday words around it
  // ("manchester united", "new york") is no story.
  if (!words.some(isTerm) && words.some((w) => !isWord(w) || NAMES_ALONE.has(w))) return '';
  return p;
}

const NAMED_ANYHOW = new Set(['kym', 'coingecko', 'dexmetas']);

// Every term an item carries, the way updateTrends counts them.
export function itemTerms(it) {
  const terms = new Set(it?.phrase && isQuery(normPhrase(it.title).split(' ')) ? [] : termsOf(it?.title));
  if (it?.phrase) {
    // Everyday words side by side ("export vote") are no story either, unless the
    // list names memes or coins, which are often called just that.
    const p = phraseOf(it.title);
    if (p && (NAMED_ANYHOW.has(it.src) || p.split(' ').some(isTerm))) terms.add(p);
  }
  return terms;
}

// --- feeds ---------------------------------------------------------------------

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeXml(s) {
  // Markup is removed before entities are decoded, so an escaped "<" in a
  // title stays text.
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decodeXml(m[1]) : '';
};

export function parseTraffic(s) {
  const m = String(s || '').replace(/,/g, '').match(/([\d.]+)\s*([kmb])?/i);
  if (!m) return NaN;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] || '').toLowerCase()] || 1;
  return Number(m[1]) * mult;
}

export function parseRss(xml) {
  const items = [];
  const re = /<item[\s>][\s\S]*?<\/item>/gi;
  for (const block of String(xml || '').match(re) || []) {
    const title = tag(block, 'title');
    if (!title) continue;
    const at = Date.parse(tag(block, 'pubDate'));
    const news = [];
    const nre = /<ht:news_item>([\s\S]*?)<\/ht:news_item>/gi;
    let m;
    while ((m = nre.exec(block))) news.push({ title: tag(m[1], 'ht:news_item_title'), url: tag(m[1], 'ht:news_item_url') });
    items.push({ title, link: tag(block, 'link'), at: Number.isFinite(at) ? at : NaN, source: tag(block, 'source'), traffic: parseTraffic(tag(block, 'ht:approx_traffic')), news });
  }
  return items;
}

const safeLink = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u.slice(0, 400) : '');

// `traffic` is the floor Google prints ("200+", "50K+"): how it climbs from one
// reading to the next is the growth of the search.
export function itemsFromGoogleTrends(xml, now, geo = '') {
  return parseRss(xml).map((x) => ({
    src: 'gtrends',
    geo,
    title: x.title,
    url: safeLink(x.news[0]?.url) || '',
    headline: x.news[0]?.title || '',
    traffic: x.traffic,
    at: Number.isFinite(x.at) ? x.at : now,
    w: SRC_W.gtrends + (x.traffic > 0 ? Math.log10(x.traffic) / 2 : 0),
    phrase: true,
  }));
}

export function itemsFromGoogleNews(xml, now) {
  return parseRss(xml).map((x) => {
    let title = x.title;
    if (x.source && title.endsWith(` - ${x.source}`)) title = title.slice(0, -(x.source.length + 3));
    return { src: 'gnews', title, url: safeLink(x.link), at: Number.isFinite(x.at) ? x.at : now, w: SRC_W.gnews };
  });
}

export function itemsFromReddit(json, now) {
  return (json?.data?.children || [])
    .map((c) => c?.data)
    .filter((d) => d && !d.over_18 && typeof d.title === 'string')
    .map((d) => ({
      src: 'reddit',
      title: d.title.slice(0, 300),
      url: typeof d.permalink === 'string' ? `https://www.reddit.com${d.permalink}`.slice(0, 400) : '',
      at: Number.isFinite(d.created_utc) ? d.created_utc * 1000 : now,
      w: SRC_W.reddit + Math.log10(1 + Math.max(0, Number(d.ups) || 0)) / 4,
    }));
}

// Bluesky's own list of trending topics.
export function itemsFromBluesky(json, now) {
  return (json?.trends || json?.topics || [])
    .filter((t) => t && typeof (t.displayName || t.topic) === 'string')
    .slice(0, 30)
    .map((t) => ({
      src: 'bsky',
      title: String(t.displayName || t.topic).slice(0, 80),
      url: typeof t.link === 'string' && t.link.startsWith('/') ? `https://bsky.app${t.link}`.slice(0, 400) : safeLink(t.link),
      headline: typeof t.description === 'string' ? t.description.slice(0, 200) : '',
      at: Number.isFinite(Date.parse(t.startedAt)) ? Date.parse(t.startedAt) : now,
      w: SRC_W.bsky + Math.log10(1 + Math.max(0, Number(t.postCount) || 0)) / 4 + (t.status === 'hot' ? 0.5 : 0),
      phrase: true,
    }));
}

// Know Your Meme's news: a headline there names the meme in quotation marks. An
// apostrophe inside a word ("Trump's", "Don't") opens and closes nothing.
export function itemsFromKym(xml, now) {
  return parseRss(xml).slice(0, 40).map((x) => {
    const quoted = x.title.match(/(?:^|[\s([])["\u201c\u2018']([^"\u201c\u201d]{3,40}?)["\u201d\u2019'](?![\p{L}\p{N}])/u);
    return {
      src: 'kym', title: quoted ? quoted[1] : x.title, headline: x.title, url: safeLink(x.link),
      at: Number.isFinite(x.at) ? x.at : now, w: SRC_W.kym, ...(quoted ? { phrase: true } : {}),
    };
  });
}

// Mastodon's trending hashtags, with how many accounts used each one today.
export function itemsFromMastodon(json, now) {
  return (Array.isArray(json) ? json : [])
    .filter((t) => typeof t?.name === 'string')
    .slice(0, 30)
    .map((t) => ({
      src: 'masto',
      // A hashtag is one word; its capitals, when kept, show where words begin.
      title: t.name.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').slice(0, 80),
      url: safeLink(t.url),
      at: now,
      w: SRC_W.masto + Math.log10(1 + Math.max(0, Number(t.history?.[0]?.accounts) || 0)) / 4,
      phrase: true,
    }));
}

export function itemsFromHN(json, now) {
  return (json?.hits || [])
    .filter((h) => typeof h?.title === 'string')
    .map((h) => ({
      src: 'hn',
      title: h.title.slice(0, 300),
      url: safeLink(h.url) || (h.objectID ? `https://news.ycombinator.com/item?id=${encodeURIComponent(h.objectID)}` : ''),
      at: Number.isFinite(h.created_at_i) ? h.created_at_i * 1000 : now,
      w: SRC_W.hn + Math.log10(1 + Math.max(0, Number(h.points) || 0)) / 4,
    }));
}

const WIKI_SKIP = /^(main page|special:|wikipedia:|portal:|file:|help:|talk:|deaths in|list of|xxx|pornhub|xvideos|xnxx|\d{4}$)/i;
export function itemsFromWiki(json, now) {
  return (json?.mostread?.articles || [])
    .map((a) => ({ title: a?.titles?.normalized || a?.normalizedtitle || '', views: Number(a?.views) || 0, url: a?.content_urls?.desktop?.page }))
    .filter((a) => a.title && !WIKI_SKIP.test(a.title))
    .slice(0, 40)
    .map((a) => ({ src: 'wiki', title: a.title, url: safeLink(a.url), at: now, w: SRC_W.wiki + (a.views > 0 ? Math.log10(a.views) / 5 : 0), phrase: true }));
}

export function itemsFromCoinGecko(json, now) {
  return (json?.coins || [])
    .map((c) => c?.item)
    .filter((i) => i && typeof i.name === 'string')
    .map((i) => ({ src: 'coingecko', title: i.name.slice(0, 80), url: i.id ? `https://www.coingecko.com/en/coins/${encodeURIComponent(i.id)}` : '', at: now, w: SRC_W.coingecko, phrase: true }));
}

export function itemsFromDexMetas(list, now) {
  return (Array.isArray(list) ? list : [])
    .filter((m) => typeof m?.name === 'string')
    .slice(0, 30)
    .map((m) => ({ src: 'dexmetas', title: m.name.slice(0, 80), url: m.slug ? `https://dexscreener.com/metas/${encodeURIComponent(m.slug)}` : '', at: now, w: SRC_W.dexmetas, phrase: true }));
}

// --- counting --------------------------------------------------------------------

export const emptyTrends = () => ({ v: 1, ticks: 0, terms: {}, updatedAt: 0, sources: {} });

// How often a phrase is searched, from the first reading to the last, with the
// countries it trends in.
function noteSearch(st, phrase, it, now) {
  if (!phrase) return;
  st.search ||= {};
  const s = (st.search[phrase] ||= { at0: now, t0: it.traffic, at: now, t: it.traffic, geo: [] });
  // Two countries can print different floors in one tick: the larger one counts.
  s.t = s.at === now ? Math.max(s.t, it.traffic) : it.traffic;
  s.at = now;
  if (it.geo && !s.geo.includes(it.geo)) s.geo.push(it.geo);
}

// The heat of the strongest terms, tick by tick, so that a story still climbing
// can be told from one already cooling.
function remember(st, heat, now, C) {
  st.hist ||= {};
  const top = [...heat].sort((a, b) => b[1].w - a[1].w).slice(0, C.histTerms).map(([t]) => t);
  for (const t of new Set([...top, ...Object.keys(st.hist)])) {
    const h = (st.hist[t] ||= []);
    h.push([now, Math.round((heat.get(t)?.w || 0) * 10) / 10]);
    if (h.length > C.histPoints) h.splice(0, h.length - C.histPoints);
    if (h.every(([, w]) => w === 0) || (h.length >= 6 && h.slice(-6).every(([, w]) => w === 0))) delete st.hist[t];
  }
  for (const [p, s] of Object.entries(st.search || {})) if (now - s.at > C.searchKeepMs) delete st.search[p];
}

// One tick: `items` is everything the feeds hold right now. A term's heat is
// the weight of the items that hold it; its baseline is the slow average of
// that heat, so a word that is in the news every day never looks new.
export function updateTrends(state, items, now, C = TREND) {
  const st = state && state.v === 1 ? state : emptyTrends();
  const heat = new Map();
  const bySrc = {};
  for (const it of items || []) {
    bySrc[it.src] = (bySrc[it.src] || 0) + 1;
    const terms = itemTerms(it);
    if (it.src === 'gtrends' && it.traffic > 0) noteSearch(st, phraseOf(it.title), it, now);
    const named = it.phrase && NAMING_FEEDS.has(it.src) ? phraseOf(it.title) : '';
    for (const t of terms) {
      const h = heat.get(t) || { w: 0, srcs: new Set(), sample: null, cs: 0, solo: false };
      if (!t.includes(' ')) h.cs += wordCase(it.title, t) + wordCase(it.headline, t);
      if (named === t) h.solo = true;
      h.w += it.w || 1;
      h.srcs.add(it.src);
      if (!h.sample || (it.w || 1) > h.sample.w) h.sample = { title: it.headline || it.title, url: it.url, src: it.src, w: it.w || 1 };
      heat.set(t, h);
    }
  }
  st.ticks += 1;
  st.updatedAt = now;
  st.sources = Object.fromEntries(Object.entries(bySrc).map(([k, n]) => [k, { n, at: now }]));
  for (const [t, rec] of Object.entries(st.terms)) {
    const h = heat.get(t);
    rec.heat = h ? h.w : 0;
    rec.rise = rec.heat / (rec.ema + 1);
    rec.ema += C.alpha * (rec.heat - rec.ema);
  }
  for (const [t, h] of heat) {
    const rec = (st.terms[t] ||= { first: now, ema: C.alpha * h.w, heat: h.w, rise: h.w, srcs: {}, sample: null, last: now });
    rec.last = now;
    for (const s of h.srcs) rec.srcs[s] = now;
    // Written as a name (above 0) or as an ordinary word (below), fading over hours.
    if (h.cs || rec.cs) rec.cs = Math.round(((rec.cs || 0) * 0.9 + h.cs) * 100) / 100;
    if (h.solo) rec.solo = now;
    rec.sample = { title: h.sample.title.slice(0, 200), url: h.sample.url, src: h.sample.src };
  }
  remember(st, heat, now, C);
  const names = Object.keys(st.terms);
  if (names.length > C.keepTerms) {
    names.sort((a, b) => (st.terms[a].last - st.terms[b].last) || (st.terms[a].ema - st.terms[b].ema));
    for (const t of names.slice(0, names.length - C.keepTerms)) delete st.terms[t];
  }
  return st;
}

const diversity = (rec, now, C) => Object.values(rec.srcs).filter((at) => now - at <= C.srcWindowMs).length;

// The hot phrases now, strongest first. Until two hours of ticks have set
// each term's usual level, only the trend feeds count: a word merely present
// in the news cannot be told from one that is rising. `dedupe` hides a word
// already shown in a phrase; matching launches needs the words too.
export function hotTerms(state, now, { limit = 30, dedupe = true, C = TREND } = {}) {
  if (!state?.terms) return [];
  const isWarm = warm(state, C);
  const out = [];
  for (const [term, r] of Object.entries(state.terms)) {
    if (!(r.heat > 0)) continue;
    const div = diversity(r, now, C);
    const srcsNow = Object.keys(r.srcs).filter((s) => r.srcs[s] === r.last && r.last === state.updatedAt);
    const trendFeed = srcsNow.some((s) => TREND_FEEDS.has(s));
    const rising = isWarm && r.heat >= 3 && div >= 2 && r.rise >= 2;
    if (!rising && !trendFeed) continue;
    const ageMs = now - r.first;
    const novelty = ageMs <= C.freshMs ? 1 : ageMs <= 4 * C.freshMs ? 0.7 : 0.4;
    const sources = Object.keys(r.srcs).filter((s) => now - r.srcs[s] <= C.srcWindowMs);
    out.push({
      term,
      key: term.replace(/ /g, ''),
      heat: r.heat,
      rise: r.rise,
      sources,
      // CoinGecko and DexScreener trends are coins and coin categories already
      // trading: shown as crypto narratives, never a reason to buy a namesake.
      crypto: sources.every((s) => s === 'coingecko' || s === 'dexmetas'),
      first: r.first,
      fresh: ageMs <= C.freshMs,
      // Named by itself on a trend list, or only ever written as an ordinary word.
      solo: now - (r.solo || 0) <= C.srcWindowMs,
      plain: !term.includes(' ') && r.cs < 0 && !(now - (r.solo || 0) <= C.srcWindowMs),
      sample: r.sample,
      rank: r.heat * Math.min(r.rise, 10) * (1 + 0.5 * (div - 1)) * novelty,
    });
  }
  // A single word inside a two-word phrase about as hot repeats it: keep the phrase.
  out.sort((a, b) => b.rank - a.rank || b.term.length - a.term.length);
  if (!dedupe) return out.slice(0, limit);
  const phrases = out.filter((h) => h.term.includes(' '));
  return out
    .filter((h) => h.term.includes(' ') || !phrases.some((k) => k.term.split(' ').includes(h.term) && k.rank >= h.rank * 0.8))
    .slice(0, limit);
}

export const warm = (state, C = TREND) => (state?.ticks || 0) >= C.warmTicks;

// --- launches ----------------------------------------------------------------------

export function launchKey(l, at) {
  const name = normPhrase(l?.name);
  return { at, mint: l?.mint, sym: normKey(l?.symbol), name: name.replace(/ /g, ''), words: name.split(' ').filter((w) => w.length >= 3) };
}

// How a launch's name meets a phrase: 'strong' when its ticker or whole name is
// the phrase, 'word' when the phrase is one of its words or inside its name.
export function nameMatch(k, hot) {
  if (!k || !hot?.key || hot.key.length < 3) return null;
  if (CRYPTO_GENERIC.has(hot.key)) return null;
  if (k.sym === hot.key || k.name === hot.key) return 'strong';
  if (hot.term.includes(' ')) return k.name.includes(hot.key) ? 'word' : null;
  if (hot.key.length >= 4 && k.words.includes(hot.term)) return 'word';
  if (hot.key.length >= 5 && k.name.includes(hot.key)) return 'word';
  return null;
}

export function countLaunches(hot, recent, now, C = TREND) {
  let n = 0;
  for (const k of recent || []) if (now - k.at <= C.freshMs && nameMatch(k, hot)) n += 1;
  return n;
}

// The trend a launch rides, with the score boost it earns: up to 8 points,
// less for an old phrase and less again when many coins already ride it.
export function matchLaunch(l, hot, recent, now, C = TREND) {
  const k = launchKey(l, now);
  let best = null;
  for (const h of hot || []) {
    // `grim`: a death or a disaster (engines/early.js) is not a trend to ride.
    if (h.crypto || h.grim) continue;
    const m = nameMatch(k, h);
    if (!m) continue;
    const others = countLaunches(h, recent, now, C);
    const novelty = h.fresh ? 1 : (now - h.first) <= 4 * C.freshMs ? 0.7 : 0.4;
    const boost = Math.round((m === 'strong' ? 8 : 5) * novelty / (1 + others / 5));
    if (!best || boost > best.boost) {
      best = { term: h.term, strength: m, boost: Math.max(0, Math.min(8, boost)), sources: h.sources, sourceAr: h.sources.map((s) => SRC_AR[s] || s).join('، '), sample: h.sample, rank: others + 1 };
    }
  }
  return best;
}

// The hot story an existing coin's name rides, if any. The strongest match wins;
// how many others ride it matters for a new launch, not for a coin already trading.
export function trendOf(coin, hot, now, C = TREND) {
  return matchLaunch({ mint: coin?.mint, name: coin?.name, symbol: coin?.symbol }, hot, [], now, C);
}

// Hot phrases and the coins already riding them, for the "before launch" page.
export function prelaunch(hot, recent, now, C = TREND) {
  return (hot || []).filter((h) => !h.crypto).map((h) => ({ ...h, launches: countLaunches(h, recent, now, C), whyAr: h.sources.map((s) => SRC_AR[s] || s).join('، ') }));
}
