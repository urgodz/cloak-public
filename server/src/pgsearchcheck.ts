import { newDb } from "pg-mem";
import type { Pool } from "pg";
import { PostgresStore } from "./store/postgres.js";
import { searchScenario } from "./scenario.js";

/**
 * Поиск по сообщениям против PostgreSQL-адаптера на pg-mem — проверяет, что SQL
 * (LIKE по тексту, JOIN членства) реально работает. Запуск: npm run pgsearchcheck
 */
async function run(): Promise<void> {
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  const store = new PostgresStore(new Pool() as unknown as Pool);
  await store.init();

  const failures = await searchScenario(store);
  console.log(
    failures === 0 ? "\nPG-SEARCH (pg-mem): ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nPG-SEARCH ПРОВАЛЕНО: ${failures}`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("pgsearchcheck упал:", err);
  process.exit(1);
});
