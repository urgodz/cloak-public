import '../api/dto.dart';

/// Криптографическое ядро клиента.
///
/// ПРИНЦИП №1: своя криптография не пишется. Этот интерфейс — ровно поверхность
/// официального libsignal (X3DH + PQXDH + Double Ratchet), повторяющая эталон
/// [server/src/signal/refclient.ts]. Реализация — [FfiSignalEngine] поверх
/// аудированной libsignal через FFI (Rust-мост).
///
/// Весь остальной код приложения зависит ТОЛЬКО от этого интерфейса.
abstract class SignalEngine {
  /// Привязать движок к аккаунту (создаёт НОВЫЙ крипто-клиент устройства).
  /// Вызывается при первом входе/регистрации.
  Future<void> bindAccount({required String username, int? deviceId});

  /// Восстановить движок из ранее сохранённого снапшота состояния (base64):
  /// identity-ключ, сессии и prekey'и прошлого запуска — E2E переживает рестарт.
  Future<void> restoreAccount({
    required String username,
    required int deviceId,
    required String state,
  });

  /// Снять снапшот всего крипто-состояния для сохранения в keystore.
  /// null — если движок ещё не привязан.
  Future<String?> exportState();

  /// Сообщить назначенный сервером deviceId (после публикации ключей).
  Future<void> setDeviceId(int deviceId);

  /// Сгенерировать identity + prekey-материал и вернуть нагрузку для POST /keys.
  /// Приватные ключи остаются внутри движка/OS-keystore и наружу не выходят.
  Future<RegistrationPayload> buildRegistration({int oneTimeCount = 5});

  /// Установить сессию с устройством получателя по его бандлу (X3DH/PQXDH).
  Future<void> establishSession(String peerUsername, BundleDevice device);

  /// Зашифровать текст для устройства получателя (Double Ratchet).
  Future<Ciphertext> encrypt(
      String peerUsername, int peerDeviceId, String plaintext);

  /// Расшифровать входящий шифрблоб от устройства отправителя.
  Future<String> decrypt(
      String fromUsername, int fromDeviceId, Ciphertext ciphertext);
}

/// Заглушка для тестов/конфигураций без нативного движка. Намеренно бросает
/// осмысленную ошибку, чтобы случайно не «поехать» в обход Принципа №1.
class UnimplementedSignalEngine implements SignalEngine {
  const UnimplementedSignalEngine();

  Never _todo(String op) => throw UnimplementedError(
        'SignalEngine.$op: нативный движок libsignal не подключён.',
      );

  @override
  Future<void> bindAccount({required String username, int? deviceId}) async =>
      _todo('bindAccount');

  @override
  Future<void> restoreAccount({
    required String username,
    required int deviceId,
    required String state,
  }) async =>
      _todo('restoreAccount');

  @override
  Future<String?> exportState() async => _todo('exportState');

  @override
  Future<void> setDeviceId(int deviceId) async => _todo('setDeviceId');

  @override
  Future<RegistrationPayload> buildRegistration({int oneTimeCount = 5}) async =>
      _todo('buildRegistration');

  @override
  Future<void> establishSession(String peerUsername, BundleDevice device) async =>
      _todo('establishSession');

  @override
  Future<Ciphertext> encrypt(
          String peerUsername, int peerDeviceId, String plaintext) async =>
      _todo('encrypt');

  @override
  Future<String> decrypt(
          String fromUsername, int fromDeviceId, Ciphertext ciphertext) async =>
      _todo('decrypt');
}
