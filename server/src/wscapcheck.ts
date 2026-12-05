import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { MemoryStore } from "./store/memory.js";
import { signUpAndLogin, publishKeys } from "./scenario.js";
import { RefClient } from "./signal/refclient.js";

/**
 * Хардненинг: лимит одновременных WS-соединений на пользователя.
 * При превышении новое соединение закрывается с кодом 1013. Запуск: npm run wscapcheck
 */
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

function waitReady(ws: WebSocket, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("таймаут ready")), timeoutMs);
    ws.on("message", (raw: WebSocket.RawData) => {
      if ((JSON.parse(raw.toString()) as { type?: string }).type === "ready") {
        clearTimeout(timer);
        resolve();
      }
    });
    ws.on("error", () => {});
  });
}

async function run(): Promise<void> {
  // Маленький лимит для детерминированной проверки.
  const config = { ...loadConfig(), wsMaxPerUser: 2 };
  const store = new MemoryStore();
  const app = await buildApp({ config, store });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const port = (app.server.address() as AddressInfo).port;

  const token = await signUpAndLogin(app, store, "alice", "correcthorse");
  const alice = new RefClient("alice");
  await publishKeys(app, token, alice);
  const url = `ws://127.0.0.1:${port}/ws?token=${token}&deviceId=${alice.deviceId}`;

  const ws1 = new WebSocket(url);
  await waitReady(ws1);
  const ws2 = new WebSocket(url);
  await waitReady(ws2);
  check("первые 2 соединения приняты", true);

  // Третье — сверх лимита: должно закрыться с 1013.
  const ws3 = new WebSocket(url);
  const code = await new Promise<number>((resolve) => {
    ws3.on("close", (c) => resolve(c));
    ws3.on("error", () => {});
  });
  check("3-е соединение сверх лимита закрыто (1013)", code === 1013, code);

  // После закрытия одного — снова можно подключиться.
  ws1.close();
  await new Promise((r) => setTimeout(r, 150));
  const ws4 = new WebSocket(url);
  await waitReady(ws4);
  check("после освобождения слота новое соединение принято", true);

  ws2.close();
  ws4.close();
  await app.close();
  console.log(failures === 0 ? "\nWS-CAP: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nWS-CAP ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("wscapcheck упал:", err);
  process.exit(1);
});
