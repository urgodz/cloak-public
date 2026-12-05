import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from "fastify";
import { verifyAccessToken } from "./tokens.js";

declare module "fastify" {
  interface FastifyRequest {
    /** id аутентифицированного пользователя (заполняется requireAuth). */
    userId?: string;
  }
}

/**
 * Возвращает preHandler, требующий валидный access-JWT в заголовке
 * Authorization: Bearer <token>. При успехе кладёт userId в req.userId.
 */
export function makeRequireAuth(jwtSecret: string): preHandlerHookHandler {
  return async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      await reply.code(401).send({ error: "UNAUTHORIZED", message: "Нет токена." });
      return;
    }
    try {
      const claims = await verifyAccessToken(header.slice(7), jwtSecret);
      req.userId = claims.sub;
    } catch {
      await reply.code(401).send({ error: "UNAUTHORIZED", message: "Невалидный токен." });
    }
  };
}
