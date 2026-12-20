# مونر هنتر — مكتب تداول شخصي على الموبايل

تطبيق ويب يثبَّت على الشاشة الرئيسية (PWA) لاستخدامك الشخصي. **يقرأ البيانات فقط:** لا ينفّذ صفقات، لا يطلب توقيعاً، ولا يرى مفاتيح محفظتك. أنت تنفّذ بنفسك من Phantom.

- **الرافعة (Phantom Perps):** يفحص أسواق Hyperliquid (المحرك وراء Perps في Phantom). كل استراتيجية تُختبر أولاً على تاريخ السوق نفسه مع رسوم Phantom، وما يُسمح لها تعطي إشارة إلا إذا كانت رابحة بعد الرسوم. كل إشارة تأتي بخطة: دخول، وقف، 3 أهداف، أعلى رافعة آمنة (التصفية أبعد من الوقف بمرة ونصف)، حجم الصفقة حسب نسبة المخاطرة، وسعر التصفية.
- **الميم (سولانا):** يكتشف العملات الجديدة والرائجة، يفحصها أمنياً بقواعد سكربت `screen_token.py` الخاص فيك مع بيانات RugCheck، ويعطي منطقة دخول (فيبوناتشي 0.5–0.618)، وقف، وسلّم خروج يبدأ بسحب رأس المال عند 2x.
- **التنبيهات:** داخل التطبيق وهو مفتوح (إشعار + صوت + اهتزاز)، وعلى مدار الساعة عبر GitHub Actions إلى تيليجرام.

## التشغيل على تلفونك

1. في هذا المستودع: **Settings ← Pages ← Build and deployment**، اختر **Deploy from a branch**، الفرع `claude/day-trade-pwa` (أو `main` بعد الدمج) والمجلد `/docs`، ثم **Save**.
2. بعد دقيقة أو دقيقتين يصير الرابط: `https://premiumshineclean-cyber.github.io/Moner-Solana-hunter/`
3. افتحه من Safari على آيفون أو Chrome على أندرويد، ثم **مشاركة ← إضافة إلى الشاشة الرئيسية**.
4. لربط Phantom افتح الرابط من داخل متصفح Phantom، أو الصق عناوينك يدوياً في صفحة **المحفظة**. التطبيق يقرأ العناوين فقط.

## التنبيهات على مدار الساعة (تيليجرام)

1. في تيليجرام افتح `@BotFather` واكتب `/newbot`، واحفظ الـ token.
2. افتح البوت الجديد وابعتله أي رسالة (مثلاً `/start`). أول محادثة خاصة تكلّمه تصير هي المستلم.
3. في GitHub: **Settings ← Secrets and variables ← Actions ← New repository secret** باسم `TELEGRAM_BOT_TOKEN`. اختياري: `TELEGRAM_CHAT_ID` لقفل التنبيهات على محادثتك، و`NTFY_TOPIC` لتطبيق ntfy.
4. في تبويب **Variables** أضف `MONITOR_ENABLED` بقيمة `true`.
5. للتجربة: **Actions ← Market monitor ← Run workflow**.

يفحص كل 15 دقيقة ويرسل الجديد فقط: إشارات رافعة بجودة متوسطة أو قوية، وعملات ميم دخلت منطقة الدخول ولم تفشل في الفحص. GitHub يوقف الجداول بعد 60 يوماً بلا أي نشاط في المستودع، وأي commit يعيد تشغيلها.

## مصادر البيانات

Hyperliquid API (أسواق Phantom Perps وشموعها ومراكزك)، DexScreener، GeckoTerminal، RugCheck، Jupiter، trench.bot (اختياري وغير رسمي)، alternative.me (مؤشر الخوف والطمع)، و Solana RPC. حالة كل مصدر تظهر في **المزيد ← مصادر البيانات**.

## الأمان والخصوصية

- إعداداتك وسجلّك وخططك مخزّنة على تلفونك فقط. النسخة الاحتياطية لا تحتوي مفتاح Jupiter ولا رابط RPC.
- المستودع عام: لا تضع أي مفتاح أو كلمة سر في الملفات. الأسرار مكانها **GitHub Secrets** فقط.
- رابط التطبيق عام ويقدر أي شخص يفتحه، لكنه لا يحتوي أي بيانات خاصة فيك.

## تنبيه مهم

أداة تحليل تعليمية، وليست نصيحة مالية. النتائج التاريخية لا تضمن المستقبل، وأغلب عملات الميم تنتهي للصفر. على رافعة 40× البيتكوين يتصفّى بحركة تقارب 1.27% عكسك، ورسوم Phantom دخولاً وخروجاً تأكل نحو 7.6% من الهامش. ابدأ بمبالغ صغيرة.

---

## For developers

- `docs/` is the whole app: a static PWA of vanilla ES modules, no build step. Serve it locally with `npm run serve`.
- `npm test` runs the unit tests (`node --test`). `python3 tests/e2e/smoke.py` walks every screen at phone size in Chrome against the offline API mock `tests/mock-api.js`.
- `npm run monitor:dry` runs the GitHub monitor offline on the same mock; its settings are in `monitor/config.json`.
- `ATLAS.md` maps the code; `spec/design.md` is the design spec.
