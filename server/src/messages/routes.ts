import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { randomUUID } from "node:crypto";
import type { QueuedMessage, Store } from "../store/types.js";
import type { ConnectionHub } from "../ws/hub.js";

export interface MessageRoutesDeps {
  store: Store;
  requireAuth: preHandlerHookHandler;
  hub: ConnectionHub;
}

interface SendBody {
  toUsername: string;
  toDeviceId: number;
  fromDeviceId: number;
  ciphertextType: number;
  ciphertext: string;
}

const sendSchema = {
  body: {
    type: "object",
    required: ["toUsername", "toDeviceId", "fromDeviceId", "ciphertextType", "ciphertext"],
    additionalProperties: false,
    properties: {
      toUsername: { type: "string", minLength: 1, maxLength: 32 },
      toDeviceId: { type: "integer", minimum: 1 },
      fromDeviceId: { type: "integer", minimum: 1 },
      ciphertextType: { type: "integer" },
      ciphertext: { type: "string", minLength: 1 },
    },
  },
};
const deviceQuerySchema = {
  querystring: {
    type: "object",
    required: ["deviceId"],
    properties: { deviceId: { type: "integer", minimum: 1 } },
  },
};
const ackSchema = {
  body: {
    type: "object",
    required: ["deviceId", "ids"],
    additionalProperties: false,
    properties: {
      deviceId: { type: "integer", minimum: 1 },
      ids: { type: "array", items: { type: "string" }, maxItems: 500 },
    },
  },
};

export async function registerMessageRoutes(
  app: FastifyInstance,
  deps: MessageRoutesDeps,
): Promise<void> {
  const { store, requireAuth, hub } = deps;

  // Положить шифрблоб в очередь получателя. Сервер не способен его прочитать.
  app.post<{ Body: SendBody }>(
    "/messages",
    { preHandler: requireAuth, schema: sendSchema },
    async (req, reply) => {
      const sender = await store.getUserById(req.userId!);
      if (!sender) return reply.code(401).send({ error: "UNAUTHORIZED" });

      // Отправитель должен владеть указанным fromDeviceId.
      if (!(await store.getDevice(sender.id, req.body.fromDeviceId))) {
        return reply.code(400).send({ error: "UNKNOWN_SENDER_DEVICE" });
      }

      const recipient = await store.getUserByUsername(req.body.toUsername);
      if (!recipient || !(await store.getDevice(recipient.id, req.body.toDeviceId))) {
        return reply.code(404).send({ error: "RECIPIENT_NOT_FOUND" });
      }

      const msg: QueuedMessage = {
        id: randomUUID(),
        fromUsername: sender.username,
        fromDeviceId: req.body.fromDeviceId,
        ciphertextType: req.body.ciphertextType,
        ciphertext: req.body.ciphertext,
        createdAt: Date.now(),
      };
      await store.enqueueMessage(recipient.id, req.body.toDeviceId, msg);
      // Реалтайм-пуш, если получатель сейчас онлайн (в очереди остаётся до ack).
      const delivered = hub.deliver(recipient.id, req.body.toDeviceId, msg);
      return reply.code(202).send({ id: msg.id, delivered });
    },
  );

  // Забрать очередь сообщений для своего устройства.
  app.get<{ Querystring: { deviceId: number } }>(
    "/messages",
    { preHandler: requireAuth, schema: deviceQuerySchema },
    async (req, reply) => {
      const userId = req.userId!;
      if (!(await store.getDevice(userId, req.query.deviceId))) {
        return reply.code(403).send({ error: "NOT_YOUR_DEVICE" });
      }
      return reply.send({ messages: await store.getMessages(userId, req.query.deviceId) });
    },
  );

  // Подтвердить доставку — сообщения удаляются из очереди.
  app.post<{ Body: { deviceId: number; ids: string[] } }>(
    "/messages/ack",
    { preHandler: requireAuth, schema: ackSchema },
    async (req, reply) => {
      const userId = req.userId!;
      if (!(await store.getDevice(userId, req.body.deviceId))) {
        return reply.code(403).send({ error: "NOT_YOUR_DEVICE" });
      }
      await store.ackMessages(userId, req.body.deviceId, req.body.ids);
      return reply.send({ acked: req.body.ids.length });
    },
  );
}
