import { e2eScenario } from "./scenario.js";
import { MemoryStore } from "./store/memory.js";

/**
 * Сквозная проверка E2E против in-memory хранилища. Запуск: npm run e2e
 */
e2eScenario(new MemoryStore())
  .then((failures) => {
    console.log(failures === 0 ? "\nE2E (memory): ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nE2E ПРОВАЛЕНО: ${failures}`);
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error("e2e упал:", err);
    process.exit(1);
  });
