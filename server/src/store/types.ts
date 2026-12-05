/**
 * Абстракция хранилища. Сейчас есть in-memory реализация для разработки и
 * тестов; в фазе деплоя добавляется адаптер PostgreSQL с тем же интерфейсом.
 *
 * Секретные (E2E) чаты: на сервере только ПУБЛИЧНЫЕ ключи и ШИФРБЛОБЫ.
 * Облачные чаты (не-E2E, как Telegram cloud): сервер хранит текст сообщений —
 * это сознательный компромисс ради синхронизации между устройствами.
 * Приватные ключи на сервер не попадают никогда.
 */

/** Видимость поля профиля. (contacts — задел на будущее, пока как everyone.) */
export type Visibility = "everyone" | "contacts" | "nobody";

export interface User {
  id: string;
  username: string;
  /** Argon2id-хеш пароля (не сам пароль). */
  passwordHash: string;
  /** Секрет TOTP (base32). Должен шифроваться at-rest в проде. */
  totpSecret: string;
  /** TOTP подтверждён пользователем и активен. */
  totpEnabled: boolean;
  createdAt: number;
  // --- профиль ---
  isAdmin: boolean;
  displayName?: string;
  bio?: string;
  /** Номер телефона (заполняется при регистрации по телефону — позже). Особо
   * чувствителен: виден только контактам, которым явно открыт (sharePhone). */
  phone?: string;
  /** id публичного блоба-аватара в media-хранилище. */
  avatarMediaId?: string;
  /** Кому видна аватарка. */
  avatarPrivacy: Visibility;
  /** Настройки уведомлений/приватности (если не заданы — дефолтные). */
  settings?: UserSettings;
  // --- кастомизация профиля (как в Steam/Discord) ---
  /** id публичного блоба-баннера (фон карточки профиля). */
  bannerMediaId?: string;
  /** Акцентный цвет профиля (#RRGGBB). */
  accentColor?: string;
  /** «Витрина»: любимые группы/каналы (до 3) для показа в профиле. */
  showcase?: ShowcaseItem[];
}

/** Элемент витрины профиля (избранная группа/канал или произвольная метка). */
export interface ShowcaseItem {
  title: string;
  /** group | channel | custom */
  kind: string;
}

/** Публичный профиль (то, что отдаётся другим пользователям). */
export interface PublicProfile {
  username: string;
  displayName?: string;
  bio?: string;
  /** null, если аватар скрыт настройкой приватности. */
  avatarMediaId: string | null;
  isAdmin: boolean;
  bannerMediaId?: string | null;
  accentColor?: string;
  showcase?: ShowcaseItem[];
  /** Телефон — null, если не открыт зрителю. */
  phone?: string | null;
}

/** Изменяемые поля профиля. */
export interface ProfilePatch {
  displayName?: string;
  bio?: string;
  avatarMediaId?: string;
  avatarPrivacy?: Visibility;
  bannerMediaId?: string;
  accentColor?: string;
  showcase?: ShowcaseItem[];
  phone?: string;
}

/** Контакт: запись «владелец A добавил пользователя B». Имя/фамилия — приватная
 * пометка A о B (видна только A). sharePhone — открыт ли A свой телефон для B. */
export interface Contact {
  ownerId: string;
  contactUserId: string;
  contactUsername: string;
  firstName?: string;
  lastName?: string;
  sharePhone: boolean;
  createdAt: number;
}

/** Настройки уведомлений. Отдельные тумблеры по типам чатов + способ доставки.
 * Например: groups=false — беседы не уведомляют, dm остаётся; sound=false,
 * push=true — баннер без звука; push=false, sound=true — только звук. */
export interface NotificationSettings {
  dm: boolean;
  groups: boolean;
  channels: boolean;
  sound: boolean;
  push: boolean;
}
/** Правило приватности поля: базовая видимость + двусторонние исключения.
 *  allow — видят ВСЕГДА (даже при nobody); deny — НЕ видят никогда (даже при
 *  everyone). Видимость онлайна идёт через lastSeen. */
export interface PrivacyRule {
  value: Visibility;
  /** @юзернеймы (нижний регистр), которым поле видно всегда. */
  allow: string[];
  /** @юзернеймы (нижний регистр), которым поле не видно никогда. */
  deny: string[];
}

/** Поля приватности. Для аватара value-видимость живёт в профиле
 * (avatarPrivacy), а исключения (allow/deny) — здесь, в правиле "avatar". */
export const PRIVACY_KEYS = [
  "avatar",
  "phone",
  "lastSeen",
  "forwards",
  "calls",
  "voice",
  "messages",
  "birthday",
  "bio",
  "invites",
] as const;
export type PrivacyKey = (typeof PRIVACY_KEYS)[number];

/** Настройки приватности: для каждого поля — правило (видимость + исключения). */
export type PrivacySettings = Record<PrivacyKey, PrivacyRule>;

