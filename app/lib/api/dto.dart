// WIP: недоделано
/// DTO протокола gateway. Формы строго повторяют контракт сервера
/// (server/src/auth, /keys, /messages) и эталонного клиента refclient.ts.
/// Никакой бизнес-логики — только (де)сериализация.
library;

/// Пара токенов, выдаётся /auth/totp/confirm и /auth/login.
class TokenPair {
  final String accessToken;
  final String refreshToken;

  const TokenPair({required this.accessToken, required this.refreshToken});

  factory TokenPair.fromJson(Map<String, dynamic> j) => TokenPair(
    accessToken: j['accessToken'] as String,
    refreshToken: j['refreshToken'] as String,
  );
}

/// Результат /auth/register: аккаунт создан, выдан TOTP-секрет для привязки 2FA.
class RegisterResult {
  final String userId;
  final String username;
  final String totpSecret;
  final String otpauthUrl;

  const RegisterResult({
    required this.userId,
    required this.username,
    required this.totpSecret,
    required this.otpauthUrl,
  });

  factory RegisterResult.fromJson(Map<String, dynamic> j) {
    final totp = j['totp'] as Map<String, dynamic>;
    return RegisterResult(
      userId: j['userId'] as String,
      username: j['username'] as String,
      totpSecret: totp['secret'] as String,
      otpauthUrl: totp['otpauthUrl'] as String,
    );
  }
}

/// Подписанный prekey (signed/kyber) — публичная часть, base64.
class SignedPreKeyPublic {
  final int id;
  final String publicKey;
  final String signature;

  const SignedPreKeyPublic({
    required this.id,
    required this.publicKey,
    required this.signature,
  });

  factory SignedPreKeyPublic.fromJson(Map<String, dynamic> j) =>
      SignedPreKeyPublic(
        id: j['id'] as int,
        publicKey: j['publicKey'] as String,
        signature: j['signature'] as String,
      );

  Map<String, dynamic> toJson() => {
    'id': id,
    'publicKey': publicKey,
    'signature': signature,
  };
}

/// Одноразовый prekey — публичная часть, base64.
class OneTimePreKeyPublic {
  final int id;
  final String publicKey;

  const OneTimePreKeyPublic({required this.id, required this.publicKey});

  factory OneTimePreKeyPublic.fromJson(Map<String, dynamic> j) =>
      OneTimePreKeyPublic(
        id: j['id'] as int,
        publicKey: j['publicKey'] as String,
      );

  Map<String, dynamic> toJson() => {'id': id, 'publicKey': publicKey};
}

/// Полезная нагрузка POST /keys — публикация бандла устройства.
class RegistrationPayload {
  final int registrationId;
  final String identityKey;
  final SignedPreKeyPublic signedPreKey;
  final SignedPreKeyPublic kyberPreKey;
  final List<OneTimePreKeyPublic> oneTimePreKeys;

  const RegistrationPayload({
    required this.registrationId,
    required this.identityKey,
    required this.signedPreKey,
    required this.kyberPreKey,
    required this.oneTimePreKeys,
  });

  Map<String, dynamic> toJson() => {
    'registrationId': registrationId,
    'identityKey': identityKey,
    'signedPreKey': signedPreKey.toJson(),
    'kyberPreKey': kyberPreKey.toJson(),
    'oneTimePreKeys': oneTimePreKeys.map((k) => k.toJson()).toList(),
  };
}

/// Бандл одного устройства получателя (вход X3DH/PQXDH для отправителя).
class BundleDevice {
  final int deviceId;
  final int registrationId;
  final String identityKey;
  final SignedPreKeyPublic signedPreKey;
  final SignedPreKeyPublic kyberPreKey;
  final OneTimePreKeyPublic? oneTimePreKey;

  const BundleDevice({
    required this.deviceId,
    required this.registrationId,
    required this.identityKey,
    required this.signedPreKey,
    required this.kyberPreKey,
    required this.oneTimePreKey,
  });

