import { newDb } from "pg-mem";
import type { Pool } from "pg";
import { PostgresStore } from "./store/postgres.js";
import { groupScenario } from "./scenario.js";

/**
 * Сценарий бесед/каналов против PostgreSQL-адаптера на pg-mem — проверяет, что
 * SQL (JOIN членства, оконный подзапрос истории, новые таблицы) реально работает.
 * Запуск: npm run pggroupcheck
 */
async function run(): Promise<void> {
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  const store = new PostgresStore(new Pool() as unknown as Pool);
  await store.init();

  const failures = await groupScenario(store);
  console.log(
    failures === 0 ? "\nPG-GROUPS (pg-mem): ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nPG-GROUPS ПРОВАЛЕНО: ${failures}`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("pggroupcheck упал:", err);
  process.exit(1);
});
