import 'dart:async';

import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import '../api/dto.dart';
import '../api/ws_client.dart';
import '../crypto/signal_engine.dart';
import '../platform_support.dart';
import '../store/history_store.dart';
import 'media_cipher.dart';
import 'message_envelope.dart';
import 'models.dart';

/// Логика мессенджера: облачные (не-E2E) и секретные (E2E) диалоги.
///
/// Облачные — текст хранится/синхронизируется сервером. Секретные — libsignal
/// (X3DH+PQXDH+Double Ratchet), сервер видит только шифрблоб. Диалоги
/// идентифицируются ключом `${kind}:${peer}` — с одним человеком может быть и
/// облачный, и секретный чат одновременно.
class ChatService extends ChangeNotifier {
  final ApiClient api;
  final WsClient ws;
  final SignalEngine crypto;
  final String myUsername;
  final int myDeviceId;

  /// Вызывается после операций, меняющих E2E-состояние (сессия/ratchet).
  final Future<void> Function()? onStateChanged;

  /// Шифрованное локальное хранилище истории (переживает перезапуск).
  final HistoryStore? history;

  final Map<String, Conversation> _conversations = {}; // ключ: "${kind}:${peer}"
  final Map<String, List<int>> _peerDevices = {}; // peer -> deviceIds с сессией
  final Map<String, Uint8List> _mediaCache = {}; // mediaId -> расшифрованные байты
  StreamSubscription<QueuedMessage>? _sub;
  StreamSubscription<CloudMessageDto>? _cloudSub;
  StreamSubscription<({String from, bool state})>? _typingSub;
  StreamSubscription<({String from, String kind, int upTo})>? _readsSub;
  String? lastError;

  /// Ключ открытого сейчас диалога — в нём входящие сразу читаются.
  String? _activeKey;

  /// Кэш публичного профиля собеседников (username в нижнем регистре).
  final Map<String, String?> _peerAvatars = {};
  final Map<String, bool> _peerOnline = {};
  final Map<String, String?> _peerNames = {}; // приватное имя из контакта
  final Set<String> _fetchingPeers = {};

  /// Кэшированный id аватара собеседника (null — нет/скрыт/ещё не загружен).
  String? peerAvatarId(String username) => _peerAvatars[username.toLowerCase()];

  /// Кэшированный статус «в сети» собеседника.
  bool peerOnline(String username) => _peerOnline[username.toLowerCase()] ?? false;

  /// Имя для показа: приватное имя из контакта (если задано) или @юзернейм.
  String peerDisplay(String username) {
    final name = _peerNames[username.toLowerCase()];
    return (name != null && name.isNotEmpty) ? name : username;
  }

  /// Лениво подгрузить публичный профиль собеседника (аватар + онлайн), один раз.
  void ensurePeerProfile(String username) {
    final key = username.toLowerCase();
    if (_peerAvatars.containsKey(key) || _fetchingPeers.contains(key)) return;
    _fetchPeerProfile(key, username);
  }

  /// Принудительно обновить профиль собеседника (для свежего онлайна в шапке).
  void refreshPeerProfile(String username) {
    final key = username.toLowerCase();
    if (_fetchingPeers.contains(key)) return;
    _fetchPeerProfile(key, username);
  }

  void _fetchPeerProfile(String key, String username) {
    _fetchingPeers.add(key);
    unawaited(() async {
      try {
        final p = await api.getPublicProfile(username);
        _peerAvatars[key] = p.avatarMediaId;
        _peerOnline[key] = p.online ?? false;
        _peerNames[key] = p.contact?.name;
      } catch (_) {
        _peerAvatars.putIfAbsent(key, () => null);
      } finally {
        _fetchingPeers.remove(key);
        notifyListeners();
      }
    }());
  }

