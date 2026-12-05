import type { Pool } from "pg";
import type {
  CloudMessage,
  Contact,
  Conversation,
  ConversationKind,
  ConversationMember,
  DeviceKeys,
  GroupMessage,
  Invite,
  MemberRole,
  MessageMedia,
  OneTimePreKeyPublic,
  ProfilePatch,
  QueuedMessage,
  SettingsPatch,
  ShowcaseItem,
  SignedPreKeyPublic,
  Store,
  User,
  UserSettings,
  Visibility,
} from "./types.js";
import { defaultSettings, mergeSettings } from "./types.js";

/**
 * Схема БД. Хранятся только метаданные, ПУБЛИЧНЫЕ ключи и ШИФРБЛОБЫ —
 * никаких приватных ключей и открытого текста. Идемпотентна (IF NOT EXISTS).
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  username       TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  totp_secret    TEXT NOT NULL,
  totp_enabled   BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     BIGINT NOT NULL,
  is_admin       BOOLEAN NOT NULL DEFAULT FALSE,
  display_name   TEXT,
  bio            TEXT,
  avatar_media_id TEXT,
  avatar_privacy TEXT NOT NULL DEFAULT 'everyone',
  settings       TEXT,
  banner_media_id TEXT,
  accent_color   TEXT,
  showcase       TEXT,
  phone          TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users (username_lower);
CREATE TABLE IF NOT EXISTS contacts (
  owner_id         TEXT NOT NULL,
  contact_user_id  TEXT NOT NULL,
  contact_username TEXT NOT NULL,
  first_name       TEXT,
  last_name        TEXT,
  share_phone      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       BIGINT NOT NULL,
  PRIMARY KEY (owner_id, contact_user_id)
);
CREATE INDEX IF NOT EXISTS idx_contacts_owner ON contacts (owner_id);
CREATE TABLE IF NOT EXISTS invites (
  code       TEXT PRIMARY KEY,
  created_at BIGINT NOT NULL,
  used_by    TEXT,
  expires_at BIGINT
);
CREATE TABLE IF NOT EXISTS device_counters (
  user_id        TEXT PRIMARY KEY,
  last_device_id INT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  user_id         TEXT NOT NULL,
  device_id       INT NOT NULL,
  username        TEXT NOT NULL,
  registration_id INT NOT NULL,
  identity_key    TEXT NOT NULL,
  signed_pre_key  TEXT NOT NULL,
  kyber_pre_key   TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id)
);
CREATE TABLE IF NOT EXISTS one_time_prekeys (
  user_id    TEXT NOT NULL,
  device_id  INT NOT NULL,
  key_id     INT NOT NULL,
  public_key TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id, key_id)
);
CREATE TABLE IF NOT EXISTS message_queue (
  id              TEXT PRIMARY KEY,
  to_user_id      TEXT NOT NULL,
  to_device_id    INT NOT NULL,
  from_username   TEXT NOT NULL,
  from_device_id  INT NOT NULL,
  ciphertext_type INT NOT NULL,
  ciphertext      TEXT NOT NULL,
  created_at      BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_queue_recipient ON message_queue (to_user_id, to_device_id, created_at);
CREATE TABLE IF NOT EXISTS cloud_messages (
  id            TEXT PRIMARY KEY,
  conv_key      TEXT NOT NULL,
  from_username TEXT NOT NULL,
  to_username   TEXT NOT NULL,
  body          TEXT NOT NULL,
  media         TEXT,
  created_at    BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cloud_conv ON cloud_messages (conv_key, created_at);
CREATE INDEX IF NOT EXISTS idx_cloud_from ON cloud_messages (from_username);
CREATE INDEX IF NOT EXISTS idx_cloud_to ON cloud_messages (to_username);
CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  title      TEXT NOT NULL,
  owner_id   TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conv_id   TEXT NOT NULL,
  user_id   TEXT NOT NULL,
  role      TEXT NOT NULL,
  joined_at BIGINT NOT NULL,
  PRIMARY KEY (conv_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON conversation_members (user_id);
CREATE TABLE IF NOT EXISTS group_messages (
  id            TEXT PRIMARY KEY,
  conv_id       TEXT NOT NULL,
  from_username TEXT NOT NULL,
  body          TEXT NOT NULL,
  media         TEXT,
  created_at    BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_msgs ON group_messages (conv_id, created_at);
`;

/** Миграции для УЖЕ существующих БД (добавляют профильные колонки). Применяются
 * терпимо: на свежей БД колонки уже есть из CREATE — ошибки игнорируются. */
