import { MemoryStore } from "./store/memory.js";
import { settingsScenario } from "./scenario.js";

/** Настройки уведомлений/приватности против in-memory. Запуск: npm run settingscheck */
async function run(): Promise<void> {
  const failures = await settingsScenario(new MemoryStore());
  console.log(failures === 0 ? "\nSETTINGS: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nSETTINGS ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("settingscheck упал:", err);
  process.exit(1);
});
