import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { randomUUID } from "node:crypto";
import type {
  Conversation,
  ConversationKind,
  ConversationMember,
  GroupMessage,
  MemberRole,
  MessageMedia,
  Store,
} from "../store/types.js";
import type { ConnectionHub } from "../ws/hub.js";
import { mediaSchema } from "../cloud/routes.js";

export interface ConversationRoutesDeps {
  store: Store;
  requireAuth: preHandlerHookHandler;
  hub: ConnectionHub;
}

/** В канале писать могут только owner/admin; в беседе — любой участник. */
function canWrite(kind: ConversationKind, role: MemberRole): boolean {
  return kind === "group" ? true : role !== "member";
}

interface CreateBody {
  kind: ConversationKind;
  title: string;
  members?: string[];
}
const createSchema = {
  body: {
    type: "object",
    required: ["kind", "title"],
    additionalProperties: false,
    properties: {
      kind: { type: "string", enum: ["group", "channel"] },
      title: { type: "string", minLength: 1, maxLength: 128 },
      members: {
        type: "array",
        maxItems: 200,
        items: { type: "string", minLength: 1, maxLength: 32 },
      },
    },
  },
};

interface AddMemberBody {
  username: string;
  role?: MemberRole;
}
const addMemberSchema = {
  body: {
    type: "object",
    required: ["username"],
    additionalProperties: false,
    properties: {
      username: { type: "string", minLength: 1, maxLength: 32 },
      role: { type: "string", enum: ["admin", "member"] },
    },
  },
};

interface SendBody {
  text?: string;
  media?: MessageMedia;
}
const sendSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    properties: {
      // текст опционален, если есть вложение (тогда это подпись).
      text: { type: "string", maxLength: 8000 },
      media: mediaSchema,
    },
  },
};

const listSchema = {
  querystring: {
    type: "object",
    additionalProperties: false,
    properties: {
      limit: { type: "integer", minimum: 1, maximum: 500 },
      before: { type: "integer", minimum: 0 },
    },
  },
};

/**
 * Беседы (группы) и каналы — cloud (НЕ E2E), как групповые чаты Telegram.
 *   POST   /conversations                       — создать беседу/канал.
 *   GET    /conversations                       — мои беседы/каналы.
 *   GET    /conversations/:id                   — детали + участники.
 *   POST   /conversations/:id/members           — добавить участника (owner/admin).
 *   DELETE /conversations/:id/members/:username  — удалить/выйти.
 *   GET    /conversations/:id/messages          — история.
 *   POST   /conversations/:id/messages          — отправить (в канале — только owner/admin).
 * Реалтайм — тем же hub, кадром {type:"group", message}.
 */
