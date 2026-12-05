import { newDb } from "pg-mem";
import type { Pool } from "pg";
import { PostgresStore } from "./store/postgres.js";
import { e2eScenario } from "./scenario.js";

/**
 * Прогон полного E2E-сценария против PostgreSQL-адаптера, но на in-memory
 * эмуляторе Postgres (pg-mem) — проверяет, что SQL реально работает, без
 * установки настоящей БД. Запуск: npm run pgcheck
 */
async function run(): Promise<void> {
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  const store = new PostgresStore(new Pool() as unknown as Pool);
  await store.init();

  const failures = await e2eScenario(store);
  console.log(
    failures === 0 ? "\nPG (pg-mem): ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nPG ПРОВАЛЕНО: ${failures}`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("pgcheck упал:", err);
  process.exit(1);
});
