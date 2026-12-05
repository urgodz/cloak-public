import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import type { Config } from "./config.js";
import type { Store } from "./store/types.js";
import { registerAuthRoutes } from "./auth/routes.js";
import { makeRequireAuth } from "./auth/middleware.js";
import { registerKeyRoutes } from "./keys/routes.js";
import { registerMessageRoutes } from "./messages/routes.js";
import { ConnectionHub } from "./ws/hub.js";
import { registerWebSocketGateway } from "./ws/gateway.js";
import { FileMediaStore } from "./media/store.js";
import { registerMediaRoutes } from "./media/routes.js";
import { registerCloudRoutes } from "./cloud/routes.js";
import { registerUserRoutes } from "./users/routes.js";
import { registerConversationRoutes } from "./conversations/routes.js";
import { registerSearchRoutes } from "./search/routes.js";
import { registerSettingsRoutes } from "./settings/routes.js";
import { registerCallRoutes } from "./calls/routes.js";
import { registerContactRoutes } from "./contacts/routes.js";
import { makeRateLimitHook } from "./security/ratelimit.js";

export interface BuildOptions {
  config: Config;
  store: Store;
}

/**
 * Фабрика приложения. Вынесена отдельно от запуска, чтобы тесты могли
 * использовать app.inject() без открытия портов.
 */
export async function buildApp({ config, store }: BuildOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      // Не логируем токены и телефон (особо чувствителен; тела и так не логируем).
      redact: ["req.headers.authorization", "req.body.phone", "req.body.password"],
    },
    // Лимит обычного (JSON) тела — защита от раздутых запросов. Медиа-блобы
    // идут через octet-stream со своим (большим) лимитом ниже.
    bodyLimit: config.bodyLimitBytes,
    // Доверяем заголовкам прокси (X-Forwarded-For) для корректного req.ip,
    // т.к. сервер работает за reverse-proxy с TLS.
    trustProxy: true,
  });

  await app.register(websocket);

  // Защитные заголовки на все ответы (API потребляется натив-клиентами, но
  // базовые заголовки безопасности всё равно ставим).
  app.addHook("onRequest", async (_req, reply) => {
    reply.headers({
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
    });
    if (config.isProduction) {
      reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
    }
  });

  // Ограничение частоты запросов (антибрутфорс/антифлуд) — самый ранний хук.
  app.addHook("onRequest", makeRateLimitHook(config.rateLimit, config.jwtSecret));

  // Сырые байты для медиа-блобов (шифртекст). Лимит — из конфига.
  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: config.mediaMaxBytes },
    (_req, body, done) => done(null, body),
  );

  app.get("/health", async () => ({
    status: "ok",
    service: "cloak-gateway",
    phase: 1,
    time: new Date().toISOString(),
  }));

  const requireAuth = makeRequireAuth(config.jwtSecret);
  const hub = new ConnectionHub();
  await registerAuthRoutes(app, { store, jwtSecret: config.jwtSecret });
  await registerKeyRoutes(app, { store, requireAuth });
  await registerMessageRoutes(app, { store, requireAuth, hub });
  await registerWebSocketGateway(app, {
    store,
    jwtSecret: config.jwtSecret,
    hub,
    maxWsPerUser: config.wsMaxPerUser,
  });
  await registerMediaRoutes(app, {
    media: new FileMediaStore(config.mediaDir),
    requireAuth,
    maxBytes: config.mediaMaxBytes,
  });
  await registerCloudRoutes(app, { store, requireAuth, hub });
  await registerUserRoutes(app, { store, requireAuth, hub });
  await registerConversationRoutes(app, { store, requireAuth, hub });
  await registerSearchRoutes(app, { store, requireAuth });
  await registerSettingsRoutes(app, { store, requireAuth });
  await registerCallRoutes(app, { requireAuth, iceServers: config.iceServers });
  await registerContactRoutes(app, { store, requireAuth });

  return app;
}