  factory BundleDevice.fromJson(Map<String, dynamic> j) => BundleDevice(
    deviceId: j['deviceId'] as int,
    registrationId: j['registrationId'] as int,
    identityKey: j['identityKey'] as String,
    signedPreKey: SignedPreKeyPublic.fromJson(
      j['signedPreKey'] as Map<String, dynamic>,
    ),
    kyberPreKey: SignedPreKeyPublic.fromJson(
      j['kyberPreKey'] as Map<String, dynamic>,
    ),
    oneTimePreKey: j['oneTimePreKey'] == null
        ? null
        : OneTimePreKeyPublic.fromJson(
            j['oneTimePreKey'] as Map<String, dynamic>,
          ),
  );
}

/// Ответ GET /keys/:username — все устройства получателя.
class PeerBundle {
  final String username;
  final List<BundleDevice> devices;

  const PeerBundle({required this.username, required this.devices});

  factory PeerBundle.fromJson(Map<String, dynamic> j) => PeerBundle(
    username: j['username'] as String,
    devices: (j['devices'] as List)
        .map((d) => BundleDevice.fromJson(d as Map<String, dynamic>))
        .toList(),
  );
}

/// Шифрблоб libsignal: тип кадра (PreKey/Whisper) + тело base64.
class Ciphertext {
  final int type;
  final String body;

  const Ciphertext({required this.type, required this.body});
}

/// Зашифрованное сообщение из очереди/реалтайма. Сервер его прочитать не может.
class QueuedMessage {
  final String id;
  final String fromUsername;
  final int fromDeviceId;
  final int ciphertextType;
  final String ciphertext;
  final int createdAt;

  const QueuedMessage({
    required this.id,
    required this.fromUsername,
    required this.fromDeviceId,
    required this.ciphertextType,
    required this.ciphertext,
    required this.createdAt,
  });

  factory QueuedMessage.fromJson(Map<String, dynamic> j) => QueuedMessage(
    id: j['id'] as String,
    fromUsername: j['fromUsername'] as String,
    fromDeviceId: j['fromDeviceId'] as int,
    ciphertextType: j['ciphertextType'] as int,
    ciphertext: j['ciphertext'] as String,
    createdAt: j['createdAt'] as int,
  );

  /// Шифрблоб как [Ciphertext] для передачи в [SignalEngine].
  Ciphertext get asCiphertext =>
      Ciphertext(type: ciphertextType, body: ciphertext);
}

/// Облачное сообщение (НЕ E2E): сервер хранит текст. Приходит из GET /cloud/sync
/// и реалтайм-кадра {type:"cloud", message}.
class CloudMessageDto {
  final String id;
  final String fromUsername;
  final String toUsername;
  final String body;
  final int createdAt;

  const CloudMessageDto({
    required this.id,
    required this.fromUsername,
    required this.toUsername,
    required this.body,
    required this.createdAt,
  });

  factory CloudMessageDto.fromJson(Map<String, dynamic> j) => CloudMessageDto(
    id: j['id'] as String,
    fromUsername: j['fromUsername'] as String,
    toUsername: j['toUsername'] as String,
    body: j['body'] as String,
    createdAt: (j['createdAt'] as num).toInt(),
  );
}

/// Вложение в облачном/групповом сообщении (ссылка на блоб /media + метаданные).
class MessageAttachment {
  final String id;
  final String name;
  final String mime;
  final int size;

  const MessageAttachment({
    required this.id,
    required this.name,
    required this.mime,
    required this.size,
  });

  bool get isImage => mime.startsWith('image/');

  factory MessageAttachment.fromJson(Map<String, dynamic> j) => MessageAttachment(
    id: j['id'] as String,
    name: j['name'] as String,
    mime: j['mime'] as String,
    size: (j['size'] as num).toInt(),
  );
}

/// Беседа или канал (cloud). Ответ /conversations[*] (с myRole).
class ConversationDto {
  final String id;
  final String kind; // "group" | "channel"
  final String title;
  final String ownerId;
  final String myRole; // "owner" | "admin" | "member"
  final int createdAt;

