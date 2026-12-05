import type {
  CloudMessage,
  Contact,
  Conversation,
  ConversationMember,
  DeviceKeys,
  GroupMessage,
  Invite,
  OneTimePreKeyPublic,
  ProfilePatch,
  QueuedMessage,
  SettingsPatch,
  Store,
  User,
  UserSettings,
} from "./types.js";
import { defaultSettings, mergeSettings } from "./types.js";

/**
 * In-memory хранилище для разработки и тестов.
 * Данные не персистятся — только на время жизни процесса.
 */
export class MemoryStore implements Store {
  private readonly users = new Map<string, User>();
  private readonly usersByUsername = new Map<string, string>();
  private readonly invites = new Map<string, Invite>();
  /** userId -> deviceId -> ключи устройства */
  private readonly devices = new Map<string, Map<number, DeviceKeys>>();
  /** userId -> следующий deviceId */
  private readonly deviceCounters = new Map<string, number>();
  /** `${userId}:${deviceId}` -> очередь сообщений */
  private readonly queues = new Map<string, QueuedMessage[]>();
  /** Облачные сообщения (не-E2E), в порядке добавления. */
  private readonly cloud: CloudMessage[] = [];
  /** Беседы/каналы по id. */
  private readonly conversations = new Map<string, Conversation>();
  /** convId -> userId -> участник. */
  private readonly members = new Map<string, Map<string, ConversationMember>>();
  /** Сообщения бесед/каналов, в порядке добавления. */
  private readonly groupMessages: GroupMessage[] = [];
  /** Контакты: ownerId -> contactUserId -> запись. */
  private readonly contacts = new Map<string, Map<string, Contact>>();

  // --- аккаунты и инвайты ---
  async createInvite(invite: Invite): Promise<void> {
    this.invites.set(invite.code, invite);
  }
  async getInvite(code: string): Promise<Invite | undefined> {
    return this.invites.get(code);
  }
  async consumeInvite(code: string, userId: string): Promise<boolean> {
    const invite = this.invites.get(code);
    if (!invite || invite.usedBy) return false;
    if (invite.expiresAt !== undefined && invite.expiresAt < Date.now()) return false;
    invite.usedBy = userId;
    this.invites.set(code, invite);
    return true;
  }
  async getUserByUsername(username: string): Promise<User | undefined> {
    const id = this.usersByUsername.get(username.toLowerCase());
    return id ? this.users.get(id) : undefined;
  }
  async getUserById(id: string): Promise<User | undefined> {
    return this.users.get(id);
  }
  async createUser(user: User): Promise<void> {
    this.users.set(user.id, user);
    this.usersByUsername.set(user.username.toLowerCase(), user.id);
  }
  async setTotpEnabled(userId: string, enabled: boolean): Promise<void> {
    const user = this.users.get(userId);
    if (user) user.totpEnabled = enabled;
  }
  async updateProfile(userId: string, patch: ProfilePatch): Promise<void> {
    const user = this.users.get(userId);
    if (!user) return;
    if (patch.displayName !== undefined) user.displayName = patch.displayName;
    if (patch.bio !== undefined) user.bio = patch.bio;
    if (patch.avatarMediaId !== undefined) user.avatarMediaId = patch.avatarMediaId;
    if (patch.avatarPrivacy !== undefined) user.avatarPrivacy = patch.avatarPrivacy;
    if (patch.bannerMediaId !== undefined) user.bannerMediaId = patch.bannerMediaId;
    if (patch.accentColor !== undefined) user.accentColor = patch.accentColor;
    if (patch.showcase !== undefined) user.showcase = patch.showcase;
    // Пустой телефон полностью удаляется (не хранится «пустышкой»).
    if (patch.phone !== undefined) user.phone = patch.phone ? patch.phone : undefined;
  }
  async searchUsers(prefix: string, limit: number): Promise<User[]> {
    const p = prefix.toLowerCase();
    const out: User[] = [];
    for (const u of this.users.values()) {
      if (u.username.toLowerCase().startsWith(p)) {
        out.push(u);
        if (out.length >= limit) break;
      }
    }
    return out;
  }
  async setAdmin(username: string, isAdmin: boolean): Promise<boolean> {
    const id = this.usersByUsername.get(username.toLowerCase());
    const user = id ? this.users.get(id) : undefined;
    if (!user) return false;
    user.isAdmin = isAdmin;
    return true;
  }

  // --- контакты ---
  async upsertContact(contact: Contact): Promise<void> {
    let byContact = this.contacts.get(contact.ownerId);
    if (!byContact) {
      byContact = new Map();
      this.contacts.set(contact.ownerId, byContact);
    }
    byContact.set(contact.contactUserId, contact);
  }
  async getContact(ownerId: string, contactUserId: string): Promise<Contact | undefined> {
    return this.contacts.get(ownerId)?.get(contactUserId);
  }
  async listContacts(ownerId: string): Promise<Contact[]> {
    return [...(this.contacts.get(ownerId)?.values() ?? [])].sort((a, b) => b.createdAt - a.createdAt);
  }
  async removeContact(ownerId: string, contactUserId: string): Promise<void> {
    this.contacts.get(ownerId)?.delete(contactUserId);
  }
  async getSettings(userId: string): Promise<UserSettings> {
    return mergeSettings(this.users.get(userId)?.settings, {});
  }
  async updateSettings(userId: string, patch: SettingsPatch): Promise<UserSettings> {
    const user = this.users.get(userId);
    if (!user) return defaultSettings();
    user.settings = mergeSettings(user.settings, patch);
    return user.settings;
  }

