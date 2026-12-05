import { newDb } from "pg-mem";
import type { Pool } from "pg";
import { PostgresStore } from "./store/postgres.js";
import { paginationScenario } from "./scenario.js";

/**
 * Курсорная пагинация против PostgreSQL-адаптера на pg-mem — проверяет, что
 * SQL с курсором before/limit реально работает. Запуск: npm run pgpaginationcheck
 */
async function run(): Promise<void> {
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  const store = new PostgresStore(new Pool() as unknown as Pool);
  await store.init();

  const failures = await paginationScenario(store);
  console.log(
    failures === 0 ? "\nPG-PAGINATION (pg-mem): ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nPG-PAGINATION ПРОВАЛЕНО: ${failures}`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("pgpaginationcheck упал:", err);
  process.exit(1);
});
