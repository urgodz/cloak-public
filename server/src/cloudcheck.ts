import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { MemoryStore } from "./store/memory.js";
import { signUpAndLogin } from "./scenario.js";

/**
 * Проверка облачных чатов: отправка, хранение, синхронизация у обоих
 * участников, требование авторизации. Запуск: npm run cloudcheck
 */
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

async function run(): Promise<void> {
  const store = new MemoryStore();
  const app = await buildApp({ config: loadConfig(), store });

  const aliceToken = await signUpAndLogin(app, store, "alice", "correcthorse");
  const bobbyToken = await signUpAndLogin(app, store, "bobby", "batterystaple");
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  // Без токена — 401.
  const noAuth = await app.inject({
    method: "POST",
    url: "/cloud/messages",
    payload: { toUsername: "bobby", text: "привет" },
  });
  check("POST /cloud/messages без токена → 401", noAuth.statusCode === 401, noAuth.statusCode);

  // Несуществующий получатель — 404.
  const noPeer = await app.inject({
    method: "POST",
    url: "/cloud/messages",
    headers: bearer(aliceToken),
    payload: { toUsername: "nobody", text: "?" },
  });
  check("неизвестный получатель → 404", noPeer.statusCode === 404, noPeer.statusCode);

  // Alice -> Bob.
  const send = await app.inject({
    method: "POST",
    url: "/cloud/messages",
    headers: bearer(aliceToken),
    payload: { toUsername: "bobby", text: "облачное сообщение" },
  });
  check("POST /cloud/messages → 201", send.statusCode === 201, send.json());
  const id = send.json().id as string;

  // Bob видит сообщение в синхронизации.
  const bobbySync = await app.inject({ method: "GET", url: "/cloud/sync", headers: bearer(bobbyToken) });
  const bobbyMsgs = bobbySync.json().messages as Array<Record<string, unknown>>;
  check("у Bob в sync есть сообщение", bobbyMsgs.some((m) => m.id === id), bobbyMsgs);
  check("текст сохранён на сервере (не-E2E)", bobbyMsgs.some((m) => m.body === "облачное сообщение"));

  // Alice тоже видит своё сообщение (синхронизация своих устройств).
  const aliceSync = await app.inject({ method: "GET", url: "/cloud/sync", headers: bearer(aliceToken) });
  check("у Alice в sync есть то же сообщение",
    (aliceSync.json().messages as Array<Record<string, unknown>>).some((m) => m.id === id));

  await app.close();
  console.log(failures === 0 ? "\nCLOUD: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nCLOUD ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("cloudcheck упал:", err);
  process.exit(1);
});