  const ConversationDto({
    required this.id,
    required this.kind,
    required this.title,
    required this.ownerId,
    required this.myRole,
    required this.createdAt,
  });

  bool get isChannel => kind == 'channel';
  bool get canWrite => kind == 'group' || myRole != 'member';
  bool get canManage => myRole == 'owner' || myRole == 'admin';

  factory ConversationDto.fromJson(Map<String, dynamic> j) => ConversationDto(
    id: j['id'] as String,
    kind: j['kind'] as String,
    title: j['title'] as String,
    ownerId: j['ownerId'] as String,
    myRole: (j['myRole'] as String?) ?? 'member',
    createdAt: (j['createdAt'] as num).toInt(),
  );
}

/// Участник беседы/канала.
class ConversationMemberDto {
  final String username;
  final String role;
  final int joinedAt;

  const ConversationMemberDto({
    required this.username,
    required this.role,
    required this.joinedAt,
  });

  factory ConversationMemberDto.fromJson(Map<String, dynamic> j) => ConversationMemberDto(
    username: j['username'] as String,
    role: j['role'] as String,
    joinedAt: (j['joinedAt'] as num).toInt(),
  );
}

/// Сообщение беседы/канала (cloud). Приходит из истории и кадра {type:"group"}.
class GroupMessageDto {
  final String id;
  final String convId;
  final String fromUsername;
  final String body;
  final MessageAttachment? media;
  final int createdAt;

  const GroupMessageDto({
    required this.id,
    required this.convId,
    required this.fromUsername,
    required this.body,
    required this.createdAt,
    this.media,
  });

  factory GroupMessageDto.fromJson(Map<String, dynamic> j) => GroupMessageDto(
    id: j['id'] as String,
    convId: j['convId'] as String,
    fromUsername: j['fromUsername'] as String,
    body: j['body'] as String,
    createdAt: (j['createdAt'] as num).toInt(),
    media: j['media'] != null
        ? MessageAttachment.fromJson(j['media'] as Map<String, dynamic>)
        : null,
  );
}

/// Найденное сообщение в беседе/канале (GET /search/messages → groups[]).
class GroupSearchHit {
  final String id;
  final String convId;
  final String fromUsername;
  final String body;
  final int createdAt;
  final String? convTitle;
  final String? kind; // "group" | "channel"

  const GroupSearchHit({
    required this.id,
    required this.convId,
    required this.fromUsername,
    required this.body,
    required this.createdAt,
    this.convTitle,
    this.kind,
  });

  factory GroupSearchHit.fromJson(Map<String, dynamic> j) => GroupSearchHit(
    id: j['id'] as String,
    convId: j['convId'] as String,
    fromUsername: j['fromUsername'] as String,
    body: j['body'] as String,
    createdAt: (j['createdAt'] as num).toInt(),
    convTitle: j['convTitle'] as String?,
    kind: j['kind'] as String?,
  );
}

/// Результаты поиска по сообщениям: облачные 1:1 + беседы/каналы.
class MessageSearchResults {
  final List<CloudMessageDto> cloud;
  final List<GroupSearchHit> groups;

  const MessageSearchResults({required this.cloud, required this.groups});

  factory MessageSearchResults.fromJson(Map<String, dynamic> j) => MessageSearchResults(
    cloud: ((j['cloud'] as List?) ?? const [])
        .map((m) => CloudMessageDto.fromJson(m as Map<String, dynamic>))
        .toList(),
    groups: ((j['groups'] as List?) ?? const [])
        .map((m) => GroupSearchHit.fromJson(m as Map<String, dynamic>))
        .toList(),
  );
}

/// Сигналинг-кадр звонка (call:*), приходящий по WebSocket от сервера-реле.
/// Сервер не интерпретирует sdp/candidate — только пересылает.
class CallSignal {
  final String type; // call:invite|answer|ice|reject|hangup|unavailable
  final String? from;
  final String? callId;
  final String? sdp;
  final Object? candidate;
  final String? media; // "audio" | "video"
  final String? reason;