export interface UserSettings {
  notifications: NotificationSettings;
  privacy: PrivacySettings;
}
/** Частичное обновление настроек (любая ветка/поле опционально). */
export interface SettingsPatch {
  notifications?: Partial<NotificationSettings>;
  privacy?: Partial<Record<PrivacyKey, PrivacyRule>>;
}
/** Дефолтные настройки: уведомления включены, приватность — «все», без исключений. */
export function defaultSettings(): UserSettings {
  const privacy = {} as PrivacySettings;
  for (const k of PRIVACY_KEYS) privacy[k] = { value: "everyone", allow: [], deny: [] };
  // Телефон по умолчанию приватен: виден только контактам, кому он открыт.
  privacy.phone = { value: "contacts", allow: [], deny: [] };
  return {
    notifications: { dm: true, groups: true, channels: true, sound: true, push: true },
    privacy,
  };
}
const toNames = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase())
    : [];
/** Привести значение поля к PrivacyRule (поддержка старого формата — строки). */
function asRule(v: unknown): PrivacyRule | undefined {
  if (typeof v === "string") return { value: v as Visibility, allow: [], deny: [] };
  if (v && typeof v === "object") {
    const r = v as { value?: unknown; allow?: unknown; deny?: unknown };
    if (typeof r.value === "string") {
      return { value: r.value as Visibility, allow: toNames(r.allow), deny: toNames(r.deny) };
    }
  }
  return undefined;
}
/** Слить патч в настройки поверх дефолтов (нормализует поля, дозаполняет новые). */
export function mergeSettings(cur: UserSettings | undefined, patch: SettingsPatch): UserSettings {
  const d = defaultSettings();
  const curP = (cur?.privacy ?? {}) as Record<string, unknown>;
  const patchP = (patch.privacy ?? {}) as Record<string, unknown>;
  const privacy = {} as PrivacySettings;
  for (const k of PRIVACY_KEYS) {
    privacy[k] = asRule(patchP[k]) ?? asRule(curP[k]) ?? d.privacy[k];
  }
  return {
    notifications: { ...d.notifications, ...(cur?.notifications ?? {}), ...(patch.notifications ?? {}) },
    privacy,
  };
}
/** Видит ли зритель поле по правилу: deny → нет; allow → да; иначе по value
 * (everyone → да; contacts → только если зритель в контактах владельца;
 * nobody → нет). [isContact] — добавил ли владелец зрителя в контакты. */
export function canSee(rule: PrivacyRule, viewerUsername: string, isContact: boolean): boolean {
  const v = viewerUsername.toLowerCase();
  if (rule.deny.includes(v)) return false;
  if (rule.allow.includes(v)) return true;
  if (rule.value === "everyone") return true;
  if (rule.value === "contacts") return isContact;
  return false; // nobody
}

export interface Invite {
  code: string;
  createdAt: number;
  /** id пользователя, который использовал код (если использован). */
  usedBy?: string;
  /** Unix-время истечения (мс); undefined — бессрочно. */
  expiresAt?: number;
}

/** Публичный prekey-материал устройства (модель X3DH/PQXDH). base64-строки. */
export interface SignedPreKeyPublic {
  id: number;
  publicKey: string;
  signature: string;
}
export interface OneTimePreKeyPublic {
  id: number;
  publicKey: string;
}
export interface DeviceKeys {
  userId: string;
  username: string;
  deviceId: number;
  registrationId: number;
  /** Публичный identity-ключ (Ed25519/Curve), base64. */
  identityKey: string;
  signedPreKey: SignedPreKeyPublic;
  /** Kyber prekey (постквантовая часть PQXDH). */
  kyberPreKey: SignedPreKeyPublic;
  /** Пул одноразовых prekey; по одному выдаётся при запросе бандла. */
  oneTimePreKeys: OneTimePreKeyPublic[];
}

/** Зашифрованное сообщение в очереди получателя. Сервер не может его прочитать. */
export interface QueuedMessage {
  id: string;
  fromUsername: string;
  fromDeviceId: number;
  ciphertextType: number;
  /** Шифрблоб (base64). */
  ciphertext: string;
  createdAt: number;
}

/** Вложение в сообщении: ссылка на блоб в media-хранилище + метаданные.
 * Сам блоб лежит по /media/:id; здесь — только ссылка и описание. */
export interface MessageMedia {
  id: string;
  name: string;
  mime: string;
  size: number;
}

/** Облачное сообщение (НЕ E2E): сервер хранит текст. convKey — канонический
 * ключ диалога 1:1 (отсортированная пара username'ов). body может быть пустым,
 * если есть вложение (media) — тогда это подпись. */
export interface CloudMessage {
  id: string;
  convKey: string;
  fromUsername: string;
  toUsername: string;
  body: string;
  media?: MessageMedia;
  createdAt: number;
}

/** Тип многопользовательского чата.
 *  group   — беседа: пишут все участники.
 *  channel — канал: пишут только owner/admin, остальные читают. */
export type ConversationKind = "group" | "channel";
/** Роль участника. В канале право писать = owner|admin. */
export type MemberRole = "owner" | "admin" | "member";

