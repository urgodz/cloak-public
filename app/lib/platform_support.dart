import 'dart:io' show Platform;

import 'package:flutter/foundation.dart' show kIsWeb;

/// Секретные (E2E) чаты доступны ТОЛЬКО на мобильных.
///
/// Причина — безопасность: на Android/iOS есть надёжная привязка к устройству
/// (ключи в аппаратном keystore), защита от скриншотов (FLAG_SECURE / iOS) и
/// аппаратная аттестация клиента (Play Integrity / App Attest). На десктопе
/// этих гарантий нет, поэтому создание секретных чатов там отключено.
bool get secretChatsAvailable => !kIsWeb && (Platform.isAndroid || Platform.isIOS);

/// Мобильная платформа (Android/iOS). На ней список чатов ведёт себя иначе —
/// например, строка «Архив» по умолчанию скрыта и выезжает сильным потягиванием.
bool get isMobile => !kIsWeb && (Platform.isAndroid || Platform.isIOS);
