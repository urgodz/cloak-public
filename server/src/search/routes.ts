import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { Conversation, Store } from "../store/types.js";

export interface SearchRoutesDeps {
  store: Store;
  requireAuth: preHandlerHookHandler;
}

interface SearchQuery {
  q: string;
  limit?: number;
}
const searchSchema = {
  querystring: {
    type: "object",
    required: ["q"],
    additionalProperties: false,
    properties: {
      q: { type: "string", minLength: 1, maxLength: 64 },
      limit: { type: "integer", minimum: 1, maximum: 100 },
    },
  },
};

/**
 * Поиск по сообщениям внутри чатов пользователя (НЕ E2E — только cloud).
 *   GET /search/messages?q=<текст>&limit=N
 * Возвращает совпадения раздельно: облачные 1:1 и беседы/каналы. Групповые
 * совпадения обогащаются названием и типом беседы для удобного отображения.
 * Секретные (E2E) чаты НЕ ищутся на сервере — их текст там отсутствует.
 */
export async function registerSearchRoutes(app: FastifyInstance, deps: SearchRoutesDeps): Promise<void> {
  const { store, requireAuth } = deps;

  app.get<{ Querystring: SearchQuery }>(
    "/search/messages",
    { preHandler: requireAuth, schema: searchSchema },
    async (req, reply) => {
      const me = await store.getUserById(req.userId!);
      if (!me) return reply.code(401).send({ error: "UNAUTHORIZED" });
      const limit = req.query.limit ?? 30;

      const cloud = await store.searchCloudMessages(me.username, req.query.q, limit);
      const groupHits = await store.searchGroupMessages(me.id, req.query.q, limit);

      // Обогащаем групповые совпадения названием/типом беседы (кэш по convId).
      const convCache = new Map<string, Conversation | undefined>();
      const groups = [];
      for (const m of groupHits) {
        if (!convCache.has(m.convId)) convCache.set(m.convId, await store.getConversation(m.convId));
        const conv = convCache.get(m.convId);
        groups.push({ ...m, convTitle: conv?.title ?? null, kind: conv?.kind ?? null });
      }

      return reply.send({ cloud, groups });
    },
  );
}
