import { newDb } from "pg-mem";
import type { Pool } from "pg";
import { PostgresStore } from "./store/postgres.js";
import { contactScenario } from "./scenario.js";

/** Контакты против PostgreSQL-адаптера на pg-mem. Запуск: npm run pgcontactcheck */
async function run(): Promise<void> {
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  const store = new PostgresStore(new Pool() as unknown as Pool);
  await store.init();

  const failures = await contactScenario(store);
  console.log(
    failures === 0 ? "\nPG-CONTACTS (pg-mem): ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nPG-CONTACTS ПРОВАЛЕНО: ${failures}`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("pgcontactcheck упал:", err);
  process.exit(1);
});
