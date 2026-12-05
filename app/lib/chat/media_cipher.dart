import 'dart:convert';

import 'package:cryptography/cryptography.dart';

/// Результат шифрования файла: шифрблоб (nonce+cipher+mac) и ключ файла (base64).
/// Блоб загружается на сервер, ключ уходит получателю ВНУТРИ E2E-сообщения.
class EncryptedMedia {
  final List<int> bytes;
  final String keyBase64;
  const EncryptedMedia(this.bytes, this.keyBase64);
}

/// Шифрование медиа: каждый файл — свой случайный ключ AES-256-GCM
/// (библиотека `cryptography`, свою крипту не пишем). Сервер видит только блоб.
class MediaCipher {
  static final AesGcm _algo = AesGcm.with256bits();

  static Future<EncryptedMedia> encrypt(List<int> plain) async {
    final key = await _algo.newSecretKey();
    final box = await _algo.encrypt(plain, secretKey: key);
    final keyBytes = await key.extractBytes();
    return EncryptedMedia(
      <int>[...box.nonce, ...box.cipherText, ...box.mac.bytes],
      base64Encode(keyBytes),
    );
  }

  static Future<List<int>> decrypt(List<int> blob, String keyBase64) async {
    const macLen = 16; // GCM tag
    final nonceLen = _algo.nonceLength; // 12
    if (blob.length < nonceLen + macLen) {
      throw ArgumentError('Слишком короткий блоб');
    }
    final nonce = blob.sublist(0, nonceLen);
    final mac = blob.sublist(blob.length - macLen);
    final cipher = blob.sublist(nonceLen, blob.length - macLen);
    return _algo.decrypt(
      SecretBox(cipher, nonce: nonce, mac: Mac(mac)),
      secretKey: SecretKey(base64Decode(keyBase64)),
    );
  }
}