  // «Печатает»: входящие статусы (с авто-сбросом) и исходящий троттлинг.
  final Map<String, bool> _peerTyping = {};
  final Map<String, Timer> _peerTypingTimers = {};
  String? _typingTo;
  Timer? _typingStop;
  Timer? _histTimer; // дебаунс сохранения истории (диск вне горячего пути)

  ChatService({
    required this.api,
    required this.ws,
    required this.crypto,
    required this.myUsername,
    required this.myDeviceId,
    this.onStateChanged,
    this.history,
  });

  /// Все диалоги по времени (без учёта архива/закрепления). Используется тестами.
  List<Conversation> get conversations {
    final list = _conversations.values.toList();
    list.sort(_byTime);
    return list;
  }

  /// Видимый список: без архивных, закреплённые сверху, далее по времени.
  List<Conversation> get visibleConversations {
    final list = _conversations.values.where((c) => !c.archived).toList();
    list.sort(_byPinThenTime);
    return list;
  }

  /// Архивные диалоги (по времени).
  List<Conversation> get archivedConversations {
    final list = _conversations.values.where((c) => c.archived).toList();
    list.sort(_byTime);
    return list;
  }

  /// Сколько диалогов в архиве (для строки «Архив N»).
  int get archivedCount => _conversations.values.where((c) => c.archived).length;

  static int _byTime(Conversation a, Conversation b) {
    final ta = a.last?.time.millisecondsSinceEpoch ?? 0;
    final tb = b.last?.time.millisecondsSinceEpoch ?? 0;
    return tb.compareTo(ta);
  }

  static int _byPinThenTime(Conversation a, Conversation b) {
    if (a.pinned != b.pinned) return a.pinned ? -1 : 1;
    return _byTime(a, b);
  }

  /// Архивировать/вернуть из архива. Архивный чат не может быть закреплён.
  void setArchived(Conversation conv, bool value) {
    conv.archived = value;
    if (value) conv.pinned = false;
    notifyListeners();
    _scheduleHistory();
  }

  /// Закрепить/открепить диалог вверху списка.
  void setPinned(Conversation conv, bool value) {
    conv.pinned = value;
    notifyListeners();
    _scheduleHistory();
  }

  /// Положить чат в папку (или убрать, если name == null/пусто).
  void setFolder(Conversation conv, String? name) {
    final n = name?.trim();
    conv.folderName = (n == null || n.isEmpty) ? null : n;
    notifyListeners();
    _scheduleHistory();
  }

  /// Переименовать папку (у всех её чатов).
  void renameFolder(String oldName, String newName) {
    final n = newName.trim();
    if (n.isEmpty || n == oldName) return;
    for (final c in _conversations.values) {
      if (c.folderName == oldName) c.folderName = n;
    }
    notifyListeners();
    _scheduleHistory();
  }

  Conversation getConversation(ChatKind kind, String peer) => _conversations
      .putIfAbsent(Conversation.keyFor(kind, peer), () => Conversation(peer, kind: kind));

  Conversation? conversationByKey(String key) => _conversations[key];

  /// Открыть (создать, если нужно) диалог.
  void openChat(ChatKind kind, String peer) {
    if (kind == ChatKind.secret && !secretChatsAvailable) {
      lastError = 'Секретные чаты доступны только на мобильных устройствах.';
      notifyListeners();
      return;
    }
    getConversation(kind, peer);
    notifyListeners();
  }

  /// Сообщить сервису, какой диалог открыт сейчас. В активном диалоге входящие
  /// сразу помечаются прочитанными и собеседнику уходит квитанция.
  void setActive(String? key) {
    _activeKey = key;
    if (key == null) return;
    final conv = _conversations[key];
    if (conv == null) return;
    refreshPeerProfile(conv.peerUsername); // свежий онлайн для шапки
    var changed = false;
    if (conv.unread != 0) {
      conv.unread = 0;
      changed = true;
    }
    _sendReadReceipt(conv);
    if (changed) {
      notifyListeners();
      _scheduleHistory();
    }
  }

