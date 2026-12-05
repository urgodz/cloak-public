import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Хранилище секретов в OS-keystore (Keychain/Keystore/DPAPI/libsecret).
/// Здесь живут токены, имя пользователя, назначенный сервером deviceId,
/// крипто-состояние и история-ключ. Всё привязано к устройству: на другом
/// устройстве (или после переустановки) этих секретов нет — секретные чаты
/// недоступны даже при доступе к аккаунту.
class SecureStore {
  static const _kAccess = 'cloak.accessToken';
  static const _kRefresh = 'cloak.refreshToken';
  static const _kUsername = 'cloak.username';
  static const _kDeviceId = 'cloak.deviceId';
  static const _kCryptoState = 'cloak.cryptoState';
  static const _kHistoryKey = 'cloak.historyKey';
  static const _kDeviceLocalId = 'cloak.deviceLocalId';

  final FlutterSecureStorage _s;

  SecureStore([FlutterSecureStorage? storage])
    : _s =
          storage ??
          const FlutterSecureStorage(
            aOptions: AndroidOptions(encryptedSharedPreferences: true),
          );

  Future<void> saveSession({
    required String accessToken,
    required String refreshToken,
    required String username,
    required int deviceId,
  }) async {
    await _s.write(key: _kAccess, value: accessToken);
    await _s.write(key: _kRefresh, value: refreshToken);
    await _s.write(key: _kUsername, value: username);
    await _s.write(key: _kDeviceId, value: '$deviceId');
  }

  Future<StoredSession?> loadSession() async {
    final access = await _s.read(key: _kAccess);
    final username = await _s.read(key: _kUsername);
    final deviceIdRaw = await _s.read(key: _kDeviceId);
    final refresh = await _s.read(key: _kRefresh);
    if (access == null || username == null || deviceIdRaw == null) return null;
    return StoredSession(
      accessToken: access,
      refreshToken: refresh ?? '',
      username: username,
      deviceId: int.tryParse(deviceIdRaw) ?? 0,
    );
  }

  /// Сохранить сериализованное состояние libsignal-стора (identity-ключ,
  /// сессии, prekey'и) — base64. Лежит в OS-keystore (шифровано на уровне ОС).
  Future<void> saveCryptoState(String stateB64) async {
    await _s.write(key: _kCryptoState, value: stateB64);
  }

  Future<String?> loadCryptoState() async {
    return _s.read(key: _kCryptoState);
  }

  /// Ключ шифрования локальной истории сообщений (base64, 32 байта).
  Future<void> saveHistoryKey(String keyB64) async {
    await _s.write(key: _kHistoryKey, value: keyB64);
  }

  Future<String?> loadHistoryKey() async {
    return _s.read(key: _kHistoryKey);
  }

  /// Стабильный идентификатор ЭТОГО устройства (генерируется один раз, лежит в
  /// keystore). Привязка секретных чатов и основа для аттестации. Переживает
  /// выход из аккаунта (это про устройство, не про сессию), но не переустановку.
  Future<String> deviceLocalId() async {
    final existing = await _s.read(key: _kDeviceLocalId);
    if (existing != null) return existing;
    final r = Random.secure();
    final id = List<int>.generate(16, (_) => r.nextInt(256))
        .map((b) => b.toRadixString(16).padLeft(2, '0'))
        .join();
    await _s.write(key: _kDeviceLocalId, value: id);
    return id;
  }

  Future<void> clear() async {
    await _s.delete(key: _kAccess);
    await _s.delete(key: _kRefresh);
    await _s.delete(key: _kUsername);
    await _s.delete(key: _kDeviceId);
    await _s.delete(key: _kCryptoState);
    await _s.delete(key: _kHistoryKey);
  }
}

/// Восстановленная из keystore сессия.
class StoredSession {
  final String accessToken;
  final String refreshToken;
  final String username;
  final int deviceId;

  const StoredSession({
    required this.accessToken,
    required this.refreshToken,
    required this.username,
    required this.deviceId,
  });
}
