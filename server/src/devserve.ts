import { loadConfig } from "./config.js";
import { buildApp } from "./app.js";
import { createStore } from "./store/factory.js";

/**
 * Dev-сервер для локального «пощупать»: поднимает gateway И сразу сидит
 * фиксированный инвайт-код в ТОМ ЖЕ процессе (важно для in-memory хранилища,
 * где обычный CLI создаёт инвайт в отдельной памяти).
 *
 * Запуск: npm run dev:seed
 * Код инвайта по умолчанию CLOAK-DEV (переопределяется DEV_INVITE_CODE).
 * НЕ для production.
 */
const DEV_INVITE = process.env.DEV_INVITE_CODE ?? "CLOAK-DEV";

async function main(): Promise<void> {
  const config = loadConfig();
  const store = await createStore(config);
  const app = await buildApp({ config, store });

  // Пул инвайтов для локального теста нескольких юзеров (CLOAK-DEV, -2..-5).
  const codes = [DEV_INVITE, ...[2, 3, 4, 5].map((n) => `${DEV_INVITE}-${n}`)];
  for (const code of codes) {
    await store.createInvite({ code, createdAt: Date.now() });
  }

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, "остановка dev-сервера...");
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: config.host, port: config.port });
  app.log.info(
    `DEV: gateway на http://localhost:${config.port} | инвайт-код для регистрации: ${DEV_INVITE}`,
  );
}

main().catch((err) => {
  console.error("Фатальная ошибка dev-сервера:", err);
  process.exit(1);
});