  /// Отправить собеседнику квитанцию: «прочитал твои сообщения до этого момента».
  void _sendReadReceipt(Conversation conv) {
    final upTo = conv.last?.time.millisecondsSinceEpoch ?? DateTime.now().millisecondsSinceEpoch;
    ws.sendFrame({
      'type': 'read',
      'to': conv.peerUsername,
      'kind': conv.kind.name,
      'upTo': upTo,
    });
  }

  /// Пришла квитанция о прочтении — гасим точки у своих сообщений до upTo.
  void _onRead(({String from, String kind, int upTo}) ev) {
    final kind = ev.kind == 'secret' ? ChatKind.secret : ChatKind.cloud;
    final conv = _conversations[Conversation.keyFor(kind, ev.from)];
    if (conv == null) return;
    if (ev.upTo > conv.peerReadUpTo) {
      conv.peerReadUpTo = ev.upTo;
      notifyListeners();
      _scheduleHistory();
    }
  }

  /// Учесть входящее сообщение для непрочитанных: в активном диалоге — сразу
  /// прочитано (+квитанция), иначе +1 к счётчику.
  void _accountIncoming(Conversation conv) {
    if (conv.key == _activeKey) {
      conv.unread = 0;
      _sendReadReceipt(conv);
    } else {
      conv.unread++;
    }
  }

  /// Переключить настройку секретного чата «разрешить сохранение фото».
  void setAllowImageDownload(Conversation conv, bool value) {
    conv.allowImageDownload = value;
    notifyListeners();
    _scheduleHistory();
  }

  /// Загрузить историю, подписаться на входящие, синхронизировать облако.
  void start() {
    unawaited(_init());
  }

  Future<void> _init() async {
    if (history != null) {
      for (final c in await history!.load()) {
        _conversations[c.key] = c;
      }
      notifyListeners();
    }
    _sub = ws.messages.listen(_onIncoming);
    _cloudSub = ws.cloud.listen(_onCloud);
    _typingSub = ws.typing.listen(_onTyping);
    _readsSub = ws.reads.listen(_onRead);
    await _syncCloud();
    await _drainQueue();
  }

  Future<void> _saveHistory() async {
    if (history != null) await history!.save(_conversations.values.toList());
  }

  /// Дебаунс: сохраняем историю на диск не на каждом сообщении, а пачкой —
  /// чтобы перешифровка файла не висела на горячем пути отправки/приёма.
  void _scheduleHistory() {
    _histTimer?.cancel();
    _histTimer = Timer(const Duration(milliseconds: 500), () => unawaited(_saveHistory()));
  }

  // -------- «печатает» --------

  bool isPeerTyping(String peer) => _peerTyping[peer] ?? false;

  /// Сообщить, что мы печатаем собеседнику (троттлинг + авто-стоп через 3 c).
  void notifyTyping(String peer) {
    if (_typingTo != peer) {
      if (_typingTo != null) ws.sendTyping(_typingTo!, false);
      ws.sendTyping(peer, true);
      _typingTo = peer;
    }
    _typingStop?.cancel();
    _typingStop = Timer(const Duration(seconds: 3), _stopTyping);
  }

  void _stopTyping() {
    _typingStop?.cancel();
    _typingStop = null;
    final to = _typingTo;
    if (to != null) {
      ws.sendTyping(to, false);
      _typingTo = null;
    }
  }

  void _onTyping(({String from, bool state}) ev) {
    _peerTypingTimers[ev.from]?.cancel();
    if (ev.state) {
      _peerTyping[ev.from] = true;
      // Авто-сброс, если «стоп» потерялся.
      _peerTypingTimers[ev.from] = Timer(const Duration(seconds: 6), () {
        _peerTyping[ev.from] = false;
        notifyListeners();
      });
    } else {
      _peerTyping[ev.from] = false;
    }
    notifyListeners();
  }

  // -------- отправка --------

