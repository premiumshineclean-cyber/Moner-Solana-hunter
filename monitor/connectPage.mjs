// The page where the server is given its Telegram bot (connect.mjs). It loads
// nothing from anywhere: its one style and one script are the only ones its
// policy allows. The token is hidden while it is typed, since people send
// screenshots of what they are stuck on.
import { createHash } from 'node:crypto';

const STYLE = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #0e1726; color: #eaf0f8; font: 17px/1.75 system-ui, -apple-system, 'Segoe UI', sans-serif; }
main { max-width: 34rem; margin: 0 auto; padding: 2rem 1.25rem 3rem; }
h1 { font-size: 1.6rem; line-height: 1.35; margin: 0 0 .5rem; }
p { margin: 0 0 1rem; }
ol { margin: 1.25rem 0; padding-inline-start: 1.5rem; }
li { margin-bottom: .75rem; }
a { color: #b9a8ff; }
label { display: block; font-weight: 600; margin-bottom: .5rem; }
code { direction: ltr; unicode-bidi: isolate; background: #1c2d4b; border-radius: 6px; padding: .1em .4em; }
textarea { width: 100%; min-height: 5.5rem; padding: .75rem; border: 1px solid #93a6c2; border-radius: 12px; background: #15223a; color: inherit; font: 16px/1.5 ui-monospace, Menlo, monospace; -webkit-text-security: disc; resize: vertical; }
.go { display: block; width: 100%; min-height: 52px; margin-top: 1rem; padding: .75rem 1rem; border: 0; border-radius: 12px; background: #b9a8ff; color: #0e1726; font: inherit; font-weight: 600; text-align: center; text-decoration: none; }
.go:disabled { background: #2b3d5c; color: #c4d0e2; }
:focus-visible { outline: 3px solid #f4b84a; outline-offset: 2px; }
#msg { min-height: 1.75em; margin: .75rem 0 0; }
#msg.ok { color: #3cd4a0; }
#msg.bad { color: #ff7385; }
.fine { color: #93a6c2; font-size: .92rem; margin-top: 1.25rem; }
[hidden] { display: none; }
`;

const SCRIPT = `
const $ = (id) => document.getElementById(id);
const code = location.hash.slice(1);
const TOKEN = /\\d{6,12}:[\\w-]{30,60}(?![\\w-])/;
const WHY = {
  code: 'هالرابط قديم أو ناقص. افتح آخر رابط وصلك كامل.',
  format: 'ما لقيت توكن باللي لصقته. انسخ رسالة @BotFather كلها والصقها.',
  refused: 'تيليجرام رفض التوكن. انسخه مرة تانية من @BotFather.',
  telegram: 'تيليجرام ما ردّ. استنى شوي وجرّب كمان مرة.',
  connected: 'البوت مشبوك أصلاً، ما في شي تعمله.',
  busy: 'لحظة، عم نفحص التوكن.',
};
const say = (text, kind) => { $('msg').textContent = text; $('msg').className = kind || ''; };
const ready = () => Boolean(code) && TOKEN.test($('token').value);
if (!code) say(WHY.code, 'bad');
$('token').addEventListener('input', () => {
  $('go').disabled = !ready();
  if (!code) return;
  if (ready()) say('التوكن شكله صحيح ✓ اكبس الزر.', 'ok');
  else say($('token').value.trim() ? WHY.format : '', 'bad');
});
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!ready()) return;
  $('go').disabled = true;
  say('عم نفحصه مع تيليجرام…');
  let out = null;
  try {
    const res = await fetch('/connect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, token: $('token').value }) });
    out = await res.json();
  } catch { /* said below */ }
  if (out && out.bot) {
    $('token').value = '';
    $('ask').hidden = true;
    $('open').href = 'https://t.me/' + out.bot;
    $('open').textContent = 'افتح @' + out.bot;
    $('done').hidden = false;
    $('open').focus();
    return;
  }
  say((out && WHY[out.error]) || 'ما وصلنا للسيرفر. تأكد من الإنترنت وجرّب كمان مرة.', 'bad');
  $('go').disabled = !ready();
});
`;

const hash = (s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;

export const PAGE_HEADERS = {
  'Content-Security-Policy': `default-src 'none'; style-src ${hash(STYLE)}; script-src ${hash(SCRIPT)}; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
  'X-Frame-Options': 'DENY',
};

const shell = (body) => `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>شبك بوت تيليجرام</title>
<style>${STYLE}</style>
</head>
<body><main>${body}</main></body>
</html>
`;

export function connectPage(open) {
  if (!open) return shell('<h1>البوت مشبوك</h1><p>هالسيرفر إله بوت تيليجرام، وما في شي تعمله هون.</p>');
  return shell(`
<section id="ask">
  <h1>اشبك بوت تيليجرام</h1>
  <p>خطوتين، وبتصير التنبيهات توصلك على تلفونك.</p>
  <ol>
    <li>افتح <a href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer">@BotFather</a> وابعتله <code>/newbot</code>. بيسألك عن اسم للبوت، وبعدها عن اسم مستخدم بيخلص بكلمة <code>bot</code>.</li>
    <li>بيردّ عليك برسالة فيها التوكن. انسخها كلها والصقها هون.</li>
  </ol>
  <form id="form">
    <label for="token">رسالة @BotFather أو التوكن</label>
    <textarea id="token" dir="ltr" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="msg"></textarea>
    <p id="msg" role="status"></p>
    <button id="go" class="go" disabled>اشبك البوت</button>
  </form>
  <p class="fine">التوكن بينحفظ على سيرفرك بس، وما بيظهر على الشاشة. لا تبعته لحدا ولا تكتبه بأي محادثة.</p>
</section>
<section id="done" hidden>
  <h1>تم، البوت مشبوك ✅</h1>
  <p>باقي كبسة وحدة: افتحه واكبس <bdi>Start</bdi>. أول محادثة خاصة بتصير صاحبته، وما بيرد على غيرها.</p>
  <a id="open" class="go" href="https://t.me/" rel="noopener noreferrer">افتح البوت</a>
</section>
<script>${SCRIPT}</script>`);
}
