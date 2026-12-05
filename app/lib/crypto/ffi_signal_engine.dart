import '../api/dto.dart';
import '../src/rust/api/signal.dart' as ffi;
import 'signal_engine.dart';

/// Реализация [SignalEngine] поверх ОФИЦИАЛЬНОГО libsignal через Rust-мост
/// (flutter_rust_bridge). Вся криптография — внутри аудированной libsignal;
/// здесь только конвертация DTO ↔ типы моста (Принцип №1).
///
/// Персистентность: состояние стора снимается через [exportState] и
/// поднимается через [restoreAccount] (снапшот хранится в OS-keystore) —
/// identity-ключи и сессии переживают перезапуск приложения.
class FfiSignalEngine implements SignalEngine {
  ffi.SignalClient? _client;

  ffi.SignalClient get _c {
    final c = _client;
    if (c == null) {
      throw StateError('SignalEngine: аккаунт не привязан (bindAccount не вызван).');
    }
    return c;
  }

  @override
  Future<void> bindAccount({required String username, int? deviceId}) async {
    final client = ffi.SignalClient(username: username);
    if (deviceId != null && deviceId > 0) {
      client.setDeviceId(deviceId: deviceId);
    }
    _client = client;
  }

  @override
  Future<void> restoreAccount({
    required String username,
    required int deviceId,
    required String state,
  }) async {
    _client = ffi.SignalClient.restore(
      username: username,
      deviceId: deviceId,
      stateB64: state,
    );
  }

  @override
  Future<String?> exportState() async => _client?.exportState();

  @override
  Future<void> setDeviceId(int deviceId) async {
    _c.setDeviceId(deviceId: deviceId);
  }

  @override
  Future<RegistrationPayload> buildRegistration({int oneTimeCount = 5}) async {
    final r = await _c.buildRegistration(oneTimeCount: oneTimeCount);
    return RegistrationPayload(
      registrationId: r.registrationId,
      identityKey: r.identityKey,
      signedPreKey: _spk(r.signedPreKey),
      kyberPreKey: _spk(r.kyberPreKey),
      oneTimePreKeys: r.oneTimePreKeys
          .map((k) => OneTimePreKeyPublic(id: k.id, publicKey: k.publicKey))
          .toList(),
    );
  }

  @override
  Future<void> establishSession(String peerUsername, BundleDevice device) async {
    await _c.establishSession(
      peerUsername: peerUsername,
      peerDeviceId: device.deviceId,
      device: _toFrbBundle(device),
    );
  }

  @override
  Future<Ciphertext> encrypt(
      String peerUsername, int peerDeviceId, String plaintext) async {
    final ct = await _c.encrypt(
      peerUsername: peerUsername,
      peerDeviceId: peerDeviceId,
      plaintext: plaintext,
    );
    return Ciphertext(type: ct.msgType, body: ct.body);
  }

  @override
  Future<String> decrypt(
      String fromUsername, int fromDeviceId, Ciphertext ciphertext) async {
    return _c.decrypt(
      fromUsername: fromUsername,
      fromDeviceId: fromDeviceId,
      ciphertext: ffi.FrbCiphertext(msgType: ciphertext.type, body: ciphertext.body),
    );
  }

  SignedPreKeyPublic _spk(ffi.FrbSignedPreKey k) =>
      SignedPreKeyPublic(id: k.id, publicKey: k.publicKey, signature: k.signature);

  ffi.FrbBundleDevice _toFrbBundle(BundleDevice d) => ffi.FrbBundleDevice(
        deviceId: d.deviceId,
        registrationId: d.registrationId,
        identityKey: d.identityKey,
        signedPreKey: ffi.FrbSignedPreKey(
          id: d.signedPreKey.id,
          publicKey: d.signedPreKey.publicKey,
          signature: d.signedPreKey.signature,
        ),
        kyberPreKey: ffi.FrbSignedPreKey(
          id: d.kyberPreKey.id,
          publicKey: d.kyberPreKey.publicKey,
          signature: d.kyberPreKey.signature,
        ),
        oneTimePreKey: d.oneTimePreKey == null
            ? null
            : ffi.FrbOneTimePreKey(
                id: d.oneTimePreKey!.id,
                publicKey: d.oneTimePreKey!.publicKey,
              ),
      );
}