  /// Отправить текст в выбранный диалог (маршрутизация по типу).
  Future<void> sendText(Conversation conv, String text) async {
    if (text.trim().isEmpty) return;
    if (conv.kind == ChatKind.cloud) {
      await _sendCloud(conv, text);
    } else {
      await _sendSecret(
        conv,
        TextEnvelope(text),
        () => ChatMessage(text: text, outgoing: true, time: DateTime.now()),
      );
    }
  }

  /// Отправить файл. Пока поддержано в секретных (E2E) чатах; в облачных — позже.
  Future<void> sendMedia(Conversation conv, List<int> bytes, String name, String mime) async {
    if (conv.kind == ChatKind.cloud) {
      lastError = 'Файлы пока доступны только в секретных чатах.';
      notifyListeners();
      return;
    }
    lastError = null;
    String mediaId;
    EncryptedMedia enc;
    try {
      enc = await MediaCipher.encrypt(bytes);
      mediaId = await api.uploadMedia(enc.bytes);
    } on ApiException catch (e) {
      lastError = e.message;
      notifyListeners();
      return;
    } catch (e) {
      lastError = 'Не удалось загрузить файл: $e';
      notifyListeners();
      return;
    }
    _mediaCache[mediaId] = Uint8List.fromList(bytes);
    final ref = MediaRef(
        mediaId: mediaId, key: enc.keyBase64, name: name, mime: mime, size: bytes.length);
    await _sendSecret(
      conv,
      MediaEnvelope(
          mediaId: mediaId, key: enc.keyBase64, name: name, mime: mime, size: bytes.length),
      () => ChatMessage(text: '', outgoing: true, time: DateTime.now(), media: ref),
    );
  }

  Future<void> _sendCloud(Conversation conv, String text) async {
    lastError = null;
    _stopTyping();
    try {
      final res = await api.sendCloud(toUsername: conv.peerUsername, text: text);
      _addUnique(
        conv,
        ChatMessage(
          id: res.id,
          text: text,
          outgoing: true,
          time: DateTime.fromMillisecondsSinceEpoch(res.createdAt),
        ),
      );
      notifyListeners();
      _scheduleHistory();
    } on ApiException catch (e) {
      lastError = e.message;
      notifyListeners();
    } catch (e) {
      lastError = 'Не удалось отправить: $e';
      notifyListeners();
    }
  }

  /// Отправка E2E-конверта всем устройствам получателя (секретный чат).
  Future<void> _sendSecret(
      Conversation conv, MessageEnvelope env, ChatMessage Function() local) async {
    final peer = conv.peerUsername;
    lastError = null;
    _stopTyping();
    conv.messages.add(local()); // оптимистично: сообщение появляется мгновенно
    notifyListeners();
    try {
      final devices = await _ensureSessions(peer);
      if (devices.isEmpty) {
        lastError = 'У получателя нет зарегистрированных устройств.';
        notifyListeners();
        return;
      }
      final payload = env.encode();
      for (final deviceId in devices) {
        final ct = await crypto.encrypt(peer, deviceId, payload);
        await api.sendMessage(
          toUsername: peer,
          toDeviceId: deviceId,
          fromDeviceId: myDeviceId,
          ciphertext: ct,
        );
      }
      await onStateChanged?.call();
      _scheduleHistory();
    } on ApiException catch (e) {
      lastError = e.message;
      notifyListeners();
    } catch (e) {
      lastError = 'Не удалось отправить: $e';
      notifyListeners();
    }
  }

  // -------- приём --------

  Future<void> _syncCloud() async {
    try {
      for (final m in await api.cloudSync()) {
        _applyCloud(m);
      }
      notifyListeners();
      _scheduleHistory();
    } catch (_) {
      // облако опционально — реалтайм/повторный sync дополнят
    }
  }

  void _onCloud(CloudMessageDto m) {
    _applyCloud(m);
    notifyListeners();
    _scheduleHistory();
  }

