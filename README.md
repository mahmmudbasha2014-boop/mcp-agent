# Madar Media

وكيل أندرويد بيكلم جسر وسيط، والجسر بينفّذ أدوات على مساحة عمل صغيرة — بموافقة صريحة من المستخدم قبل أي تعديل.

## الأجزاء

| الطبقة | المكان | الدور |
|---|---|---|
| التطبيق | `app/` (Kotlin + Compose) | شاشة إعدادات (عنوان الجسر + رمز الاتصال)، شاشة محادثة، كارت موافقة بزرّي موافقة/رفض |
| الجسر (المنشور) | `back4app/cloud.js` | Back4App Cloud Functions: `health` · `tools` · `callTool` · `chat` · `approve` · `deny` |
| الجسر (مرجع) | `server/` (FastAPI) | نفس الـAPI والتصميم بالـPython — للتشغيل على أي سيرفر |
| سيرفر MCP | `server/custom_tools.py` | نفس الأدوات كسيرفر MCP حقيقي على stdio (`pip install -r server/requirements-mcp.txt`) |
| احتياطي | `worker/` (Cloudflare Worker) | نفس الـAPI على Workers + KV، لو الاستضافة اتغيرت |

## الاستضافة الحالية (مجانية)

Back4App Cloud Functions على `https://parseapi.back4app.com/functions/<name>`:

- **مفيش Web Hosting** (مدفوع) — كله Cloud Functions.
- **الإعداد** في كلاس `Setting` في الـdatabase: `BRIDGE_TOKEN` (مطلوب) و`GEMINI_API_KEY` (اختياري) و`GEMINI_MODEL`.
- **الملاحظات** في كلاس `Note`، و**الموافقات** في كلاس `Approval` (`used` + `expiresAt`) — الاتنين في الـdatabase عشان إعادة تشغيل الـCloud Code متضيّعش حاجة.

## تصميم الموافقة (أهم جزء)

1. العميل بيبعت الأمر على `/chat`.
2. لو الأداة **قراءة** (`read_note` · `list_notes`) بتنفّذ فورًا.
3. لو الأداة **كتابة** (`append_task`)، الخادم بيعمل طلب موافقة، بيخزّن الأداة والوسائط عنده، وبيرجّع `approval_id` + **توكن عشوائي بيتصرف مرة واحدة** (صلاحية ٥ دقايق).
4. التنفيذ بيحصل بس لما العميل يبعت نفس التوكن على `/approve`. مفيش أي مسار بياخد «موافقة» من العميل.
5. إعادة استخدام التوكن بترجع خطأ، والتوكن المنتهي بيترفض.

## التطبيق

- `applicationId` = `com.mahmoud.madarmedia` · الاسم الظاهر **Madar Media**.
- الإعدادات: عنوان الجسر (افتراضي `https://parseapi.back4app.com/functions`) + رمز الاتصال (Bearer).
- مفاتيح Parse (`X-Parse-Application-Id` · `X-Parse-REST-API-Key`) في `ParseKeys` — دي مفاتيح عميل عمومية، مش أسرار.
- التوكن بيتخزن في EncryptedSharedPreferences، ولو الجهاز مش داعم بيرجع لتخزين خاص غير مشفّر بدل ما يقع.

## البناء

- محليًا: `./gradlew assembleDebug` → `app/build/outputs/apk/debug/app-debug.apk`
- GitHub Actions: workflow «Build Android APK» بينتج artifact وينشر release باسم `madar-media-vX.Y.Z`، وبيشغّل محاكي API 33 يثبّت ويشغّل التطبيق ويصوّر الشاشة.
  - لو `vars.BRIDGE_URL` و`secrets.BRIDGE_TOKEN` متظبطين، المحاكي بيفتح التطبيق على المحادثة ويبعت «اعرض الملفات» تلقائيًا — فاللقطة بتورّي رد حقيقي من الجسر.

## تحديث الـCloud Code

`back4app/cloud.js` هو المصدر. بعد أي تعديل: الصقه في محرر Cloud Code على Back4App → Deploy (أو ارفعه بـ`b4a` CLI).