export async function registerConversationRoutes(
  app: FastifyInstance,
  deps: ConversationRoutesDeps,
): Promise<void> {
  const { store, requireAuth, hub } = deps;

  /** Публичное представление участника (с @юзернеймом). */
  async function memberView(m: ConversationMember): Promise<{
    username: string;
    role: MemberRole;
    joinedAt: number;
  } | null> {
    const u = await store.getUserById(m.userId);
    if (!u) return null;
    return { username: u.username, role: m.role, joinedAt: m.joinedAt };
  }

  function convView(c: Conversation, myRole: MemberRole): object {
    return {
      id: c.id,
      kind: c.kind,
      title: c.title,
      ownerId: c.ownerId,
      createdAt: c.createdAt,
      myRole,
    };
  }

  app.post<{ Body: CreateBody }>(
    "/conversations",
    { preHandler: requireAuth, schema: createSchema },
    async (req, reply) => {
      const me = await store.getUserById(req.userId!);
      if (!me) return reply.code(401).send({ error: "UNAUTHORIZED" });

      const now = Date.now();
      const conv: Conversation = {
        id: randomUUID(),
        kind: req.body.kind,
        title: req.body.title,
        ownerId: me.id,
        createdAt: now,
      };
      await store.createConversation(conv);
      await store.addMember({ convId: conv.id, userId: me.id, role: "owner", joinedAt: now });

      // Добавляем переданных участников (по @юзернейму). Неизвестных пропускаем.
      const added: string[] = [];
      const missing: string[] = [];
      for (const uname of req.body.members ?? []) {
        const u = await store.getUserByUsername(uname);
        if (!u) {
          missing.push(uname);
          continue;
        }
        if (u.id === me.id) continue;
        await store.addMember({ convId: conv.id, userId: u.id, role: "member", joinedAt: now });
        added.push(u.username);
      }

      return reply.code(201).send({
        conversation: convView(conv, "owner"),
        added,
        missing,
      });
    },
  );

  app.get("/conversations", { preHandler: requireAuth }, async (req, reply) => {
    const me = await store.getUserById(req.userId!);
    if (!me) return reply.code(401).send({ error: "UNAUTHORIZED" });
    const convs = await store.listConversationsForUser(me.id);
    const out = await Promise.all(
      convs.map(async (c) => {
        const m = await store.getMember(c.id, me.id);
        return convView(c, m?.role ?? "member");
      }),
    );
    return reply.send({ conversations: out });
  });

  app.get<{ Params: { id: string } }>(
    "/conversations/:id",
    { preHandler: requireAuth },
    async (req, reply) => {
      const conv = await store.getConversation(req.params.id);
      if (!conv) return reply.code(404).send({ error: "CONV_NOT_FOUND" });
      const mine = await store.getMember(conv.id, req.userId!);
      if (!mine) return reply.code(403).send({ error: "NOT_A_MEMBER" });
      const members = (await Promise.all((await store.listMembers(conv.id)).map(memberView))).filter(
        (m): m is { username: string; role: MemberRole; joinedAt: number } => m !== null,
      );
      return reply.send({ conversation: convView(conv, mine.role), members });
    },
  );

  app.post<{ Params: { id: string }; Body: AddMemberBody }>(
    "/conversations/:id/members",
    { preHandler: requireAuth, schema: addMemberSchema },
    async (req, reply) => {
      const conv = await store.getConversation(req.params.id);
      if (!conv) return reply.code(404).send({ error: "CONV_NOT_FOUND" });
      const mine = await store.getMember(conv.id, req.userId!);
      if (!mine) return reply.code(403).send({ error: "NOT_A_MEMBER" });
      if (mine.role === "member") return reply.code(403).send({ error: "FORBIDDEN" });

      const target = await store.getUserByUsername(req.body.username);
      if (!target) return reply.code(404).send({ error: "USER_NOT_FOUND" });
      // Назначать/менять admin может только owner; иначе — обычный участник.
      const role: MemberRole = req.body.role === "admin" && mine.role === "owner" ? "admin" : "member";

      const existing = await store.getMember(conv.id, target.id);
      if (existing) {
        // Повторное добавление = смена роли (только owner, и не у самого owner).
        if (mine.role === "owner" && req.body.role && target.id !== conv.ownerId) {
          await store.addMember({ convId: conv.id, userId: target.id, role, joinedAt: existing.joinedAt });
          return reply.send({ username: target.username, role });
        }
        return reply.code(409).send({ error: "ALREADY_MEMBER" });
      }

      await store.addMember({ convId: conv.id, userId: target.id, role, joinedAt: Date.now() });
      return reply.code(201).send({ username: target.username, role });
    },
  );

  app.delete<{ Params: { id: string; username: string } }>(
    "/conversations/:id/members/:username",
    { preHandler: requireAuth },
    async (req, reply) => {
      const conv = await store.getConversation(req.params.id);
      if (!conv) return reply.code(404).send({ error: "CONV_NOT_FOUND" });
      const mine = await store.getMember(conv.id, req.userId!);
      if (!mine) return reply.code(403).send({ error: "NOT_A_MEMBER" });

      const target = await store.getUserByUsername(req.params.username);
      if (!target) return reply.code(404).send({ error: "USER_NOT_FOUND" });
      if (target.id === conv.ownerId) {
        return reply.code(403).send({ error: "CANNOT_REMOVE_OWNER" });
      }
      const isSelf = target.id === req.userId;
      // Себя удалить (выйти) можно всегда; других — только owner/admin.
      if (!isSelf && mine.role === "member") {
        return reply.code(403).send({ error: "FORBIDDEN" });
      }
      await store.removeMember(conv.id, target.id);
      return reply.code(204).send();
    },
  );

  app.get<{ Params: { id: string }; Querystring: { limit?: number; before?: number } }>(
    "/conversations/:id/messages",
    { preHandler: requireAuth, schema: listSchema },
    async (req, reply) => {
      const conv = await store.getConversation(req.params.id);
      if (!conv) return reply.code(404).send({ error: "CONV_NOT_FOUND" });
      const mine = await store.getMember(conv.id, req.userId!);
      if (!mine) return reply.code(403).send({ error: "NOT_A_MEMBER" });
      const messages = await store.getGroupMessages(conv.id, req.query.limit, req.query.before);
      return reply.send({ messages });
    },
  );

  app.post<{ Params: { id: string }; Body: SendBody }>(
    "/conversations/:id/messages",
    { preHandler: requireAuth, schema: sendSchema },
    async (req, reply) => {
      const conv = await store.getConversation(req.params.id);
      if (!conv) return reply.code(404).send({ error: "CONV_NOT_FOUND" });
      const mine = await store.getMember(conv.id, req.userId!);
      if (!mine) return reply.code(403).send({ error: "NOT_A_MEMBER" });
      if (!canWrite(conv.kind, mine.role)) {
        return reply.code(403).send({ error: "READ_ONLY", message: "В этом канале писать могут только админы." });
      }
      const me = await store.getUserById(req.userId!);
      if (!me) return reply.code(401).send({ error: "UNAUTHORIZED" });

      const text = req.body.text ?? "";
      if (!text && !req.body.media) {
        return reply.code(400).send({ error: "EMPTY_MESSAGE", message: "Нужен текст или вложение." });
      }

      const msg: GroupMessage = {
        id: randomUUID(),
        convId: conv.id,
        fromUsername: me.username,
        body: text,
        media: req.body.media,
        createdAt: Date.now(),
      };
      await store.addGroupMessage(msg);

      // Реалтайм-доставка всем участникам на все их устройства.
      const frame = { type: "group", message: msg };
      for (const m of await store.listMembers(conv.id)) {
        hub.sendToUser(m.userId, frame);
      }
      return reply.code(201).send({ id: msg.id, createdAt: msg.createdAt });
    },
  );
}
