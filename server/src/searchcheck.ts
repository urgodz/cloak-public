import { MemoryStore } from "./store/memory.js";
import { searchScenario } from "./scenario.js";

/** Поиск по сообщениям против in-memory хранилища. Запуск: npm run searchcheck */
async function run(): Promise<void> {
  const failures = await searchScenario(new MemoryStore());
  console.log(failures === 0 ? "\nSEARCH: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nSEARCH ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("searchcheck упал:", err);
  process.exit(1);
});
