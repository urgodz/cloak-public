import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { randomUUID } from "node:crypto";
import { cloudConvKey, type CloudMessage, type MessageMedia, type Store } from "../store/types.js";
import type { ConnectionHub } from "../ws/hub.js";

export interface CloudRoutesDeps {
  store: Store;
  requireAuth: preHandlerHookHandler;
  hub: ConnectionHub;
}

/** JSON-схема вложения (ссылка на блоб в /media + метаданные). */
export const mediaSchema = {
  type: "object",
  required: ["id", "name", "mime", "size"],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1, maxLength: 128 },
    name: { type: "string", minLength: 1, maxLength: 256 },
    mime: { type: "string", minLength: 1, maxLength: 128 },
    size: { type: "integer", minimum: 0 },
  },
} as const;

interface SendBody {
  toUsername: string;
  text?: string;
  media?: MessageMedia;
}

const sendSchema = {
  body: {
    type: "object",
    required: ["toUsername"],
    additionalProperties: false,
    properties: {
      toUsername: { type: "string", minLength: 1, maxLength: 32 },
      // текст опционален, если есть вложение (тогда это подпись).
      text: { type: "string", maxLength: 8000 },
      media: mediaSchema,
    },
  },
};

interface PageQuery {
  peer: string;
  before?: number;
  limit?: number;
}
const pageSchema = {
  querystring: {
    type: "object",
    required: ["peer"],
    additionalProperties: false,
    properties: {
      peer: { type: "string", minLength: 1, maxLength: 32 },
      before: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: 200 },
    },
  },
};

/**
 * Облачные чаты (НЕ E2E): сервер хранит текст и синхронизирует между
 * устройствами. Реалтайм — через тот же hub, что и секретные, кадром
 * {type:"cloud", message}. Клиент дедуплицирует по id.
 */
export async function registerCloudRoutes(
  app: FastifyInstance,
  deps: CloudRoutesDeps,
): Promise<void> {
  const { store, requireAuth, hub } = deps;

  app.post<{ Body: SendBody }>(
    "/cloud/messages",
    { preHandler: requireAuth, schema: sendSchema },
    async (req, reply) => {
      const sender = await store.getUserById(req.userId!);
      if (!sender) return reply.code(401).send({ error: "UNAUTHORIZED" });
      const recipient = await store.getUserByUsername(req.body.toUsername);
      if (!recipient) return reply.code(404).send({ error: "RECIPIENT_NOT_FOUND" });

      const text = req.body.text ?? "";
      if (!text && !req.body.media) {
        return reply.code(400).send({ error: "EMPTY_MESSAGE", message: "Нужен текст или вложение." });
      }

      const msg: CloudMessage = {
        id: randomUUID(),
        convKey: cloudConvKey(sender.username, recipient.username),
        fromUsername: sender.username,
        toUsername: recipient.username,
        body: text,
        media: req.body.media,
        createdAt: Date.now(),
      };
      await store.addCloudMessage(msg);

      // Доставляем обоим участникам на все устройства (синхронизация).
      const frame = { type: "cloud", message: msg };
      hub.sendToUser(recipient.id, frame);
      hub.sendToUser(sender.id, frame);

      return reply.code(201).send({ id: msg.id, createdAt: msg.createdAt });
    },
  );

  // Синхронизация: все облачные сообщения пользователя. Клиент группирует по
  // собеседнику. Используется при первом входе/полной пересинхронизации.
  app.get("/cloud/sync", { preHandler: requireAuth }, async (req, reply) => {
    const me = await store.getUserById(req.userId!);
    if (!me) return reply.code(401).send({ error: "UNAUTHORIZED" });
    return reply.send({ messages: await store.getCloudMessagesFor(me.username) });
  });

  // Страница одного 1:1 диалога с собеседником (постраничная подгрузка истории).
  //   GET /cloud/messages?peer=<username>&before=<ts>&limit=N
  // Возвращает последние N сообщений старше курсора before, в хронологическом
  // порядке (для подгрузки «вверх»).
  app.get<{ Querystring: PageQuery }>(
    "/cloud/messages",
    { preHandler: requireAuth, schema: pageSchema },
    async (req, reply) => {
      const me = await store.getUserById(req.userId!);
      if (!me) return reply.code(401).send({ error: "UNAUTHORIZED" });
      const peer = await store.getUserByUsername(req.query.peer);
      if (!peer) return reply.code(404).send({ error: "PEER_NOT_FOUND" });
      const key = cloudConvKey(me.username, peer.username);
      const messages = await store.getCloudConversation(key, req.query.limit, req.query.before);
      return reply.send({ messages });
    },
  );
}
