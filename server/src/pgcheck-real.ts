import pg from "pg";
import type { Pool as PoolType } from "pg";
import { PostgresStore } from "./store/postgres.js";
import { e2eScenario } from "./scenario.js";

/**
 * Прогон полного E2E против НАСТОЯЩЕГО PostgreSQL. Создаёт временную БД
 * cloak_test, гоняет сценарий и удаляет её — пользовательские данные не
 * затрагиваются.
 *
 * Требует переменную PG_ADMIN_URL — строку подключения к обслуживающей БД
 * (обычно .../postgres) с правом CREATE DATABASE. Удобно положить её в
 * server/.env (он в .gitignore) и запускать:
 *   node --env-file=.env --import tsx src/pgcheck-real.ts
 */
const TEST_DB = "cloak_test";

async function run(): Promise<void> {
  const adminUrl = process.env.PG_ADMIN_URL;
  if (!adminUrl) {
    throw new Error(
      "PG_ADMIN_URL не задан. Пример: postgres://postgres:ПАРОЛЬ@localhost:5432/postgres",
    );
  }

  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${TEST_DB}`;

  // 1. Пересоздать временную БД (через обслуживающее подключение).
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  await admin.end();
  console.log(`Создана временная БД ${TEST_DB}.`);

  // 2. Прогнать сценарий против неё.
  const pool = new pg.Pool({ connectionString: testUrl.toString() });
  let failures = 0;
  try {
    const store = new PostgresStore(pool as unknown as PoolType);
    await store.init();
    failures = await e2eScenario(store);
  } finally {
    await pool.end();
  }

  // 3. Удалить временную БД.
  const cleanup = new pg.Client({ connectionString: adminUrl });
  await cleanup.connect();
  await cleanup.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await cleanup.end();
  console.log(`Удалена временная БД ${TEST_DB}.`);

  console.log(
    failures === 0 ? "\nPG (реальный): ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nPG ПРОВАЛЕНО: ${failures}`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("pgcheck-real упал:", err);
  process.exit(1);
});
