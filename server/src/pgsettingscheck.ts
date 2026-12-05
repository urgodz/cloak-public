import { newDb } from "pg-mem";
import type { Pool } from "pg";
import { PostgresStore } from "./store/postgres.js";
import { settingsScenario } from "./scenario.js";

/**
 * Настройки против PostgreSQL-адаптера на pg-mem — проверяет хранение JSON-настроек
 * в колонке settings и мердж. Запуск: npm run pgsettingscheck
 */
async function run(): Promise<void> {
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  const store = new PostgresStore(new Pool() as unknown as Pool);
  await store.init();

  const failures = await settingsScenario(store);
  console.log(
    failures === 0 ? "\nPG-SETTINGS (pg-mem): ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nPG-SETTINGS ПРОВАЛЕНО: ${failures}`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("pgsettingscheck упал:", err);
  process.exit(1);
});
