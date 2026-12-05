import 'dart:async';
import 'dart:convert';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../config.dart';
import 'dto.dart';

/// Реалтайм-канал /ws. Транспорт; для секретных чатов содержимое серверу
/// недоступно (шифрблобы), для облачных — сервер пересылает сообщения.
///
/// Кадры сервера: {type:"ready"} | {type:"message",message} (E2E) |
///   {type:"cloud",message} (облачное).
/// Кадры клиента: {type:"ack",ids:[...]}.
class WsClient {
  final AppConfig config;
  WebSocketChannel? _channel;
  StreamSubscription? _sub;

  final _messages = StreamController<QueuedMessage>.broadcast();
  final _cloud = StreamController<CloudMessageDto>.broadcast();
  final _group = StreamController<GroupMessageDto>.broadcast();
  final _typing = StreamController<({String from, bool state})>.broadcast();
  final _reads = StreamController<({String from, String kind, int upTo})>.broadcast();
  final _call = StreamController<CallSignal>.broadcast();
  final _ready = StreamController<void>.broadcast();

  WsClient(this.config);

  /// Поток входящих зашифрованных (секретных) сообщений.
  Stream<QueuedMessage> get messages => _messages.stream;

  /// Поток входящих облачных сообщений (не-E2E).
  Stream<CloudMessageDto> get cloud => _cloud.stream;

  /// Поток входящих сообщений бесед/каналов (кадр {type:"group"}).
  Stream<GroupMessageDto> get group => _group.stream;

  /// Поток статусов «печатает» от собеседников: (from, state).
  Stream<({String from, bool state})> get typing => _typing.stream;

  /// Поток квитанций о прочтении: (from — собеседник, kind, upTo — до какого
  /// времени прочитаны мои сообщения в этом диалоге).
  Stream<({String from, String kind, int upTo})> get reads => _reads.stream;

  /// Поток сигналинга звонков (кадры call:*).
  Stream<CallSignal> get call => _call.stream;

  /// Сигнал, что сервер принял соединение и готов (кадр "ready").
  Stream<void> get ready => _ready.stream;

  bool get isConnected => _channel != null;

  Future<void> connect({required String token, required int deviceId}) async {
    await disconnect();
    final uri = config.wsUri(token: token, deviceId: deviceId);
    final channel = WebSocketChannel.connect(uri);
    _channel = channel;
    await channel.ready;
    _sub = channel.stream.listen(
      _onFrame,
      onDone: _onDone,
      onError: (_) => _onDone(),
      cancelOnError: false,
    );
  }

  void _onFrame(dynamic raw) {
    final Object? decoded;
    try {
      decoded = jsonDecode(raw as String);
    } catch (_) {
      return; // игнорируем некорректные кадры
    }
    if (decoded is! Map<String, dynamic>) return;
    final type = decoded['type'];
    // Сигналинг звонков: общий префикс call:* (invite/answer/ice/reject/hangup/unavailable).
    if (type is String && type.startsWith('call:')) {
      _call.add(CallSignal.fromJson(decoded));
      return;
    }
    switch (type) {
      case 'ready':
        _ready.add(null);
      case 'message':
        final m = decoded['message'];
        if (m is Map<String, dynamic>) {
          _messages.add(QueuedMessage.fromJson(m));
        }
      case 'cloud':
        final m = decoded['message'];
        if (m is Map<String, dynamic>) {
          _cloud.add(CloudMessageDto.fromJson(m));
        }
      case 'group':
        final m = decoded['message'];
        if (m is Map<String, dynamic>) {
          _group.add(GroupMessageDto.fromJson(m));
        }
      case 'typing':
        final from = decoded['from'];
        if (from is String) {
          _typing.add((from: from, state: decoded['state'] == true));
        }
      case 'read':
        final from = decoded['from'];
        if (from is String) {
          _reads.add((
            from: from,
            kind: (decoded['kind'] as String?) ?? 'cloud',
            upTo: (decoded['upTo'] as num?)?.toInt() ?? 0,
          ));
        }
    }
  }

  /// Подтвердить доставку — сервер удалит сообщения из очереди.
  void ack(List<String> ids) {
    final ch = _channel;
    if (ch == null || ids.isEmpty) return;
    ch.sink.add(jsonEncode({'type': 'ack', 'ids': ids}));
  }

  /// Сообщить собеседнику статус «печатает» (эфемерно, не хранится).
  void sendTyping(String to, bool state) {
    _channel?.sink.add(jsonEncode({'type': 'typing', 'to': to, 'state': state}));
  }

  /// Отправить произвольный кадр (например, сигналинг звонка call:*).
  void sendFrame(Map<String, dynamic> frame) {
    _channel?.sink.add(jsonEncode(frame));
  }

  void _onDone() {
    _channel = null;
  }

  Future<void> disconnect() async {
    await _sub?.cancel();
    _sub = null;
    await _channel?.sink.close();
    _channel = null;
  }

  Future<void> dispose() async {
    await disconnect();
    await _messages.close();
    await _cloud.close();
    await _group.close();
    await _typing.close();
    await _reads.close();
    await _call.close();
    await _ready.close();
  }
}