  const CallSignal({
    required this.type,
    this.from,
    this.callId,
    this.sdp,
    this.candidate,
    this.media,
    this.reason,
  });

  factory CallSignal.fromJson(Map<String, dynamic> j) => CallSignal(
    type: j['type'] as String,
    from: j['from'] as String?,
    callId: j['callId'] as String?,
    sdp: j['sdp'] as String?,
    candidate: j['candidate'],
    media: j['media'] as String?,
    reason: j['reason'] as String?,
  );
}

/// Элемент витрины профиля (избранная группа/канал/метка).
class ShowcaseItem {
  final String title;
  final String kind; // group | channel | custom
  const ShowcaseItem({required this.title, required this.kind});

  factory ShowcaseItem.fromJson(Map<String, dynamic> j) =>
      ShowcaseItem(title: j['title'] as String, kind: (j['kind'] as String?) ?? 'custom');

  Map<String, dynamic> toJson() => {'title': title, 'kind': kind};
}

List<ShowcaseItem> _showcaseFrom(dynamic v) =>
    ((v as List?) ?? const []).map((e) => ShowcaseItem.fromJson(e as Map<String, dynamic>)).toList();

/// Контакт-инфо: моя приватная пометка о пользователе (имя/фамилия) + открыт ли
/// ему мой телефон. Видна только мне.
class ContactInfo {
  final String? firstName;
  final String? lastName;
  final bool sharePhone;

  const ContactInfo({this.firstName, this.lastName, this.sharePhone = false});

  factory ContactInfo.fromJson(Map<String, dynamic> j) => ContactInfo(
    firstName: j['firstName'] as String?,
    lastName: j['lastName'] as String?,
    sharePhone: (j['sharePhone'] as bool?) ?? false,
  );

  /// Приватное имя «Имя Фамилия» (или null, если не задано).
  String? get name {
    final parts = [firstName, lastName].where((x) => x != null && x.isNotEmpty);
    return parts.isEmpty ? null : parts.join(' ');
  }
}

/// Публичный профиль пользователя (то, что видят другие).
class PublicProfile {
  final String username;
  final String? displayName;
  final String? bio;
  final String? avatarMediaId;
  final bool isAdmin;
  final String? bannerMediaId;
  final String? accentColor;
  final List<ShowcaseItem> showcase;
  /// Телефон — null, если не открыт зрителю.
  final String? phone;
  /// Мой контакт на этого пользователя (приватное имя), если добавлен.
  final ContactInfo? contact;
  /// Присутствие (с учётом приватности): true — онлайн, false — офлайн,
  /// null — скрыто настройкой «Время захода».
  final bool? online;
  /// Когда последний раз был в сети (ms), если доступно.
  final int? lastSeen;

  const PublicProfile({
    required this.username,
    this.displayName,
    this.bio,
    this.avatarMediaId,
    this.isAdmin = false,
    this.bannerMediaId,
    this.accentColor,
    this.showcase = const [],
    this.online,
    this.lastSeen,
    this.phone,
    this.contact,
  });

  factory PublicProfile.fromJson(Map<String, dynamic> j) => PublicProfile(
    username: j['username'] as String,
    displayName: j['displayName'] as String?,
    bio: j['bio'] as String?,
    avatarMediaId: j['avatarMediaId'] as String?,
    isAdmin: (j['isAdmin'] as bool?) ?? false,
    bannerMediaId: j['bannerMediaId'] as String?,
    accentColor: j['accentColor'] as String?,
    showcase: _showcaseFrom(j['showcase']),
    online: j['online'] as bool?,
    lastSeen: (j['lastSeen'] as num?)?.toInt(),
    phone: j['phone'] as String?,
    contact: j['contact'] != null
        ? ContactInfo.fromJson((j['contact'] as Map).cast<String, dynamic>())
        : null,
  );

