import 'package:flutter/services.dart';

/// Защита от скриншотов и записи экрана. На Android включает FLAG_SECURE
/// (нативно в MainActivity) — экран нельзя заскриншотить/записать, и он не
/// виден в списке недавних приложений. Включается, когда открыт секретный чат.
///
/// На платформах без нативного обработчика (десктоп; iOS — позже) — no-op.
/// От съёмки экрана другим устройством это, разумеется, не защищает.
class ScreenSecurity {
  static const MethodChannel _channel = MethodChannel('cloak/screen_security');
  bool _current = false;

  Future<void> setSecure(bool enabled) async {
    if (enabled == _current) return;
    _current = enabled;
    try {
      await _channel.invokeMethod('setSecure', {'enabled': enabled});
    } on MissingPluginException {
      // нет нативной реализации на этой платформе — тихо игнорируем
    } catch (_) {
      // не роняем UI из-за платформенного канала
    }
  }
}
