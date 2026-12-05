import { MemoryStore } from "./store/memory.js";
import { attachmentScenario } from "./scenario.js";

/** Вложения в сообщениях против in-memory. Запуск: npm run attachcheck */
async function run(): Promise<void> {
  const failures = await attachmentScenario(new MemoryStore());
  console.log(failures === 0 ? "\nATTACH: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nATTACH ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("attachcheck упал:", err);
  process.exit(1);
});
