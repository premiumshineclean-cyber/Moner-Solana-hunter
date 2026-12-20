// Number and time formatting. Western digits everywhere; numbers render
// left-to-right inside the Arabic layout (see .num in app.css).

const SUB = '₀₁₂₃₄₅₆₇₈₉';
const sub = (n) => String(n).split('').map((d) => SUB[Number(d)]).join('');

export function price(x) {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x);
  if (a >= 1000) return x.toLocaleString('en-US', { maximumFractionDigits: a >= 10000 ? 0 : 1 });
  if (a >= 1) return x.toLocaleString('en-US', { maximumFractionDigits: 4 });
  if (a === 0) return '0';
  const zeros = Math.ceil(-Math.log10(a)) - 1; // zeros right after the decimal point
  if (zeros >= 4) {
    const digits = Math.round(a * 10 ** (zeros + 4)).toString().slice(0, 4).replace(/0+$/, '');
    return `${x < 0 ? '-' : ''}0.0${sub(zeros)}${digits || '0'}`;
  }
  return x.toPrecision(4).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

export function usd(x) {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x);
  if (a >= 1e9) return `${(x / 1e9).toFixed(2)}B$`;
  if (a >= 1e6) return `${(x / 1e6).toFixed(2)}M$`;
  if (a >= 1e3) return `${(x / 1e3).toFixed(1)}K$`;
  return `${x.toFixed(2)}$`;
}

export function money(x) {
  if (!Number.isFinite(x)) return '—';
  return `${x.toLocaleString('en-US', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 })}$`;
}

export function pct(x, digits = 1, signed = true) {
  if (!Number.isFinite(x)) return '—';
  const s = x.toFixed(digits);
  return `${signed && x > 0 ? '+' : ''}${s}%`;
}

export function r(x, digits = 2) {
  if (!Number.isFinite(x)) return '—';
  return `${x > 0 ? '+' : ''}${x.toFixed(digits)}R`;
}

export function lev(x) {
  return Number.isFinite(x) ? `${Math.round(x)}×` : '—';
}

// Arabic counted nouns: 1, 2, 3-10, 11+.
function counted(n, [one, two, few, many]) {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${n} ${few}`;
  return `${n} ${many}`;
}
// Arabic counted nouns: 1, 2, 3-10 (plural) and 11+ (singular).
export const TRADES = ['صفقة واحدة', 'صفقتين', 'صفقات', 'صفقة'];
export const COINS = ['عملة واحدة', 'عملتين', 'عملات', 'عملة'];
export const MARKETS = ['سوق واحد', 'سوقين', 'أسواق', 'سوق'];
export const count = (n, forms) => counted(n, forms);

const MIN = ['دقيقة', 'دقيقتين', 'دقائق', 'دقيقة'];
const HOUR = ['ساعة', 'ساعتين', 'ساعات', 'ساعة'];
const DAY = ['يوم', 'يومين', 'أيام', 'يوماً'];

export function duration(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'أقل من دقيقة';
  if (m < 60) return counted(m, MIN);
  const h = Math.round(m / 60);
  if (h < 48) return counted(h, HOUR);
  return counted(Math.round(h / 24), DAY);
}

export function ago(ts, now = Date.now()) {
  if (!Number.isFinite(ts)) return '—';
  const d = now - ts;
  if (d < 45000) return 'الآن';
  return `قبل ${duration(d)}`;
}

const timeFmt = new Intl.DateTimeFormat('ar-u-nu-latn', { hour: '2-digit', minute: '2-digit', hour12: false });
const dayFmt = new Intl.DateTimeFormat('ar-u-nu-latn', { day: 'numeric', month: 'short' });
export const clock = (ts) => (Number.isFinite(ts) ? timeFmt.format(new Date(ts)) : '—');
export const day = (ts) => (Number.isFinite(ts) ? dayFmt.format(new Date(ts)) : '—');

export const SIDE_AR = { long: 'شراء (لونغ)', short: 'بيع (شورت)' };
export const QUALITY_AR = { strong: 'قوي', medium: 'متوسط', weak: 'ضعيف' };
export const STATUS_AR = { valid: 'صالحة الآن', missed: 'فاتت — لا تطاردها', stopped: 'ضربت الوقف', target: 'حققت الهدف' };
export const REASON_AR = { sl: 'الوقف', tp: 'الهدف', time: 'انتهى الوقت' };
export const TREND_AR = { 1: 'صاعد', '-1': 'هابط', 0: 'محايد' };
