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
- 🎛️ **ملفات الفلاتر**: احفظ إعدادات الفلترة بأسماء، واجعل أحدها افتراضيًا للصيد التلقائي.
- 📊 **المراقبة**: حالة كل مصدر، آخر صيد، الحيتان النشطة، المهام الدورية، التكاملات، وسجل التنبيهات.
- 🤖 **ديسكورد**: `/hunt [profile]` `/top` `/token` `/profiles` `/whale_add` `/whale_remove` `/whales` `/devs` `/news` `/status` + تنبيهات تلقائية.
- 📣 تنبيهات أيضًا عبر Discord Webhook و Telegram.

## التشغيل على Railway (إنتاج)
1. اربط الخدمة بهذا المستودع وبالفرع الصحيح (Settings → Source). البناء من `Dockerfile` (يضم Atlas CLI).
2. أضف خدمة **PostgreSQL** في نفس المشروع، وفي متغيرات خدمة التطبيق:
   `DATABASE_URL=${{Postgres.DATABASE_URL}}`.
   الترحيلات تُطبَّق تلقائيًا قبل كل نشر (`preDeployCommand` → `scripts/migrate.sh` → `atlas migrate apply`).
   - بدون `DATABASE_URL` يعمل على SQLite في `/data/hunter.db`: أضف Volume على `/data` واضبط `RAILWAY_RUN_UID=0`.
3. أضف المتغيرات من `.env.example`. أهمها:
   - `APP_ACCESS_KEY`: **ضروري** لحماية بدء الصيد وتعديل الحيتان والملفات على رابط عام.
   - `HELIUS_API_KEY`: RPC أسرع، وتتبع حيتان شبه لحظي (صفقات مفكوكة من Helius، والرجوع للـ RPC العام عند الفشل).
   - ديسكورد: **تطبيق بوت جديد** (`DISCORD_BOT_TOKEN` + `DISCORD_NOTIFY_CHANNEL_ID` + `DISCORD_GUILD_ID`)،
     أو `DISCORD_WEBHOOK_URL` للتنبيهات فقط. لا تستخدم توكن بوت التداول: مزامنة أوامر السلاش ستستبدل أوامره.
4. فحص الصحة: `/api/ready` (يتحقق من قاعدة البيانات). الإيقاف لطيف: يُلغى الصيد الجاري ويُسجَّل «مُقاطَع».
5. Generate Domain → افتح الرابط → تبويب **📊 المراقبة**.

## قاعدة البيانات (Atlas، المخطط ككود)
- الحالة المرغوبة: `schema/schema.sql`. الترحيلات المرقّمة: `migrations/` (مع `atlas.sum`).
- تغيير المخطط: عدّل `schema/schema.sql` و`schema/sqlite.sql`، ثم
  `atlas migrate diff <اسم> --env local` ثم `atlas migrate lint --env local --latest 1`.
- كشف الانحراف: `scripts/drift-check.sh` (يخرج 1 إذا اختلفت القاعدة الحية عن الترحيلات).
- CI يتحقق من `atlas.sum`، ويفحص آخر ترحيل، ويفشل إذا تغيّر `schema.sql` بدون ترحيل.
- التفاصيل للمطورين والوكلاء في `AGENTS.md`.

## تشغيل محلي
```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
pytest -q                                   # SQLite
TEST_DATABASE_URL=postgresql://user@localhost/test pytest -q   # + PostgreSQL (يُعاد بناء المخطط من migrations/)
uvicorn hunter.app:app --reload --port 8080
```

## API
الصيد: `POST /api/hunt` (المعاملات، أو `{"params":…, "profile_id":…}`) · `GET /api/hunt/current` · `GET /api/hunt/latest` · `GET /api/hunt/{id}` · `GET /api/hunts`
ملفات الفلاتر: `GET|POST /api/profiles` · `DELETE /api/profiles/{id}`
البيانات: `GET /api/token/{mint}` · `GET /api/news` · `POST /api/news/refresh` · `GET /api/devs` · `GET /api/rules` · `GET /api/notifications?since=`
الحيتان: `GET|POST /api/whales` · `DELETE /api/whales/{address}` · `POST /api/whales/poll`
المراقبة: `GET /api/health` (حيّ) · `GET /api/ready` (قاعدة البيانات) · `GET /api/overview` · `GET /metrics` (Prometheus)

كل طلب كتابة يحتاج `X-Access-Key` عند ضبط `APP_ACCESS_KEY`، ومحدود بـ `WRITE_RATE_PER_MIN` لكل IP.
كل استجابة تحمل `X-Request-ID` وترويسات أمان (CSP، منع التأطير)، والسجلات JSON بدون مفاتيح (تُحجب تلقائيًا).