export const MIGRATIONS_SQL: string[] = [
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS bio TEXT",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_media_id TEXT",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_privacy TEXT NOT NULL DEFAULT 'everyone'",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS settings TEXT",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_media_id TEXT",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS accent_color TEXT",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS showcase TEXT",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT",
  "ALTER TABLE cloud_messages ADD COLUMN IF NOT EXISTS media TEXT",
  "ALTER TABLE group_messages ADD COLUMN IF NOT EXISTS media TEXT",
];

const num = (v: unknown): number => Number(v);

function rowToUser(r: Record<string, unknown>): User {
  return {
    id: r.id as string,
    username: r.username as string,
    passwordHash: r.password_hash as string,
    totpSecret: r.totp_secret as string,
    totpEnabled: Boolean(r.totp_enabled),
    createdAt: num(r.created_at),
    isAdmin: Boolean(r.is_admin),
    displayName: (r.display_name as string | null) ?? undefined,
    bio: (r.bio as string | null) ?? undefined,
    avatarMediaId: (r.avatar_media_id as string | null) ?? undefined,
    avatarPrivacy: ((r.avatar_privacy as Visibility | null) ?? "everyone"),
    settings: r.settings ? (JSON.parse(r.settings as string) as UserSettings) : undefined,
    bannerMediaId: (r.banner_media_id as string | null) ?? undefined,
    accentColor: (r.accent_color as string | null) ?? undefined,
    showcase: r.showcase ? (JSON.parse(r.showcase as string) as ShowcaseItem[]) : undefined,
    phone: (r.phone as string | null) ?? undefined,
  };
}

/** Экранирование спецсимволов LIKE (% _ \) в пользовательском префиксе. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** PostgreSQL-реализация Store. Совместима с тем же интерфейсом, что in-memory. */
export class PostgresStore implements Store {
  constructor(private readonly pool: Pool) {}

  /** Применить схему (для разработки/первого старта). В проде — миграции. */
  async init(): Promise<void> {
    for (const stmt of SCHEMA_SQL.split(";")) {
      const sql = stmt.trim();
      if (sql) await this.pool.query(sql);
    }
    // Догоняющие миграции для уже существующих БД. На свежей БД колонки уже есть
    // из CREATE — повтор безвреден; на старой добавляют недостающее. pg-mem может
    // не поддерживать ADD COLUMN IF NOT EXISTS — поэтому терпимо глотаем ошибки.
    for (const sql of MIGRATIONS_SQL) {
      try {
        await this.pool.query(sql);
      } catch {
        /* колонка уже существует или диалект не поддерживает — игнорируем */
      }
    }
  }

