import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { IceServerConfig } from "../config.js";

export interface CallRoutesDeps {
  requireAuth: preHandlerHookHandler;
  iceServers: IceServerConfig[];
}

/**
 * HTTP-часть звонков. Сам сигналинг идёт по WebSocket (см. ws/calls.ts).
 *   GET /calls/config — ICE-серверы (STUN/TURN) для настройки WebRTC у клиента.
 * Конфигурируется через env (STUN_URLS, TURN_URL/USERNAME/PASSWORD).
 */
export async function registerCallRoutes(app: FastifyInstance, deps: CallRoutesDeps): Promise<void> {
  app.get("/calls/config", { preHandler: deps.requireAuth }, async (_req, reply) => {
    return reply.send({ iceServers: deps.iceServers });
  });
}
