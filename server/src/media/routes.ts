import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { FileMediaStore } from "./store.js";

export interface MediaRoutesDeps {
  media: FileMediaStore;
  requireAuth: preHandlerHookHandler;
  maxBytes: number;
}

/**
 * Загрузка/скачивание зашифрованных медиа-блобов. Тело — application/octet-stream
 * (сырые байты шифртекста). Сервер не видит содержимого и не имеет ключа.
 */
export async function registerMediaRoutes(
  app: FastifyInstance,
  deps: MediaRoutesDeps,
): Promise<void> {
  const { media, requireAuth, maxBytes } = deps;

  app.post(
    "/media",
    { preHandler: requireAuth, bodyLimit: maxBytes },
    async (req, reply) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        return reply.code(400).send({ error: "EMPTY_BODY", message: "Пустое тело." });
      }
      const id = await media.put(body);
      return reply.code(201).send({ id, size: body.length });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/media/:id",
    { preHandler: requireAuth },
    async (req, reply) => {
      const bytes = await media.get(req.params.id);
      if (!bytes) return reply.code(404).send({ error: "NOT_FOUND" });
      return reply.header("content-type", "application/octet-stream").send(bytes);
    },
  );
}