  // --- аккаунты и инвайты ---
  async createInvite(invite: Invite): Promise<void> {
    await this.pool.query(
      "INSERT INTO invites (code, created_at, used_by, expires_at) VALUES ($1,$2,$3,$4)",
      [invite.code, invite.createdAt, invite.usedBy ?? null, invite.expiresAt ?? null],
    );
  }
  async getInvite(code: string): Promise<Invite | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM invites WHERE code=$1", [code]);
    const r = rows[0];
    if (!r) return undefined;
    return {
      code: r.code,
      createdAt: num(r.created_at),
      usedBy: r.used_by ?? undefined,
      expiresAt: r.expires_at != null ? num(r.expires_at) : undefined,
    };
  }
  async consumeInvite(code: string, userId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      "UPDATE invites SET used_by=$2 WHERE code=$1 AND used_by IS NULL AND (expires_at IS NULL OR expires_at >= $3)",
      [code, userId, Date.now()],
    );
    return rowCount === 1;
  }
  async getUserByUsername(username: string): Promise<User | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM users WHERE username_lower=$1", [
      username.toLowerCase(),
    ]);
    return rows[0] ? rowToUser(rows[0]) : undefined;
  }
  async getUserById(id: string): Promise<User | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM users WHERE id=$1", [id]);
    return rows[0] ? rowToUser(rows[0]) : undefined;
  }
  async createUser(user: User): Promise<void> {
    await this.pool.query(
      `INSERT INTO users
         (id, username, username_lower, password_hash, totp_secret, totp_enabled, created_at,
          is_admin, display_name, bio, avatar_media_id, avatar_privacy, settings,
          banner_media_id, accent_color, showcase, phone)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [
        user.id,
        user.username,
        user.username.toLowerCase(),
        user.passwordHash,
        user.totpSecret,
        user.totpEnabled,
        user.createdAt,
        user.isAdmin,
        user.displayName ?? null,
        user.bio ?? null,
        user.avatarMediaId ?? null,
        user.avatarPrivacy,
        user.settings ? JSON.stringify(user.settings) : null,
        user.bannerMediaId ?? null,
        user.accentColor ?? null,
        user.showcase ? JSON.stringify(user.showcase) : null,
        user.phone ?? null,
      ],
    );
  }
  async setTotpEnabled(userId: string, enabled: boolean): Promise<void> {
    await this.pool.query("UPDATE users SET totp_enabled=$2 WHERE id=$1", [userId, enabled]);
  }
  async updateProfile(userId: string, patch: ProfilePatch): Promise<void> {
    const sets: string[] = [];
    const vals: unknown[] = [];
    const add = (col: string, v: unknown): void => {
      vals.push(v);
      sets.push(`${col}=$${vals.length}`);
    };
    if (patch.displayName !== undefined) add("display_name", patch.displayName);
    if (patch.bio !== undefined) add("bio", patch.bio);
    if (patch.avatarMediaId !== undefined) add("avatar_media_id", patch.avatarMediaId);
    if (patch.avatarPrivacy !== undefined) add("avatar_privacy", patch.avatarPrivacy);
    if (patch.bannerMediaId !== undefined) add("banner_media_id", patch.bannerMediaId);
    if (patch.accentColor !== undefined) add("accent_color", patch.accentColor);
    if (patch.showcase !== undefined) add("showcase", JSON.stringify(patch.showcase));
    if (patch.phone !== undefined) add("phone", patch.phone ? patch.phone : null);
    if (sets.length === 0) return;
    vals.push(userId);
    await this.pool.query(`UPDATE users SET ${sets.join(", ")} WHERE id=$${vals.length}`, vals);
  }
  async searchUsers(prefix: string, limit: number): Promise<User[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM users WHERE username_lower LIKE $1 ORDER BY username_lower LIMIT $2`,
      [`${escapeLike(prefix.toLowerCase())}%`, limit],
    );
    return rows.map((r: Record<string, unknown>) => rowToUser(r));
  }
  async setAdmin(username: string, isAdmin: boolean): Promise<boolean> {
    const { rowCount } = await this.pool.query("UPDATE users SET is_admin=$2 WHERE username_lower=$1", [
      username.toLowerCase(),
      isAdmin,
    ]);
    return rowCount === 1;
  }
  async getSettings(userId: string): Promise<UserSettings> {
    const user = await this.getUserById(userId);
    return mergeSettings(user?.settings, {});
  }

  // --- контакты ---
  async upsertContact(c: Contact): Promise<void> {
    await this.pool.query(
      `INSERT INTO contacts (owner_id, contact_user_id, contact_username, first_name, last_name, share_phone, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (owner_id, contact_user_id) DO UPDATE SET
         contact_username=EXCLUDED.contact_username, first_name=EXCLUDED.first_name,
         last_name=EXCLUDED.last_name, share_phone=EXCLUDED.share_phone`,
      [c.ownerId, c.contactUserId, c.contactUsername, c.firstName ?? null, c.lastName ?? null, c.sharePhone, c.createdAt],
    );
  }
  private rowToContact(r: Record<string, unknown>): Contact {
    return {
      ownerId: r.owner_id as string,
      contactUserId: r.contact_user_id as string,
      contactUsername: r.contact_username as string,
      firstName: (r.first_name as string | null) ?? undefined,
      lastName: (r.last_name as string | null) ?? undefined,
      sharePhone: Boolean(r.share_phone),
      createdAt: num(r.created_at),
    };
  }
  async getContact(ownerId: string, contactUserId: string): Promise<Contact | undefined> {
    const { rows } = await this.pool.query(
      "SELECT * FROM contacts WHERE owner_id=$1 AND contact_user_id=$2",
      [ownerId, contactUserId],
    );
    return rows[0] ? this.rowToContact(rows[0]) : undefined;
  }
  async listContacts(ownerId: string): Promise<Contact[]> {
    const { rows } = await this.pool.query(
      "SELECT * FROM contacts WHERE owner_id=$1 ORDER BY created_at DESC",
      [ownerId],
    );
    return rows.map((r: Record<string, unknown>) => this.rowToContact(r));
  }
  async removeContact(ownerId: string, contactUserId: string): Promise<void> {
    await this.pool.query("DELETE FROM contacts WHERE owner_id=$1 AND contact_user_id=$2", [
      ownerId,
      contactUserId,
    ]);
  }
  async updateSettings(userId: string, patch: SettingsPatch): Promise<UserSettings> {
    const user = await this.getUserById(userId);
    if (!user) return defaultSettings();
    const merged = mergeSettings(user.settings, patch);
    await this.pool.query("UPDATE users SET settings=$2 WHERE id=$1", [userId, JSON.stringify(merged)]);
    return merged;
  }

  // --- устройства и prekeys ---
  async nextDeviceId(userId: string): Promise<number> {
    const { rows } = await this.pool.query(
      `INSERT INTO device_counters (user_id, last_device_id) VALUES ($1, 1)
       ON CONFLICT (user_id) DO UPDATE SET last_device_id = device_counters.last_device_id + 1
       RETURNING last_device_id`,
      [userId],
    );
    return num(rows[0].last_device_id);
  }
  async saveDeviceKeys(d: DeviceKeys): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO devices (user_id, device_id, username, registration_id, identity_key, signed_pre_key, kyber_pre_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (user_id, device_id) DO UPDATE SET
           username=EXCLUDED.username, registration_id=EXCLUDED.registration_id,
           identity_key=EXCLUDED.identity_key, signed_pre_key=EXCLUDED.signed_pre_key,
           kyber_pre_key=EXCLUDED.kyber_pre_key`,
        [
          d.userId,
          d.deviceId,
          d.username,
          d.registrationId,
          d.identityKey,
          JSON.stringify(d.signedPreKey),
          JSON.stringify(d.kyberPreKey),
        ],
      );
      await client.query("DELETE FROM one_time_prekeys WHERE user_id=$1 AND device_id=$2", [
        d.userId,
        d.deviceId,
      ]);
      for (const pk of d.oneTimePreKeys) {
        await client.query(
          "INSERT INTO one_time_prekeys (user_id, device_id, key_id, public_key) VALUES ($1,$2,$3,$4)",
          [d.userId, d.deviceId, pk.id, pk.publicKey],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
  private rowToDevice(r: Record<string, unknown>): DeviceKeys {
    return {
      userId: r.user_id as string,
      username: r.username as string,
      deviceId: num(r.device_id),
      registrationId: num(r.registration_id),
      identityKey: r.identity_key as string,
      signedPreKey: JSON.parse(r.signed_pre_key as string) as SignedPreKeyPublic,
      kyberPreKey: JSON.parse(r.kyber_pre_key as string) as SignedPreKeyPublic,
      // Пул одноразовых prekey управляется отдельно через popOneTimePreKey.
      oneTimePreKeys: [],
    };
  }
  async getDevice(userId: string, deviceId: number): Promise<DeviceKeys | undefined> {
    const { rows } = await this.pool.query(
      "SELECT * FROM devices WHERE user_id=$1 AND device_id=$2",
      [userId, deviceId],
    );
    return rows[0] ? this.rowToDevice(rows[0]) : undefined;
  }
  async listDevices(userId: string): Promise<DeviceKeys[]> {
    const { rows } = await this.pool.query("SELECT * FROM devices WHERE user_id=$1", [userId]);
    return rows.map((r: Record<string, unknown>) => this.rowToDevice(r));
  }
  async popOneTimePreKey(
    userId: string,
    deviceId: number,
  ): Promise<OneTimePreKeyPublic | undefined> {
    const { rows } = await this.pool.query(
      `DELETE FROM one_time_prekeys
       WHERE user_id=$1 AND device_id=$2 AND key_id = (
         SELECT key_id FROM one_time_prekeys WHERE user_id=$1 AND device_id=$2 ORDER BY key_id LIMIT 1
       )
       RETURNING key_id, public_key`,
      [userId, deviceId],
    );
    const r = rows[0];
    return r ? { id: num(r.key_id), publicKey: r.public_key as string } : undefined;
  }

  // --- очередь сообщений ---
  async enqueueMessage(toUserId: string, toDeviceId: number, m: QueuedMessage): Promise<void> {
    await this.pool.query(
      `INSERT INTO message_queue
         (id, to_user_id, to_device_id, from_username, from_device_id, ciphertext_type, ciphertext, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [m.id, toUserId, toDeviceId, m.fromUsername, m.fromDeviceId, m.ciphertextType, m.ciphertext, m.createdAt],
    );
  }
  async getMessages(userId: string, deviceId: number): Promise<QueuedMessage[]> {
    const { rows } = await this.pool.query(
      "SELECT * FROM message_queue WHERE to_user_id=$1 AND to_device_id=$2 ORDER BY created_at",
      [userId, deviceId],
    );
    return rows.map((r: Record<string, unknown>) => ({
      id: r.id as string,
      fromUsername: r.from_username as string,
      fromDeviceId: num(r.from_device_id),
      ciphertextType: num(r.ciphertext_type),
      ciphertext: r.ciphertext as string,
      createdAt: num(r.created_at),
    }));
  }
  async ackMessages(userId: string, deviceId: number, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const placeholders = ids.map((_, i) => `$${i + 3}`).join(",");
    await this.pool.query(
      `DELETE FROM message_queue WHERE to_user_id=$1 AND to_device_id=$2 AND id IN (${placeholders})`,
      [userId, deviceId, ...ids],
    );
  }

  // --- облачные чаты ---
  async addCloudMessage(m: CloudMessage): Promise<void> {
    await this.pool.query(
      `INSERT INTO cloud_messages (id, conv_key, from_username, to_username, body, media, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [m.id, m.convKey, m.fromUsername, m.toUsername, m.body, m.media ? JSON.stringify(m.media) : null, m.createdAt],
    );
  }
  async getCloudMessagesFor(username: string): Promise<CloudMessage[]> {
    const u = username.toLowerCase();
    const { rows } = await this.pool.query(
      `SELECT * FROM cloud_messages
       WHERE LOWER(from_username)=$1 OR LOWER(to_username)=$1
       ORDER BY created_at`,
      [u],
    );
    return rows.map((r: Record<string, unknown>) => this.rowToCloud(r));
  }
  private rowToCloud(r: Record<string, unknown>): CloudMessage {
    return {
      id: r.id as string,
      convKey: r.conv_key as string,
      fromUsername: r.from_username as string,
      toUsername: r.to_username as string,
      body: r.body as string,
      media: r.media ? (JSON.parse(r.media as string) as MessageMedia) : undefined,
      createdAt: num(r.created_at),
    };
  }
  async getCloudConversation(convKey: string, limit?: number, before?: number): Promise<CloudMessage[]> {
    const params: unknown[] = [convKey];
    let where = "conv_key=$1";
    if (before !== undefined) {
      params.push(before);
      where += ` AND created_at < $${params.length}`;
    }
    params.push(limit ?? 50);
    const { rows } = await this.pool.query(
      `SELECT * FROM (
         SELECT * FROM cloud_messages WHERE ${where} ORDER BY created_at DESC LIMIT $${params.length}
       ) t ORDER BY created_at ASC`,
      params,
    );
    return rows.map((r: Record<string, unknown>) => this.rowToCloud(r));
  }
  async searchCloudMessages(username: string, query: string, limit: number): Promise<CloudMessage[]> {
    const { rows } = await this.pool.query(
      // Без явного ESCAPE: в Postgres '\' и так escape-символ LIKE по умолчанию
      // (pg-mem не парсит клаузу ESCAPE). escapeLike экранирует % _ \.
      `SELECT * FROM cloud_messages
       WHERE (LOWER(from_username)=$1 OR LOWER(to_username)=$1)
         AND LOWER(body) LIKE $2
       ORDER BY created_at DESC LIMIT $3`,
      [username.toLowerCase(), `%${escapeLike(query.toLowerCase())}%`, limit],
    );
    return rows.map((r: Record<string, unknown>) => this.rowToCloud(r));
  }

  // --- беседы и каналы ---
  async createConversation(c: Conversation): Promise<void> {
    await this.pool.query(
      `INSERT INTO conversations (id, kind, title, owner_id, created_at) VALUES ($1,$2,$3,$4,$5)`,
      [c.id, c.kind, c.title, c.ownerId, c.createdAt],
    );
  }
  private rowToConversation(r: Record<string, unknown>): Conversation {
    return {
      id: r.id as string,
      kind: r.kind as ConversationKind,
      title: r.title as string,
      ownerId: r.owner_id as string,
      createdAt: num(r.created_at),
    };
  }
  async getConversation(id: string): Promise<Conversation | undefined> {
    const { rows } = await this.pool.query("SELECT * FROM conversations WHERE id=$1", [id]);
    return rows[0] ? this.rowToConversation(rows[0]) : undefined;
  }
  async listConversationsForUser(userId: string): Promise<Conversation[]> {
    const { rows } = await this.pool.query(
      `SELECT c.* FROM conversations c
         JOIN conversation_members m ON m.conv_id = c.id
       WHERE m.user_id=$1
       ORDER BY c.created_at DESC`,
      [userId],
    );
    return rows.map((r: Record<string, unknown>) => this.rowToConversation(r));
  }
  async addMember(m: ConversationMember): Promise<void> {
    await this.pool.query(
      `INSERT INTO conversation_members (conv_id, user_id, role, joined_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (conv_id, user_id) DO UPDATE SET role=EXCLUDED.role`,
      [m.convId, m.userId, m.role, m.joinedAt],
    );
  }
  async removeMember(convId: string, userId: string): Promise<void> {
    await this.pool.query("DELETE FROM conversation_members WHERE conv_id=$1 AND user_id=$2", [
      convId,
      userId,
    ]);
  }
  private rowToMember(r: Record<string, unknown>): ConversationMember {
    return {
      convId: r.conv_id as string,
      userId: r.user_id as string,
      role: r.role as MemberRole,
      joinedAt: num(r.joined_at),
    };
  }
  async getMember(convId: string, userId: string): Promise<ConversationMember | undefined> {
    const { rows } = await this.pool.query(
      "SELECT * FROM conversation_members WHERE conv_id=$1 AND user_id=$2",
      [convId, userId],
    );
    return rows[0] ? this.rowToMember(rows[0]) : undefined;
  }
  async listMembers(convId: string): Promise<ConversationMember[]> {
    const { rows } = await this.pool.query(
      "SELECT * FROM conversation_members WHERE conv_id=$1",
      [convId],
    );
    return rows.map((r: Record<string, unknown>) => this.rowToMember(r));
  }
  async addGroupMessage(m: GroupMessage): Promise<void> {
    await this.pool.query(
      `INSERT INTO group_messages (id, conv_id, from_username, body, media, created_at) VALUES ($1,$2,$3,$4,$5,$6)`,
      [m.id, m.convId, m.fromUsername, m.body, m.media ? JSON.stringify(m.media) : null, m.createdAt],
    );
  }
  private rowToGroup(r: Record<string, unknown>): GroupMessage {
    return {
      id: r.id as string,
      convId: r.conv_id as string,
      fromUsername: r.from_username as string,
      body: r.body as string,
      media: r.media ? (JSON.parse(r.media as string) as MessageMedia) : undefined,
      createdAt: num(r.created_at),
    };
  }
  async getGroupMessages(convId: string, limit?: number, before?: number): Promise<GroupMessage[]> {
    // Берём последние N по времени (старше курсора before), возвращаем хронологически.
    const params: unknown[] = [convId];
    let where = "conv_id=$1";
    if (before !== undefined) {
      params.push(before);
      where += ` AND created_at < $${params.length}`;
    }
    params.push(limit ?? 1000);
    const { rows } = await this.pool.query(
      `SELECT * FROM (
         SELECT * FROM group_messages WHERE ${where} ORDER BY created_at DESC LIMIT $${params.length}
       ) t ORDER BY created_at ASC`,
      params,
    );
    return rows.map((r: Record<string, unknown>) => this.rowToGroup(r));
  }
  async searchGroupMessages(userId: string, query: string, limit: number): Promise<GroupMessage[]> {
    const { rows } = await this.pool.query(
      `SELECT g.* FROM group_messages g
         JOIN conversation_members m ON m.conv_id = g.conv_id
       WHERE m.user_id=$1 AND LOWER(g.body) LIKE $2
       ORDER BY g.created_at DESC LIMIT $3`,
      [userId, `%${escapeLike(query.toLowerCase())}%`, limit],
    );
    return rows.map((r: Record<string, unknown>) => this.rowToGroup(r));
  }
}