/** Беседа или канал (cloud, НЕ E2E — как групповые чаты Telegram). */
export interface Conversation {
  id: string;
  kind: ConversationKind;
  title: string;
  ownerId: string;
  createdAt: number;
}
export interface ConversationMember {
  convId: string;
  userId: string;
  role: MemberRole;
  joinedAt: number;
}
/** Сообщение в беседе/канале (cloud). Сервер хранит текст. body может быть
 * пустым при наличии вложения (media). */
export interface GroupMessage {
  id: string;
  convId: string;
  fromUsername: string;
  body: string;
  media?: MessageMedia;
  createdAt: number;
}

export interface Store {
  // --- аккаунты и инвайты ---
  createInvite(invite: Invite): Promise<void>;
  getInvite(code: string): Promise<Invite | undefined>;
  consumeInvite(code: string, userId: string): Promise<boolean>;
  getUserByUsername(username: string): Promise<User | undefined>;
  getUserById(id: string): Promise<User | undefined>;
  createUser(user: User): Promise<void>;
  setTotpEnabled(userId: string, enabled: boolean): Promise<void>;
  /** Обновить профиль (имя, био, аватар, приватность). */
  updateProfile(userId: string, patch: ProfilePatch): Promise<void>;
  /** Поиск пользователей по префиксу @юзернейма (для поиска людей). */
  searchUsers(prefix: string, limit: number): Promise<User[]>;
  /** Сделать пользователя админом (для коротких @юзернеймов и привилегий). */
  setAdmin(username: string, isAdmin: boolean): Promise<boolean>;

  // --- контакты ---
  /** Создать/обновить контакт владельца. */
  upsertContact(contact: Contact): Promise<void>;
  /** Контакт владельца на конкретного пользователя (или undefined). */
  getContact(ownerId: string, contactUserId: string): Promise<Contact | undefined>;
  /** Все контакты владельца. */
  listContacts(ownerId: string): Promise<Contact[]>;
  /** Удалить контакт. */
  removeContact(ownerId: string, contactUserId: string): Promise<void>;
  /** Настройки пользователя (или дефолтные, если не заданы). */
  getSettings(userId: string): Promise<UserSettings>;
  /** Слить частичный патч в настройки и вернуть итоговые. */
  updateSettings(userId: string, patch: SettingsPatch): Promise<UserSettings>;

  // --- устройства и prekeys ---
  /** Выдать следующий целочисленный deviceId для пользователя. */
  nextDeviceId(userId: string): Promise<number>;
  saveDeviceKeys(device: DeviceKeys): Promise<void>;
  getDevice(userId: string, deviceId: number): Promise<DeviceKeys | undefined>;
  listDevices(userId: string): Promise<DeviceKeys[]>;
  /** Извлечь (потребить) один одноразовый prekey устройства. */
  popOneTimePreKey(userId: string, deviceId: number): Promise<OneTimePreKeyPublic | undefined>;

  // --- очередь сообщений (E2E/секретные) ---
  enqueueMessage(toUserId: string, toDeviceId: number, msg: QueuedMessage): Promise<void>;
  getMessages(userId: string, deviceId: number): Promise<QueuedMessage[]>;
  ackMessages(userId: string, deviceId: number, ids: string[]): Promise<void>;

  // --- облачные чаты (не-E2E; текст хранится на сервере, синхронизируется) ---
  addCloudMessage(msg: CloudMessage): Promise<void>;
  /** Все облачные сообщения, где участвует пользователь (для синхронизации). */
  getCloudMessagesFor(username: string): Promise<CloudMessage[]>;
  /** Страница одного облачного 1:1 диалога (convKey). Возвращает последние
   * `limit` сообщений старше курсора `before` (по createdAt), в хронологическом
   * порядке. Без before — самые свежие. */
  getCloudConversation(convKey: string, limit?: number, before?: number): Promise<CloudMessage[]>;
  /** Поиск по тексту в облачных 1:1 чатах пользователя (новые сверху). */
  searchCloudMessages(username: string, query: string, limit: number): Promise<CloudMessage[]>;

  // --- беседы и каналы (cloud) ---
  createConversation(conv: Conversation): Promise<void>;
  getConversation(id: string): Promise<Conversation | undefined>;
  /** Беседы/каналы, где пользователь — участник. */
  listConversationsForUser(userId: string): Promise<Conversation[]>;
  addMember(member: ConversationMember): Promise<void>;
  removeMember(convId: string, userId: string): Promise<void>;
  getMember(convId: string, userId: string): Promise<ConversationMember | undefined>;
  listMembers(convId: string): Promise<ConversationMember[]>;
  addGroupMessage(msg: GroupMessage): Promise<void>;
  /** Сообщения беседы/канала по возрастанию времени. `limit` — последние N;
   * `before` — курсор (createdAt): вернуть N сообщений старше него (постранично). */
  getGroupMessages(convId: string, limit?: number, before?: number): Promise<GroupMessage[]>;
  /** Поиск по тексту в беседах/каналах, где пользователь — участник (новые сверху). */
  searchGroupMessages(userId: string, query: string, limit: number): Promise<GroupMessage[]>;
}

/** Канонический ключ диалога 1:1 из двух username (порядок не важен). */
export function cloudConvKey(a: string, b: string): string {
  return [a.toLowerCase(), b.toLowerCase()].sort().join("|");
}
