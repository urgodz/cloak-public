import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { SettingsPatch, Store } from "../store/types.js";

export interface SettingsRoutesDeps {
  store: Store;
  requireAuth: preHandlerHookHandler;
}

/** Правило поля приватности: видимость + список исключений (@юзернеймы). */
const names = {
  type: "array",
  maxItems: 200,
  items: { type: "string", minLength: 1, maxLength: 32 },
} as const;
const rule = {
  type: "object",
  required: ["value"],
  additionalProperties: false,
  properties: {
    value: { type: "string", enum: ["everyone", "contacts", "nobody"] },
    allow: names,
    deny: names,
  },
} as const;
const settingsSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    properties: {
      notifications: {
        type: "object",
        additionalProperties: false,
        properties: {
          dm: { type: "boolean" },
          groups: { type: "boolean" },
          channels: { type: "boolean" },
          sound: { type: "boolean" },
          push: { type: "boolean" },
        },
      },
      privacy: {
        type: "object",
        additionalProperties: false,
        properties: {
          avatar: rule,
          phone: rule,
          lastSeen: rule,
          forwards: rule,
          calls: rule,
          voice: rule,
          messages: rule,
          birthday: rule,
          bio: rule,
          invites: rule,
        },
      },
    },
  },
};

/**
 * Настройки пользователя (уведомления + приватность), синхронизируются между
 * устройствами через сервер.
 *   GET /me/settings — текущие настройки (или дефолтные).
 *   PUT /me/settings — слить частичный патч, вернуть итоговые.
 * Сам показ/звук уведомлений выполняет клиент — сервер лишь хранит предпочтения.
 */
export async function registerSettingsRoutes(app: FastifyInstance, deps: SettingsRoutesDeps): Promise<void> {
  const { store, requireAuth } = deps;

  app.get("/me/settings", { preHandler: requireAuth }, async (req, reply) => {
    return reply.send(await store.getSettings(req.userId!));
  });

  app.put<{ Body: SettingsPatch }>(
    "/me/settings",
    { preHandler: requireAuth, schema: settingsSchema },
    async (req, reply) => {
      const updated = await store.updateSettings(req.userId!, req.body);
      return reply.send(updated);
    },
  );
}
