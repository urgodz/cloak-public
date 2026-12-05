import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { MemoryStore } from "./store/memory.js";
import { signUpAndLogin } from "./scenario.js";

/**
 * Проверка медиа-эндпоинтов: загрузка шифрблоба, скачивание, требование
 * авторизации, 404 для отсутствующего id. Запуск: npm run mediacheck
 */
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

async function run(): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "cloak-media-"));
  const config = { ...loadConfig(), mediaDir: dir };
  const store = new MemoryStore();
  const app = await buildApp({ config, store });

  const token = await signUpAndLogin(app, store, "alice", "correcthorse");
  const auth = { authorization: `Bearer ${token}` };
  // Имитация шифрблоба — произвольные байты (как будто зашифрованный файл).
  const blob = Buffer.from([0, 1, 2, 250, 251, 255, 42, 7, 7, 7]);

  // Загрузка без токена запрещена.
  const noAuth = await app.inject({
    method: "POST",
    url: "/media",
    headers: { "content-type": "application/octet-stream" },
    payload: blob,
  });
  check("POST /media без токена → 401", noAuth.statusCode === 401, noAuth.statusCode);

  // Загрузка блоба.
  const up = await app.inject({
    method: "POST",
    url: "/media",
    headers: { "content-type": "application/octet-stream", ...auth },
    payload: blob,
  });
  check("POST /media → 201", up.statusCode === 201, up.json());
  const id = up.json().id as string;
  check("вернулся id (32 hex)", /^[a-f0-9]{32}$/.test(id), id);
  check("size совпал", up.json().size === blob.length);

  // Скачивание и точное совпадение байтов.
  const down = await app.inject({ method: "GET", url: `/media/${id}`, headers: auth });
  check("GET /media/:id → 200", down.statusCode === 200, down.statusCode);
  check("байты совпали с загруженными", Buffer.compare(down.rawPayload, blob) === 0);

  // Несуществующий id → 404.
  const missing = await app.inject({
    method: "GET",
    url: `/media/${"0".repeat(32)}`,
    headers: auth,
  });
  check("GET несуществующего → 404", missing.statusCode === 404, missing.statusCode);

  // Сервер хранит ровно то, что загрузили (шифртекст), не разбирая его.
  const onDisk = await new (await import("./media/store.js")).FileMediaStore(dir).get(id);
  check("на диске лежит исходный блоб", !!onDisk && Buffer.compare(onDisk, blob) === 0);

  await app.close();
  await rm(dir, { recursive: true, force: true });
  console.log(failures === 0 ? "\nMEDIA: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nMEDIA ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("mediacheck упал:", err);
  process.exit(1);
});
