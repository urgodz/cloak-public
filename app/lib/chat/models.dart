import 'package:flutter/material.dart';

/// Тип чата: облачный (сервер хранит текст, синхронизация) или секретный (E2E).
enum ChatKind { cloud, secret }

/// Ссылка на медиа-вложение (блоб на сервере + ключ для расшифровки).
class MediaRef {
  final String mediaId;
  final String key; // base64-ключ файла
  final String name;
  final String mime;
  final int size;

  const MediaRef({
    required this.mediaId,
    required this.key,
    required this.name,
    required this.mime,
    required this.size,
  });

  bool get isImage => mime.startsWith('image/');

  Map<String, dynamic> toJson() =>
      {'id': mediaId, 'k': key, 'n': name, 'm': mime, 's': size};

  factory MediaRef.fromJson(Map<String, dynamic> j) => MediaRef(
        mediaId: j['id'] as String,
        key: j['k'] as String,
        name: j['n'] as String,
        mime: j['m'] as String,
        size: (j['s'] as num).toInt(),
      );
}

/// Одно сообщение в переписке (уже расшифрованное, для отображения).
/// Текстовое — [text]; медиа — [media] (текст может быть подписью/пустым).
class ChatMessage {
  final String text;
  final bool outgoing;
  final DateTime time;
  final MediaRef? media;

  /// id сообщения (для облачных — серверный id, для дедупликации). null у E2E.
  final String? id;

  ChatMessage({
    required this.text,
    required this.outgoing,
    required this.time,
    this.media,
    this.id,
  });

  String get hhmm =>
      '${time.hour.toString().padLeft(2, '0')}:${time.minute.toString().padLeft(2, '0')}';

  /// Краткое представление для списка чатов.
  String get preview =>
      media != null ? (media!.isImage ? 'Фото' : 'Файл: ${media!.name}') : text;

  Map<String, dynamic> toJson() => {
        't': text,
        'o': outgoing,
        'ts': time.millisecondsSinceEpoch,
        if (media != null) 'md': media!.toJson(),
        if (id != null) 'id': id,
      };

  factory ChatMessage.fromJson(Map<String, dynamic> j) => ChatMessage(
        text: j['t'] as String,
        outgoing: j['o'] as bool,
        time: DateTime.fromMillisecondsSinceEpoch(j['ts'] as int),
        media: j['md'] != null
            ? MediaRef.fromJson(j['md'] as Map<String, dynamic>)
            : null,
        id: j['id'] as String?,
      );
}

/// Диалог 1:1 с конкретным собеседником. С одним человеком может быть и
/// облачный, и секретный чат одновременно (как в Telegram) — это разные диалоги.
class Conversation {
  final String peerUsername;
  final ChatKind kind;
  final List<ChatMessage> messages = [];

  /// Настройка секретного чата: разрешено ли сохранять (скачивать) изображения.
  /// По умолчанию ВЫКЛ — хардлок: из секретного чата картинку не сохранить.
  /// Для облачных чатов не используется (там скачивание разрешено всегда).
  bool allowImageDownload = false;

  /// Чат в архиве (скрыт из основного списка, лежит под строкой «Архив»).
  bool archived = false;

  /// Чат закреплён вверху списка.
  bool pinned = false;

  /// Имя папки, в которую свёрнут чат (null — вне папок). Папка — это группа
  /// чатов с одинаковым folderName (создаётся перетаскиванием чата на чат).
  String? folderName;

  /// Сколько входящих сообщений не прочитано (для бейджа на чате).
  int unread = 0;

  /// До какого времени (ms) собеседник прочитал МОИ сообщения. Своё сообщение
  /// считается прочитанным, если его время <= peerReadUpTo (тогда точка гаснет).
  int peerReadUpTo = 0;

  Conversation(this.peerUsername, {this.kind = ChatKind.cloud});

  /// Показывать ли точку «не прочитано» у исходящего сообщения [m].
  bool isUnreadOutgoing(ChatMessage m) =>
      m.outgoing && m.time.millisecondsSinceEpoch > peerReadUpTo;

  bool get isSecret => kind == ChatKind.secret;

  /// Можно ли сохранять медиа в этом чате (облачные — да; секретные — по настройке).
  bool get canDownloadMedia => kind == ChatKind.cloud || allowImageDownload;

  /// Уникальный ключ диалога (тип + собеседник).
  String get key => keyFor(kind, peerUsername);
  static String keyFor(ChatKind kind, String peer) => '${kind.name}:$peer';

  Map<String, dynamic> toJson() => {
        'peer': peerUsername,
        'kind': kind.name,
        'dl': allowImageDownload,
        if (archived) 'ar': true,
        if (pinned) 'pn': true,
        if (folderName != null) 'fld': folderName,
        if (unread > 0) 'un': unread,
        if (peerReadUpTo > 0) 'rd': peerReadUpTo,
        'msgs': messages.map((m) => m.toJson()).toList(),
      };

  factory Conversation.fromJson(Map<String, dynamic> j) {
    final kind = (j['kind'] == 'secret') ? ChatKind.secret : ChatKind.cloud;
    final c = Conversation(j['peer'] as String, kind: kind);
    c.allowImageDownload = j['dl'] == true;
    c.archived = j['ar'] == true;
    c.pinned = j['pn'] == true;
    c.folderName = j['fld'] as String?;
    c.unread = (j['un'] as num?)?.toInt() ?? 0;
    c.peerReadUpTo = (j['rd'] as num?)?.toInt() ?? 0;
    for (final m in (j['msgs'] as List)) {
      c.messages.add(ChatMessage.fromJson(m as Map<String, dynamic>));
    }
    return c;
  }

  ChatMessage? get last => messages.isEmpty ? null : messages.last;

  /// Инициалы для аватара (первые буквы).
  String get initials {
    final u = peerUsername.trim();
    if (u.isEmpty) return '?';
    return u.length >= 2
        ? u.substring(0, 2).toUpperCase()
        : u.substring(0, 1).toUpperCase();
  }

  /// Детерминированный цвет аватара из имени.
  Color get color {
    const palette = [
      Color(0xFFD4537E),
      Color(0xFF1D9E75),
      Color(0xFF6C5CE7),
      Color(0xFF378ADD),
      Color(0xFFD85A30),
      Color(0xFFBA7517),
      Color(0xFFA29BFE),
    ];
    var hash = 0;
    for (final c in peerUsername.codeUnits) {
      hash = (hash * 31 + c) & 0x7fffffff;
    }
    return palette[hash % palette.length];
  }
}
