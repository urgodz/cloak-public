import { MemoryStore } from "./store/memory.js";
import { groupScenario } from "./scenario.js";

/** Беседы/каналы против in-memory хранилища. Запуск: npm run groupcheck */
async function run(): Promise<void> {
  const failures = await groupScenario(new MemoryStore());
  console.log(failures === 0 ? "\nGROUPS: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nGROUPS ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("groupcheck упал:", err);
  process.exit(1);
});
