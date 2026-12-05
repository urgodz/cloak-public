import { MemoryStore } from "./store/memory.js";
import { contactScenario } from "./scenario.js";

/** Контакты против in-memory. Запуск: npm run contactcheck */
async function run(): Promise<void> {
  const failures = await contactScenario(new MemoryStore());
  console.log(failures === 0 ? "\nCONTACTS: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nCONTACTS ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("contactcheck упал:", err);
  process.exit(1);
});