  void _applyCloud(CloudMessageDto m) {
    final mine = m.fromUsername.toLowerCase() == myUsername.toLowerCase();
    final peer = mine ? m.toUsername : m.fromUsername;
    final conv = getConversation(ChatKind.cloud, peer);
    final added = _addUnique(
      conv,
      ChatMessage(
        id: m.id,
        text: m.body,
        outgoing: mine,
        time: DateTime.fromMillisecondsSinceEpoch(m.createdAt),
      ),
    );
    if (added && !mine) _accountIncoming(conv);
  }

  /// Добавить сообщение, дедуплицируя по id (для облачных). true — если добавлено.
  bool _addUnique(Conversation conv, ChatMessage msg) {
    if (msg.id != null && conv.messages.any((x) => x.id == msg.id)) return false;
    conv.messages.add(msg);
    conv.messages.sort((a, b) => a.time.compareTo(b.time));
    return true;
  }

  Future<void> _onIncoming(QueuedMessage m) async {
    try {
      final plain = await crypto.decrypt(m.fromUsername, m.fromDeviceId, m.asCiphertext);
      final when = DateTime.fromMillisecondsSinceEpoch(m.createdAt);
      final env = MessageEnvelope.decode(plain);
      final msg = switch (env) {
        TextEnvelope(:final body) => ChatMessage(text: body, outgoing: false, time: when),
        MediaEnvelope(:final mediaId, :final key, :final name, :final mime, :final size) =>
          ChatMessage(
            text: '',
            outgoing: false,
            time: when,
            media: MediaRef(mediaId: mediaId, key: key, name: name, mime: mime, size: size),
          ),
      };
      final conv = getConversation(ChatKind.secret, m.fromUsername);
      conv.messages.add(msg);
      _accountIncoming(conv);
      // Сессия установлена расшифровкой PreKey-кадра — помечаем устройство известным.
      _peerDevices.putIfAbsent(m.fromUsername, () => [m.fromDeviceId]);
      ws.ack([m.id]);
      notifyListeners();
      await onStateChanged?.call();
      _scheduleHistory();
    } catch (e) {
      // Битый/непарсимый шифрблоб пропускаем, но подтверждаем, чтобы не зациклить.
      ws.ack([m.id]);
    }
  }

  /// Получить расшифрованные байты медиа (из кеша или скачать+расшифровать).
  Future<Uint8List> loadMedia(MediaRef ref) async {
    final cached = _mediaCache[ref.mediaId];
    if (cached != null) return cached;
    final blob = await api.downloadMedia(ref.mediaId);
    final bytes = Uint8List.fromList(await MediaCipher.decrypt(blob, ref.key));
    _mediaCache[ref.mediaId] = bytes;
    return bytes;
  }

  /// Установить сессии со всеми устройствами получателя (секретный чат).
  Future<List<int>> _ensureSessions(String peer) async {
    final cached = _peerDevices[peer];
    if (cached != null) return cached;
    final bundle = await api.fetchBundle(peer);
    final ids = <int>[];
    for (final device in bundle.devices) {
      await crypto.establishSession(peer, device);
      ids.add(device.deviceId);
    }
    _peerDevices[peer] = ids;
    return ids;
  }

  Future<void> _drainQueue() async {
    try {
      final pending = await api.fetchMessages(myDeviceId);
      for (final m in pending) {
        await _onIncoming(m);
      }
    } catch (_) {
      // Очередь также дренируется по WS при подключении — не критично.
    }
  }

  @override
  void dispose() {
    _histTimer?.cancel();
    _typingStop?.cancel();
    for (final t in _peerTypingTimers.values) {
      t.cancel();
    }
    unawaited(_saveHistory()); // финально сбрасываем накопленное на диск
    _sub?.cancel();
    _cloudSub?.cancel();
    _typingSub?.cancel();
    _readsSub?.cancel();
    super.dispose();
  }
}