  /// Имя для показа: приватное имя из контакта → displayName → @юзернейм.
  String get displayOrUsername {
    final c = contact?.name;
    if (c != null && c.isNotEmpty) return c;
    return (displayName?.isNotEmpty ?? false) ? displayName! : username;
  }
}

/// Свой профиль (включая приватные настройки). Ответ GET /me/profile.
class MyProfile {
  final String username;
  final String? displayName;
  final String? bio;
  final String? avatarMediaId;
  final String avatarPrivacy;
  final bool isAdmin;
  final String? bannerMediaId;
  final String? accentColor;
  final List<ShowcaseItem> showcase;
  final String? phone;

  const MyProfile({
    required this.username,
    this.displayName,
    this.bio,
    this.avatarMediaId,
    required this.avatarPrivacy,
    this.isAdmin = false,
    this.bannerMediaId,
    this.accentColor,
    this.showcase = const [],
    this.phone,
  });

  factory MyProfile.fromJson(Map<String, dynamic> j) => MyProfile(
    username: j['username'] as String,
    displayName: j['displayName'] as String?,
    bio: j['bio'] as String?,
    avatarMediaId: j['avatarMediaId'] as String?,
    avatarPrivacy: (j['avatarPrivacy'] as String?) ?? 'everyone',
    isAdmin: (j['isAdmin'] as bool?) ?? false,
    bannerMediaId: j['bannerMediaId'] as String?,
    accentColor: j['accentColor'] as String?,
    showcase: _showcaseFrom(j['showcase']),
    phone: j['phone'] as String?,
  );
}

/// Правило приватности поля: видимость + двусторонние исключения.
/// allow — видят всегда; deny — не видят никогда.
class PrivacyRule {
  final String value; // everyone | contacts | nobody
  final List<String> allow;
  final List<String> deny;

  const PrivacyRule({required this.value, this.allow = const [], this.deny = const []});

  factory PrivacyRule.fromJson(dynamic j) {
    if (j is String) return PrivacyRule(value: j); // старый формат
    final m = (j as Map?)?.cast<String, dynamic>() ?? const {};
    List<String> names(String k) =>
        ((m[k] as List?) ?? const []).map((e) => e as String).toList();
    return PrivacyRule(
      value: (m['value'] as String?) ?? 'everyone',
      allow: names('allow'),
      deny: names('deny'),
    );
  }

  Map<String, dynamic> toJson() => {'value': value, 'allow': allow, 'deny': deny};

  PrivacyRule copyWith({String? value, List<String>? allow, List<String>? deny}) =>
      PrivacyRule(value: value ?? this.value, allow: allow ?? this.allow, deny: deny ?? this.deny);
}

/// Настройки пользователя (уведомления + приватность). Ответ GET/PUT /me/settings.
/// privacy — карта «поле → правило {видимость, исключения}».
class UserSettings {
  final bool dm;
  final bool groups;
  final bool channels;
  final bool sound;
  final bool push;
  final Map<String, PrivacyRule> privacy;

  const UserSettings({
    required this.dm,
    required this.groups,
    required this.channels,
    required this.sound,
    required this.push,
    required this.privacy,
  });

  /// Правило поля приватности (по умолчанию «everyone», без исключений).
  PrivacyRule ruleOf(String key) => privacy[key] ?? const PrivacyRule(value: 'everyone');

  factory UserSettings.fromJson(Map<String, dynamic> j) {
    final n = (j['notifications'] as Map<String, dynamic>?) ?? const {};
    final p = (j['privacy'] as Map<String, dynamic>?) ?? const {};
    return UserSettings(
      dm: (n['dm'] as bool?) ?? true,
      groups: (n['groups'] as bool?) ?? true,
      channels: (n['channels'] as bool?) ?? true,
      sound: (n['sound'] as bool?) ?? true,
      push: (n['push'] as bool?) ?? true,
      privacy: p.map((k, v) => MapEntry(k, PrivacyRule.fromJson(v))),
    );
  }
}
