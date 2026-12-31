# Madar Media (Android)

عميل MCP بسيط لأندرويد: بيتصل بخادم MCP عبر HTTP، بيحمّل قائمة الأدوات،
وبينفّذ الأداة بعد موافقتك الصريحة.

## الشاشات

- **الإعدادات**: عنوان الخادم (Base URL) + Bearer Token، وزرار «حفظ واختبار الاتصال»
  بيتأكد إن الخادم رد وقائمة الأدوات وصلت.
- **الأوامر**: قائمة الأدوات، شات بالأوامر، وكارت موافقة قبل أي تنفيذ فيه زرّي
  «موافقة» و«رفض».

## طريقة الاستخدام

1. اكتب عنوان الخادم. لو العنوان من غير مسار، التطبيق بيضيف `/mcp` تلقائيًا.
2. اكتب التوكن لو الخادم محتاج `Authorization: Bearer`.
3. اضغط «حفظ واختبار الاتصال».
4. في شاشة الأوامر اكتب اسم الأداة وبعدها الوسائط JSON، مثال:
   `search {"query":"weather"}` — أو اكتب الأمر عادي لو الخادم عنده أداة واحدة بس.
5. راجع الوسائط في كارت الموافقة، وبعدها «موافقة» أو «رفض».

## البناء

- محليًا: `./gradlew assembleDebug` → `app/build/outputs/apk/debug/app-debug.apk`
- GitHub Actions: تشغيل workflow «Build Android APK» بينتج artifact اسمه
  `mcp-agent-debug-apk` وينشر release فيه الـAPK.

## تفاصيل تقنية

- Kotlin + Jetpack Compose (Material 3)، minSdk 24، targetSdk 35.
- نقل MCP: JSON-RPC 2.0 عبر HTTP، يدعم ردود JSON و`text/event-stream`،
  وبيحتفظ بـ`Mcp-Session-Id` بعد `initialize`.
- التوكن بيتخزن في EncryptedSharedPreferences، ولو الجهاز مش مدعوم بيرجع
  لتخزين خاص غير مشفّر بدل ما التطبيق يقع.