## البنية
```
hunter/
  config.py        إعدادات من متغيرات البيئة
  net.py           HTTP مشترك: حدود معدل لكل مزوّد، إعادة محاولة، كاش، حجب المفاتيح
  sources/         dexscreener, geckoterminal, jupiter, rugcheck, solana_rpc, helius, news
  engine/          hunter (الخط الكامل + الملفات), safety, scoring, whales, devs, models
  store.py         PostgreSQL (pool) أو SQLite، بنفس SQL
  obs.py           سجلات JSON، معرّف الطلب، ترويسات الأمان، حد معدل الكتابة
  notify.py        Discord / Telegram + سجل التنبيهات في الموقع
  discord_bot.py   أوامر السلاش (تطبيق مستقل)
  app.py           FastAPI + المجدولات + المراقبة
schema/            المخطط ككود (Atlas) + نسخة SQLite
migrations/        ترحيلات Atlas
scripts/           migrate.sh (Railway)، drift-check.sh
web/               الواجهة (HTML/CSS/JS بدون build)
tests/             اختبارات بدون إنترنت؛ اختبارات التخزين تعمل على SQLite وPostgreSQL
```


---

# 📈 MONER · Trade Bot — إشارات Pocket Option (منفذ 8081)

خدمة ثانية في نفس المستودع: تضغط **🔄 تحديث الإشارة** فتحصل على **صعود أو هبوط**، **مدة الصفقة الأفضل الآن**،
و**احتمال الفوز المختبر**، لكل الأسواق الحقيقية في Pocket Option (عملات، كريبتو، سلع، مؤشرات، أسهم).

> تحليل آلي تعليمي، وليس نصيحة مالية. الخيارات الثنائية عالية المخاطر. لا يوجد بوت يضمن الربح:
> هذا البوت مصمم ليقول «لا صفقة» عندما لا توجد ميزة حقيقية، وهذا جزء من قوته.

## كيف يقرر
| المرحلة | ماذا يحدث |
|---|---|
| البيانات | شموع دقيقة حقيقية لآخر 3-5 أيام: Yahoo Finance (عملات/سلع/مؤشرات/أسهم)، Binance ثم OKX (كريبتو). |
| المؤشرات | 37 مدخلًا: EMA 9/21/50، RSI، MACD، Bollinger، Stochastic، ADX/DI، ATR، CCI، Williams %R، SuperTrend، نماذج الشموع، قمم/قيعان، اتجاه فريم 5 و15 دقيقة، وقت اليوم. بدون أي نظر للمستقبل (مُختبَر). |
| النموذج | انحدار لوجستي لكل أصل ولكل مدة (1، 2، 3، 5، 10، 15، 30 دقيقة)، يُعاد تدريبه كل 15 دقيقة. |
| الاختبار الصادق | تدريب على الماضي، توقع للمستقبل بالتتابع مع فجوة تمنع التسريب. نصف يختار حد الثقة، والنصف الأخير يقيس فقط. محاكاة صفقة بعد صفقة كما يفعل المتداول، ومقارنة بخط أساس. |
| القرار | **قوية**: الحد الأدنى لنسبة الفوز (ثقة 95%) أعلى من نقطة التعادل للعائد. **متوسطة**: النسبة أعلى من التعادل لكن العينة صغيرة. غير ذلك: **لا صفقة**. |
| الحماية | يوقف الإشارات عند: السوق المغلق أو البيانات المتأخرة، الأخبار القوية ±30 دقيقة (ForexFactory)، التذبذب الميت أو العنيف. لا يحلل أصول OTC (أسعارها من الوسيط). |
| أفضل فريم | لكل أصل يعرض جدول كل المدد مع نتيجة اختبارها، ويختار المدة ذات العائد المتوقع الأعلى الآن، وشريط «أداء حسب ساعة اليوم». |
| سجل حقيقي | كل إشارة تُسجَّل وتُحسم بسعر الإغلاق الحقيقي عند انتهاء مدتها: تبويب «سجل الأداء الحقيقي». |

**نقطة التعادل:** بعائد 80% تحتاج 55.6% فوزًا فقط لعدم الخسارة؛ بعائد 70% تحتاج 58.8%. اكتب عائد Pocket Option الفعلي في الواجهة.

## التشغيل
```bash
uvicorn trader.app:app --port 8081        # محليًا، ثم افتح http://localhost:8081
```
**Railway:** خدمة جديدة من نفس المستودع (نفس Dockerfile) مع المتغير `APP_MODULE=trader.app:app`، و`TRADER_ACCESS_KEY`،
وVolume على `/data` مع `RAILWAY_RUN_UID=0` للاحتفاظ بسجل الأداء. فحص الصحة: `/api/ready`. باقي المتغيرات في `.env.example` (قسم `TRADER_`).
تنبيهات Telegram/Discord للإشارات القوية اختيارية.

## API
`GET /api/scan?category=watchlist|forex|crypto|commodity|index|stock|all&payout=80&force=1` ·
`GET /api/analyze/{asset}` · `GET /api/stats` · `GET /api/signals` · `GET /api/calendar` · `GET /api/sessions` ·
`GET /api/sources` · `GET /api/breakeven` · `GET /api/health` · `GET /api/ready`.
عند ضبط `TRADER_ACCESS_KEY` كل `/api/*` (ما عدا الصحة) يحتاج الترويسة `X-Access-Key`.

## البنية
`trader/assets.py` الأصول · `trader/sources/` المصادر · `trader/engine/` المؤشرات والنموذج والتحليل ·
`trader/tracker.py` سجل الأداء · `trader/service.py` المسح والتنبيهات · `trader/app.py` الواجهة البرمجية · `trader_web/` الواجهة ·
`ml_pipeline/PIPELINE.md` توثيق النموذج وقرار تجاوز مراحل المراجعة.
