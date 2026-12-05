import 'dart:convert';

/// Конверт сообщения, передаваемый ВНУТРИ E2E-шифртекста (libsignal шифрует
/// именно эту строку). Различает обычный текст и медиа-вложение.
sealed class MessageEnvelope {
  /// Сериализовать для передачи (эта строка затем шифруется libsignal).
  String encode();

  /// Разобрать расшифрованную строку. Если это не наш JSON-конверт — трактуем
  /// как обычный текст (обратная совместимость со старыми сообщениями).
  static MessageEnvelope decode(String s) {
    try {
      final j = jsonDecode(s);
      if (j is Map<String, dynamic> && j['t'] is String) {
        switch (j['t'] as String) {
          case 'text':
            return TextEnvelope(j['body'] as String? ?? '');
          case 'media':
            return MediaEnvelope(
              mediaId: j['mediaId'] as String,
              key: j['key'] as String,
              name: j['name'] as String? ?? 'файл',
              mime: j['mime'] as String? ?? 'application/octet-stream',
              size: (j['size'] as num?)?.toInt() ?? 0,
            );
        }
      }
    } catch (_) {
      // не JSON / неполный конверт — это просто текст
    }
    return TextEnvelope(s);
  }
}

/// Текстовое сообщение.
class TextEnvelope extends MessageEnvelope {
  final String body;
  TextEnvelope(this.body);

  @override
  String encode() => jsonEncode({'t': 'text', 'body': body});
}

/// Медиа-вложение: ссылка на шифрблоб на сервере + ключ для расшифровки.
class MediaEnvelope extends MessageEnvelope {
  final String mediaId;
  final String key; // base64-ключ файла
  final String name;
  final String mime;
  final int size;

  MediaEnvelope({
    required this.mediaId,
    required this.key,
    required this.name,
    required this.mime,
    required this.size,
  });

  bool get isImage => mime.startsWith('image/');

  @override
  String encode() => jsonEncode({
        't': 'media',
        'mediaId': mediaId,
        'key': key,
        'name': name,
        'mime': mime,
        'size': size,
      });
}
