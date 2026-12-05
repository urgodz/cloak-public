import 'dart:convert';

import 'package:cloak/chat/media_cipher.dart';
import 'package:cloak/chat/message_envelope.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('MediaCipher: файл шифруется и расшифровывается своим ключом', () async {
    final plain = List<int>.generate(5000, (i) => i % 256);
    final enc = await MediaCipher.encrypt(plain);

    // Блоб не равен исходнику и не содержит его как есть.
    expect(enc.bytes.length, greaterThan(plain.length));
    expect(enc.keyBase64, isNotEmpty);

    final back = await MediaCipher.decrypt(enc.bytes, enc.keyBase64);
    expect(back, equals(plain));
  });

  test('MediaCipher: чужой ключ не расшифровывает', () async {
    final enc = await MediaCipher.encrypt([1, 2, 3, 4, 5]);
    final wrongKey = base64Encode(List<int>.filled(32, 9));
    expect(() => MediaCipher.decrypt(enc.bytes, wrongKey), throwsA(anything));
  });

  test('MessageEnvelope: текст round-trip', () {
    final e = TextEnvelope('привет');
    final decoded = MessageEnvelope.decode(e.encode());
    expect(decoded, isA<TextEnvelope>());
    expect((decoded as TextEnvelope).body, 'привет');
  });

  test('MessageEnvelope: медиа round-trip', () {
    final e = MediaEnvelope(
      mediaId: 'a' * 32,
      key: 'KEYB64',
      name: 'photo.jpg',
      mime: 'image/jpeg',
      size: 1234,
    );
    final decoded = MessageEnvelope.decode(e.encode());
    expect(decoded, isA<MediaEnvelope>());
    final m = decoded as MediaEnvelope;
    expect(m.mediaId, 'a' * 32);
    expect(m.isImage, isTrue);
    expect(m.size, 1234);
  });

  test('MessageEnvelope: legacy plain string → текст', () {
    final decoded = MessageEnvelope.decode('просто старый текст');
    expect(decoded, isA<TextEnvelope>());
    expect((decoded as TextEnvelope).body, 'просто старый текст');
  });
}
