import pg from "pg";
import type { Config } from "../config.js";
import type { Store } from "./types.js";
import { MemoryStore } from "./memory.js";
import { PostgresStore } from "./postgres.js";

/**
 * Выбор хранилища: PostgreSQL при заданном DATABASE_URL, иначе in-memory
 * (для локальной разработки; данные не персистятся).
 */
export async function createStore(config: Config): Promise<Store> {
  if (config.databaseUrl) {
    const pool = new pg.Pool({ connectionString: config.databaseUrl });
    const store = new PostgresStore(pool);
    await store.init();
    return store;
  }
  return new MemoryStore();
}
