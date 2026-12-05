import { loadConfig } from "./config.js";
import { buildApp } from "./app.js";
import { createStore } from "./store/factory.js";

/**
 * Точка входа gateway-сервера (фаза 1).
 * Пока используется in-memory хранилище; адаптер PostgreSQL подключается,
 * когда поднята БД (DATABASE_URL). Сервер по проекту НИКОГДА не видит
 * открытый текст сообщений.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const store = await createStore(config);
  const app = await buildApp({ config, store });

  if (!config.databaseUrl) {
    app.log.warn("Хранилище in-memory: данные не сохраняются. Задайте DATABASE_URL для PostgreSQL.");
  } else {
    app.log.info("Хранилище: PostgreSQL.");
  }
  if (!config.isProduction && config.jwtSecret.startsWith("dev-insecure")) {
    app.log.warn("Используется dev-секрет JWT. В production задайте JWT_SECRET.");
  }

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "остановка сервера...");
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: config.host, port: config.port });
}

main().catch((err) => {
  console.error("Фатальная ошибка запуска сервера:", err);
  process.exit(1);
});
