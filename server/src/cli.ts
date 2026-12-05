import { loadConfig } from "./config.js";
import { createStore } from "./store/factory.js";
import { createInvite } from "./auth/invites.js";

/**
 * Админ-CLI. Запуск (в деплое):
 *   docker compose exec server node dist/cli.js invite:create [count] [--ttl-days N]
 * Локально: npm run cli -- invite:create 5
 *
 * Инвайты пишутся в то же хранилище, что и сервер (PostgreSQL при DATABASE_URL).
 */
const HELP = `Команды:
  invite:create [count] [--ttl-days N]   создать инвайт-код(ы)
  admin:set <username> [on|off]          выдать/снять права админа`;

function parseTtlMs(args: string[]): number | undefined {
  const i = args.indexOf("--ttl-days");
  if (i === -1) return undefined;
  const days = Number(args[i + 1]);
  if (!Number.isFinite(days) || days <= 0) throw new Error("--ttl-days требует положительное число");
  return days * 24 * 60 * 60 * 1000;
}

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  const config = loadConfig();

  if (!config.databaseUrl) {
    console.warn(
      "ВНИМАНИЕ: DATABASE_URL не задан — используется in-memory хранилище, " +
        "инвайт исчезнет вместе с процессом. Для боевого использования задайте DATABASE_URL.",
    );
  }

  const store = await createStore(config);

  switch (cmd) {
    case "invite:create": {
      const count = Math.max(1, Number(args[0] ?? "1") | 0);
      const ttlMs = parseTtlMs(args);
      console.log(`Создаю ${count} инвайт-код(ов)${ttlMs ? " с TTL" : ""}:`);
      for (let i = 0; i < count; i++) {
        const invite = await createInvite(store, ttlMs);
        console.log(invite.code);
      }
      break;
    }
    case "admin:set": {
      const username = args[0];
      if (!username) throw new Error("Использование: admin:set <username> [on|off]");
      const enable = (args[1] ?? "on").toLowerCase() !== "off";
      const ok = await store.setAdmin(username, enable);
      console.log(
        ok
          ? `@${username}: админ ${enable ? "включён" : "выключен"}.`
          : `Пользователь @${username} не найден.`,
      );
      break;
    }
    default:
      console.log(HELP);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("CLI ошибка:", err);
  process.exit(1);
});