  // --- устройства и prekeys ---
  async nextDeviceId(userId: string): Promise<number> {
    const next = (this.deviceCounters.get(userId) ?? 0) + 1;
    this.deviceCounters.set(userId, next);
    return next;
  }
  async saveDeviceKeys(device: DeviceKeys): Promise<void> {
    let byDevice = this.devices.get(device.userId);
    if (!byDevice) {
      byDevice = new Map();
      this.devices.set(device.userId, byDevice);
    }
    byDevice.set(device.deviceId, device);
  }
  async getDevice(userId: string, deviceId: number): Promise<DeviceKeys | undefined> {
    return this.devices.get(userId)?.get(deviceId);
  }
  async listDevices(userId: string): Promise<DeviceKeys[]> {
    return [...(this.devices.get(userId)?.values() ?? [])];
  }
  async popOneTimePreKey(
    userId: string,
    deviceId: number,
  ): Promise<OneTimePreKeyPublic | undefined> {
    const device = this.devices.get(userId)?.get(deviceId);
    return device?.oneTimePreKeys.shift();
  }

  // --- очередь сообщений ---
  async enqueueMessage(toUserId: string, toDeviceId: number, msg: QueuedMessage): Promise<void> {
    const key = `${toUserId}:${toDeviceId}`;
    const queue = this.queues.get(key) ?? [];
    queue.push(msg);
    this.queues.set(key, queue);
  }
  async getMessages(userId: string, deviceId: number): Promise<QueuedMessage[]> {
    return [...(this.queues.get(`${userId}:${deviceId}`) ?? [])];
  }
  async ackMessages(userId: string, deviceId: number, ids: string[]): Promise<void> {
    const key = `${userId}:${deviceId}`;
    const queue = this.queues.get(key);
    if (!queue) return;
    const drop = new Set(ids);
    this.queues.set(
      key,
      queue.filter((m) => !drop.has(m.id)),
    );
  }

  // --- облачные чаты ---
  async addCloudMessage(msg: CloudMessage): Promise<void> {
    this.cloud.push(msg);
  }
  async getCloudMessagesFor(username: string): Promise<CloudMessage[]> {
    const u = username.toLowerCase();
    return this.cloud
      .filter((m) => m.fromUsername.toLowerCase() === u || m.toUsername.toLowerCase() === u)
      .sort((a, b) => a.createdAt - b.createdAt);
  }
  async getCloudConversation(convKey: string, limit?: number, before?: number): Promise<CloudMessage[]> {
    const page = this.cloud
      .filter((m) => m.convKey === convKey && (before === undefined || m.createdAt < before))
      .sort((a, b) => b.createdAt - a.createdAt) // новые сверху, чтобы взять последние N
      .slice(0, limit ?? 50);
    return page.reverse(); // вернуть в хронологическом порядке
  }
  async searchCloudMessages(username: string, query: string, limit: number): Promise<CloudMessage[]> {
    const u = username.toLowerCase();
    const q = query.toLowerCase();
    return this.cloud
      .filter(
        (m) =>
          (m.fromUsername.toLowerCase() === u || m.toUsername.toLowerCase() === u) &&
          m.body.toLowerCase().includes(q),
      )
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  // --- беседы и каналы ---
  async createConversation(conv: Conversation): Promise<void> {
    this.conversations.set(conv.id, conv);
  }
  async getConversation(id: string): Promise<Conversation | undefined> {
    return this.conversations.get(id);
  }
  async listConversationsForUser(userId: string): Promise<Conversation[]> {
    const out: Conversation[] = [];
    for (const [convId, byUser] of this.members) {
      if (byUser.has(userId)) {
        const conv = this.conversations.get(convId);
        if (conv) out.push(conv);
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }
  async addMember(member: ConversationMember): Promise<void> {
    let byUser = this.members.get(member.convId);
    if (!byUser) {
      byUser = new Map();
      this.members.set(member.convId, byUser);
    }
    byUser.set(member.userId, member);
  }
  async removeMember(convId: string, userId: string): Promise<void> {
    this.members.get(convId)?.delete(userId);
  }
  async getMember(convId: string, userId: string): Promise<ConversationMember | undefined> {
    return this.members.get(convId)?.get(userId);
  }
  async listMembers(convId: string): Promise<ConversationMember[]> {
    return [...(this.members.get(convId)?.values() ?? [])];
  }
  async addGroupMessage(msg: GroupMessage): Promise<void> {
    this.groupMessages.push(msg);
  }
  async getGroupMessages(convId: string, limit?: number, before?: number): Promise<GroupMessage[]> {
    const page = this.groupMessages
      .filter((m) => m.convId === convId && (before === undefined || m.createdAt < before))
      .sort((a, b) => b.createdAt - a.createdAt) // новые сверху, чтобы взять последние N
      .slice(0, limit ?? 1000);
    return page.reverse(); // вернуть в хронологическом порядке
  }
  async searchGroupMessages(userId: string, query: string, limit: number): Promise<GroupMessage[]> {
    const q = query.toLowerCase();
    const myConvs = new Set<string>();
    for (const [convId, byUser] of this.members) {
      if (byUser.has(userId)) myConvs.add(convId);
    }
    return this.groupMessages
      .filter((m) => myConvs.has(m.convId) && m.body.toLowerCase().includes(q))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }
}
