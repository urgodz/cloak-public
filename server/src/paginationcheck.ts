import { MemoryStore } from "./store/memory.js";
import { paginationScenario } from "./scenario.js";

/** Курсорная пагинация против in-memory хранилища. Запуск: npm run paginationcheck */
async function run(): Promise<void> {
  const failures = await paginationScenario(new MemoryStore());
  console.log(failures === 0 ? "\nPAGINATION: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nPAGINATION ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("paginationcheck упал:", err);
  process.exit(1);
});
