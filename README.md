# MONER · Solana Hunter — صيّاد عملات سولانا

منصة ويب + بوت ديسكورد تجمع **آلاف عملات سولانا** من مصادر متعددة، تفلترها، تفحص الأفضل بعمق على السلسلة،
تتابع **الحيتان** و**المطورين الذين أطلقوا مشاريع ناجحة**، وتجمع **الأخبار ومنشورات التواصل** — كل ذلك بزر واحد: **🎯 ابدأ الصيد**.

> فحص آلي تعليمي، وليس نصيحة مالية. أغلب الميم كوينز تنتهي إلى الصفر.

## كيف يعمل زر الصيد

| المرحلة | ماذا يحدث | المصادر |
|---|---|---|
| 1. الكون | يجمع ~1,000-3,000 عملة فريدة | Jupiter (trending / organic / traded / recent)، DexScreener (profiles, boosts, 20 بحث)، GeckoTerminal (new / trending / top volume) |
| 2. الإثراء | بيانات المجمع الحية لكل عملة: سيولة، حجم، صفقات، محافظ فريدة | DexScreener batch، GeckoTerminal |
| 3. الفلترة | سيولة، حجم، قيمة سوقية، عمر، نشاط، انهيار | إعدادات قابلة للتعديل من الواجهة |
| 4. الفحص العميق | صلاحيات Mint/Freeze، توزيع الحاملين (بدون مجمع السيولة)، قفل LP، المطّلعون، صفقات الحيتان، سجل المطوّر، ذكر في الأخبار | Solana RPC، RugCheck، GeckoTerminal trades، Jupiter audit |
| 5. الترتيب | حكم أمني + نقاط 0-100 مع سبب ومصدر لكل رقم | قواعد skill «meme-coin-hunter» (خلاصة ~290 فيديو) |

**دقة المعلومات:** كل رقم يُعرض مع مصدره. إذا تعطّل مصدر، يظهر الحقل «غير معروف» ويصبح الحكم «بيانات ناقصة»،
ولا يُخمَّن أي رقم أبدًا. السلسلة (RPC) هي المرجع الأول لصلاحيات العقد.

### النقاط (0-100)
- **الأمان 35**: Mint/Freeze ملغاة، LP محروقة/مقفولة، أعلى 10 حاملين &lt; 30%، لا محفظة ≥ 10%، المطوّر ≤ 5-8%، المطّلعون، ضريبة التحويل، Token-2022 permanent delegate. أي فشل = «مرفوضة» والنقاط ≤ 20.
- **السيولة 15**، **الزخم 20** (نسبة الشراء/البيع، المحافظ الفريدة، تسارع الحجم، تجنّب الشمعة العمودية)،
  **الحيتان 15** (صفقات ≥ $3K، محافظك المتتبعة)، **الأخبار 10**، **المطوّر 5 + حتى 10 مكافأة** للمطوّر الناجح.

## الميزات
- 🎯 **الصيد** بزر واحد، مع شريط تقدّم و«قمع» يوضح كم عملة مُسحت وكم نجت من كل مرحلة. صيد تلقائي كل 15 دقيقة.
- 🔎 **فحص عملة** بعنوان العقد.
- 🐋 **الحيتان**: قائمة متابعة تُقرأ صفقاتها من السلسلة مباشرة (شراء/بيع)، تنبيه فوري، وقائمة حيتان مُكتشفة من الصفقات الكبيرة.
- 🏆 **المطورون الناجحون**: يتعلّم النظام من كل صيد منشئي العملات التي تجاوزت $1M، وأي إطلاق جديد منهم يحصل على علامة `proven-dev`.
- 📰 **الأخبار**: CoinDesk، Cointelegraph، Decrypt، The Block، Bitcoin Magazine، Solana News، Google News، Reddit
  (r/solana، r/SolanaMemeCoins، r/CryptoCurrency، r/CryptoMoonShots)، قنوات تيليجرام العامة، وCryptoPanic وX إذا أضفت مفاتيحها.
- 🤖 **ديسكورد**: `/hunt` `/top` `/token` `/whale_add` `/whale_remove` `/whales` `/devs` `/news` `/status` + تنبيهات تلقائية.
- 📣 تنبيهات أيضًا عبر Discord Webhook و Telegram.

## التشغيل على Railway
1. أنشئ خدمة من هذا المستودع (Railpack يكتشف Python تلقائيًا؛ `railway.json` يحدد أمر التشغيل وفحص الصحة).
2. أضف Volume على المسار `/data` (لحفظ السجل، الحيتان، المطورين).
3. أضف المتغيرات من `.env.example`. أهمها:
   - `HELIUS_API_KEY` — مجاني، ويجعل فحص السلسلة أسرع وأدق بكثير من الـ RPC العام.
   - `DISCORD_BOT_TOKEN` + `DISCORD_NOTIFY_CHANNEL_ID` (+ `DISCORD_GUILD_ID`) — **استخدم تطبيق بوت جديد**:
     لو استخدمت توكن بوت التداول نفسه، سيستبدل هذا البوت أوامر السلاش الخاصة به.
     البديل الأبسط: `DISCORD_WEBHOOK_URL` للتنبيهات فقط.
   - `APP_ACCESS_KEY` — لحماية بدء الصيد وتعديل الحيتان على الموقع العام.
4. Generate Domain → افتح الرابط.

## تشغيل محلي
```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
pytest -q
uvicorn hunter.app:app --reload --port 8080
```

## API
`POST /api/hunt` · `GET /api/hunt/current` · `GET /api/hunt/latest` · `GET /api/token/{mint}` · `GET /api/news` ·
`GET|POST /api/whales` · `DELETE /api/whales/{address}` · `POST /api/whales/poll` · `GET /api/devs` · `GET /api/rules` · `GET /api/status`

## البنية
```
hunter/
  config.py        إعدادات من متغيرات البيئة
  net.py           HTTP مشترك: حدود معدل لكل مزوّد، إعادة محاولة، كاش
  sources/         dexscreener, geckoterminal, jupiter, rugcheck, solana_rpc, news
  engine/          hunter (الخط الكامل), safety (القواعد), scoring, whales, devs, models
  store.py         SQLite
  notify.py        Discord / Telegram
  discord_bot.py   أوامر السلاش
  app.py           FastAPI + المجدولات
web/               الواجهة (HTML/CSS/JS بدون build)
tests/             اختبارات بدون إنترنت بحمولات مطابقة للمزوّدين
```
