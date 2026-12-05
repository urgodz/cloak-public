import pg from "pg";
import { loadConfig } from "./config.js";
import { MIGRATIONS_SQL, SCHEMA_SQL } from "./store/postgres.js";

/**
 * Применение схемы БД на сервере. Запуск: npm run migrate
 * (внутри docker compose: docker compose exec server node dist/migrate.js)
 */
async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.databaseUrl) {
    throw new Error("DATABASE_URL не задан — нечего мигрировать.");
  }
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  try {
    for (const stmt of SCHEMA_SQL.split(";")) {
      const sql = stmt.trim();
      if (sql) await pool.query(sql);
    }
    // Догоняющие ALTER'ы для уже существующих БД (добавляют недостающие колонки).
    for (const sql of MIGRATIONS_SQL) {
      try {
        await pool.query(sql);
      } catch (err) {
        console.warn(`Пропуск миграции (уже применена?): ${sql}`, (err as Error).message);
      }
    }
    console.log("Миграции применены.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Ошибка миграции:", err);
  process.exit(1);
});
