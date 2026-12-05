// WIP: недоделано
import 'dart:convert';
import 'package:http/http.dart' as http;

import '../config.dart';
import 'dto.dart';

/// Ошибка обращения к gateway: код, машинный error и человекочитаемое сообщение.
class ApiException implements Exception {
  final int statusCode;
  final String error;
  final String message;

  const ApiException(this.statusCode, this.error, this.message);

  @override
  String toString() => 'ApiException($statusCode $error): $message';
}

/// REST-клиент gateway. Держит текущий access-токен и проставляет Bearer.
/// Транспорт «глупый»: только HTTP, никакой крипты — шифрблобы приходят готовыми.
class ApiClient {
  final AppConfig config;
  final http.Client _http;

  /// Текущий access-токен (Bearer). Устанавливается [Session] после входа.
  String? accessToken;

  ApiClient(this.config, {http.Client? httpClient})
    : _http = httpClient ?? http.Client();

  Uri _uri(String path) => Uri.parse('${config.serverBaseUrl}$path');

  Map<String, String> _headers({bool auth = false}) => {
    'content-type': 'application/json',
    if (auth && accessToken != null) 'authorization': 'Bearer $accessToken',
  };

  Future<Map<String, dynamic>> _decode(http.Response res) async {
    final body = res.body.isEmpty
        ? <String, dynamic>{}
        : jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 200 && res.statusCode < 300) return body;
    throw ApiException(
      res.statusCode,
      (body['error'] as String?) ?? 'HTTP_${res.statusCode}',
      (body['message'] as String?) ?? 'Ошибка запроса.',
    );
  }

  Future<Map<String, dynamic>> _post(
    String path,
    Object body, {
    bool auth = false,
  }) async {
    final res = await _http.post(
      _uri(path),
      headers: _headers(auth: auth),
      body: jsonEncode(body),
    );
    return _decode(res);
  }

  Future<Map<String, dynamic>> _get(String path, {bool auth = false}) async {
    final res = await _http.get(_uri(path), headers: _headers(auth: auth));
    return _decode(res);
  }

  Future<Map<String, dynamic>> _put(
    String path,
    Object body, {
    bool auth = false,
  }) async {
    final res = await _http.put(
      _uri(path),
      headers: _headers(auth: auth),
      body: jsonEncode(body),
    );
    return _decode(res);
  }

  // --- аутентификация ---

  Future<RegisterResult> register({
    required String inviteCode,
    required String username,
    required String password,
  }) async {
    final j = await _post('/auth/register', {
      'inviteCode': inviteCode,
      'username': username,
      'password': password,
    });
    return RegisterResult.fromJson(j);
  }

  Future<TokenPair> confirmTotp({
    required String username,
    required String password,
    required String code,
  }) async {
    final j = await _post('/auth/totp/confirm', {
      'username': username,
      'password': password,
      'code': code,
    });
    return TokenPair.fromJson(j);
  }

  Future<TokenPair> login({
    required String username,
    required String password,
    String? totp,
  }) async {
    final j = await _post('/auth/login', {
      'username': username,
      'password': password,
      'totp': ?totp,
    });
    return TokenPair.fromJson(j);
  }

  // --- ключи / устройства ---

  /// Публикация бандла устройства. Возвращает назначенный сервером deviceId.
  Future<int> publishKeys(RegistrationPayload payload) async {
    final j = await _post('/keys', payload.toJson(), auth: true);
    return j['deviceId'] as int;
  }

  /// Получить бандлы получателя (одноразовый prekey каждого устройства тратится).
  Future<PeerBundle> fetchBundle(String username) async {
    final j = await _get('/keys/$username', auth: true);
    return PeerBundle.fromJson(j);
  }

  // --- сообщения ---

  /// Положить шифрблоб в очередь получателя. Возвращает id и факт онлайн-доставки.
  Future<({String id, bool delivered})> sendMessage({
    required String toUsername,
    required int toDeviceId,
    required int fromDeviceId,
    required Ciphertext ciphertext,
  }) async {
    final j = await _post('/messages', {
      'toUsername': toUsername,
      'toDeviceId': toDeviceId,
      'fromDeviceId': fromDeviceId,
      'ciphertextType': ciphertext.type,
      'ciphertext': ciphertext.body,
    }, auth: true);
    return (id: j['id'] as String, delivered: j['delivered'] as bool);
  }

  /// Забрать очередь для своего устройства (резерв/синхронизация поверх WS).
  Future<List<QueuedMessage>> fetchMessages(int deviceId) async {
    final j = await _get('/messages?deviceId=$deviceId', auth: true);
    return (j['messages'] as List)
        .map((m) => QueuedMessage.fromJson(m as Map<String, dynamic>))
        .toList();
  }

  /// Подтвердить доставку — сервер удалит сообщения из очереди.
  Future<void> ackMessages(int deviceId, List<String> ids) async {
    if (ids.isEmpty) return;
    await _post('/messages/ack', {
      'deviceId': deviceId,
      'ids': ids,
    }, auth: true);
  }

  // --- облачные чаты (не-E2E; сервер хранит текст) ---

  /// Отправить облачное сообщение. Возвращает id и время.
  Future<({String id, int createdAt})> sendCloud({
    required String toUsername,
    required String text,
  }) async {
    final j = await _post(
      '/cloud/messages',
      {'toUsername': toUsername, 'text': text},
      auth: true,
    );
    return (id: j['id'] as String, createdAt: (j['createdAt'] as num).toInt());
  }

  /// Синхронизация: все облачные сообщения пользователя.
  Future<List<CloudMessageDto>> cloudSync() async {
    final j = await _get('/cloud/sync', auth: true);
    return (j['messages'] as List)
        .map((m) => CloudMessageDto.fromJson(m as Map<String, dynamic>))
        .toList();
  }

  // --- медиа (сырые шифрблобы; сервер содержимого не видит) ---

  /// Загрузить шифрблоб (octet-stream). Возвращает id на сервере.
  Future<String> uploadMedia(List<int> bytes) async {
    final res = await _http.post(
      _uri('/media'),
      headers: {
        'content-type': 'application/octet-stream',
        if (accessToken != null) 'authorization': 'Bearer $accessToken',
      },
      body: bytes,
    );
    final j = await _decode(res);
    return j['id'] as String;
  }

  /// Скачать шифрблоб по id (сырые байты).
  Future<List<int>> downloadMedia(String id) async {
    final res = await _http.get(
      _uri('/media/$id'),
      headers: {
        if (accessToken != null) 'authorization': 'Bearer $accessToken',
      },
    );
    if (res.statusCode >= 200 && res.statusCode < 300) return res.bodyBytes;
    throw ApiException(res.statusCode, 'HTTP_${res.statusCode}', 'Не удалось скачать медиа.');
  }

  // --- профили и поиск людей ---

  /// Поиск пользователей по началу @юзернейма.
  Future<List<PublicProfile>> searchUsers(String query, {int limit = 20}) async {
    final q = Uri.encodeQueryComponent(query);
    final j = await _get('/users/search?q=$q&limit=$limit', auth: true);
    return (j['users'] as List)
        .map((u) => PublicProfile.fromJson(u as Map<String, dynamic>))
        .toList();
  }

  /// Публичный профиль пользователя.
  Future<PublicProfile> getPublicProfile(String username) async {
    final j = await _get('/users/$username', auth: true);
    return PublicProfile.fromJson(j);
  }

  /// Свой профиль (с приватными настройками).
  Future<MyProfile> getMyProfile() async {
    final j = await _get('/me/profile', auth: true);
    return MyProfile.fromJson(j);
  }

  /// Обновить свой профиль (передаются только изменяемые поля).
  Future<void> updateMyProfile({
    String? displayName,
    String? bio,
    String? avatarMediaId,
    String? avatarPrivacy,
    String? bannerMediaId,
    String? accentColor,
    List<ShowcaseItem>? showcase,
    String? phone,
  }) async {
    await _put('/me/profile', {
      'displayName': ?displayName,
      'bio': ?bio,
      'avatarMediaId': ?avatarMediaId,
      'avatarPrivacy': ?avatarPrivacy,
      'bannerMediaId': ?bannerMediaId,
      'accentColor': ?accentColor,
      'phone': ?phone,
      if (showcase != null) 'showcase': showcase.map((s) => s.toJson()).toList(),
    }, auth: true);
  }

  // --- контакты ---

  /// Добавить/обновить контакт: приватное имя + открыть ли телефон (sharePhone).
  Future<void> addContact(
    String username, {
    String? firstName,
    String? lastName,
    bool sharePhone = false,
  }) async {
    await _post('/contacts', {
      'username': username,
      'firstName': ?firstName,
      'lastName': ?lastName,
      'sharePhone': sharePhone,
    }, auth: true);
  }

  /// Удалить контакт.
  Future<void> removeContact(String username) async {
    final res = await _http.delete(_uri('/contacts/$username'), headers: _headers(auth: true));
    if (res.statusCode >= 200 && res.statusCode < 300) return;
    await _decode(res);
  }

  /// Поиск по тексту в сообщениях (облачные 1:1 + беседы/каналы пользователя).
  Future<MessageSearchResults> searchMessages(String query, {int limit = 30}) async {
    final q = Uri.encodeQueryComponent(query);
    final j = await _get('/search/messages?q=$q&limit=$limit', auth: true);
    return MessageSearchResults.fromJson(j);
  }

  // --- беседы и каналы (cloud) ---

  /// Создать беседу/канал. Возвращает созданную беседу.
  Future<ConversationDto> createConversation({
    required String kind, // "group" | "channel"
    required String title,
    List<String> members = const [],
  }) async {
    final j = await _post('/conversations', {
      'kind': kind,
      'title': title,
      if (members.isNotEmpty) 'members': members,
    }, auth: true);
    return ConversationDto.fromJson(j['conversation'] as Map<String, dynamic>);
  }

  /// Список моих бесед/каналов (с моей ролью).
  Future<List<ConversationDto>> listConversations() async {
    final j = await _get('/conversations', auth: true);
    return (j['conversations'] as List)
        .map((c) => ConversationDto.fromJson(c as Map<String, dynamic>))
        .toList();
  }

  /// Участники беседы/канала.
  Future<List<ConversationMemberDto>> conversationMembers(String convId) async {
    final j = await _get('/conversations/$convId', auth: true);
    return ((j['members'] as List?) ?? const [])
        .map((m) => ConversationMemberDto.fromJson(m as Map<String, dynamic>))
        .toList();
  }

  /// Добавить участника / сменить роль (owner/admin).
  Future<void> addConversationMember(String convId, String username, {String? role}) async {
    await _post('/conversations/$convId/members', {
      'username': username,
      'role': ?role,
    }, auth: true);
  }

  /// Удалить участника (или выйти, указав себя).
  Future<void> removeConversationMember(String convId, String username) async {
    final res = await _http.delete(
      _uri('/conversations/$convId/members/$username'),
      headers: _headers(auth: true),
    );
    if (res.statusCode >= 200 && res.statusCode < 300) return;
    await _decode(res); // бросит ApiException с телом ошибки
  }

  /// История беседы/канала (курсорная пагинация: before — createdAt).
  Future<List<GroupMessageDto>> conversationMessages(
    String convId, {
    int? before,
    int limit = 50,
  }) async {
    final q = StringBuffer('?limit=$limit');
    if (before != null) q.write('&before=$before');
    final j = await _get('/conversations/$convId/messages$q', auth: true);
    return (j['messages'] as List)
        .map((m) => GroupMessageDto.fromJson(m as Map<String, dynamic>))
        .toList();
  }

  /// Отправить сообщение в беседу/канал. Возвращает id и время.
  Future<({String id, int createdAt})> sendConversationMessage(
    String convId, {
    String? text,
  }) async {
    final j = await _post('/conversations/$convId/messages', {
      'text': ?text,
    }, auth: true);
    return (id: j['id'] as String, createdAt: (j['createdAt'] as num).toInt());
  }

  // --- звонки (сигналинг идёт по WebSocket) ---

  /// ICE-серверы (STUN/TURN) для настройки WebRTC. Формат RTCIceServer —
  /// готов к передаче в конфиг RTCPeerConnection.
  Future<List<Map<String, dynamic>>> getCallConfig() async {
    final j = await _get('/calls/config', auth: true);
    return ((j['iceServers'] as List?) ?? const [])
        .map((e) => (e as Map).cast<String, dynamic>())
        .toList();
  }

  // --- настройки (уведомления + приватность) ---

  /// Текущие настройки пользователя.
  Future<UserSettings> getSettings() async {
    final j = await _get('/me/settings', auth: true);
    return UserSettings.fromJson(j);
  }

  /// Обновить настройки (передаются только изменяемые поля). Возвращает итоговые.
  Future<UserSettings> updateSettings({
    bool? dm,
    bool? groups,
    bool? channels,
    bool? sound,
    bool? push,
    Map<String, PrivacyRule>? privacy,
  }) async {
    final notifications = <String, dynamic>{
      'dm': ?dm,
      'groups': ?groups,
      'channels': ?channels,
      'sound': ?sound,
      'push': ?push,
    };
    final body = <String, dynamic>{
      if (notifications.isNotEmpty) 'notifications': notifications,
      if (privacy != null && privacy.isNotEmpty)
        'privacy': privacy.map((k, r) => MapEntry(k, r.toJson())),
    };
    final j = await _put('/me/settings', body, auth: true);
    return UserSettings.fromJson(j);
  }

  void close() => _http.close();
}
