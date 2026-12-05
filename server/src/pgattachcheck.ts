import { newDb } from "pg-mem";
import type { Pool } from "pg";
import { PostgresStore } from "./store/postgres.js";
import { attachmentScenario } from "./scenario.js";

/**
 * Вложения в сообщениях против PostgreSQL-адаптера на pg-mem — проверяет
 * хранение media-JSON в cloud_messages/group_messages. Запуск: npm run pgattachcheck
 */
async function run(): Promise<void> {
  const db = newDb();
  const { Pool } = db.adapters.createPg();
  const store = new PostgresStore(new Pool() as unknown as Pool);
  await store.init();

  const failures = await attachmentScenario(store);
  console.log(
    failures === 0 ? "\nPG-ATTACH (pg-mem): ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nPG-ATTACH ПРОВАЛЕНО: ${failures}`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("pgattachcheck упал:", err);
  process.exit(1);
});
