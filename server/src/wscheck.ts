import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { MemoryStore } from "./store/memory.js";
import { signUpAndLogin, publishKeys } from "./scenario.js";
import { RefClient, type BundleDevice } from "./signal/refclient.js";

/**
 * Интеграционная проверка WebSocket-доставки: реалтайм-пуш онлайн-получателю,
 * дренаж очереди при переподключении, ack и отказ при плохом токене.
 * Запуск: npm run wscheck
 */
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

function waitFor(ws: WebSocket, type: string, timeoutMs = 3000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", handler);
      reject(new Error(`таймаут ожидания "${type}"`));
    }, timeoutMs);
    function handler(raw: WebSocket.RawData): void {
      const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      if (msg.type === type) {
        clearTimeout(timer);
        ws.off("message", handler);
        resolve(msg);
      }
    }
    ws.on("message", handler);
  });
}

async function run(): Promise<void> {
  const config = loadConfig();
  const store = new MemoryStore();
  const app = await buildApp({ config, store });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const port = (app.server.address() as AddressInfo).port;
  const wsUrl = (token: string, deviceId: number): string =>
    `ws://127.0.0.1:${port}/ws?token=${token}&deviceId=${deviceId}`;

  // Регистрация и ключи.
  const aliceToken = await signUpAndLogin(app, store, "alice", "correcthorse");
  const bobbyToken = await signUpAndLogin(app, store, "bobby", "batterystaple");
  const alice = new RefClient("alice");
  const bobby = new RefClient("bobby");
  await publishKeys(app, aliceToken, alice);
  await publishKeys(app, bobbyToken, bobby);

  // Alice устанавливает сессию по бандлу Bob.
  const bundleRes = await app.inject({
    method: "GET",
    url: "/keys/bobby",
    headers: { authorization: `Bearer ${aliceToken}` },
  });
  await alice.establishSession("bobby", bundleRes.json().devices[0] as BundleDevice);

  // Плохой токен → соединение отклоняется.
  const badWs = new WebSocket(wsUrl("invalid", bobby.deviceId));
  const badClose = await new Promise<number>((resolve) => {
    badWs.on("close", (code) => resolve(code));
    badWs.on("error", () => {});
  });
  check("ws с плохим токеном закрыт (1008)", badClose === 1008, badClose);

  // Bob онлайн.
  const bobbyWs = new WebSocket(wsUrl(bobbyToken, bobby.deviceId));
  await waitFor(bobbyWs, "ready");

  // Реалтайм: Alice отправляет → Bob получает по WS моментально.
  const text1 = "Реалтайм через WebSocket 🔐";
  const ct1 = await alice.encrypt("bobby", bobby.deviceId, text1);
  const incoming1 = waitFor(bobbyWs, "message");
  const send1 = await app.inject({
    method: "POST",
    url: "/messages",
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: {
      toUsername: "bobby",
      toDeviceId: bobby.deviceId,
      fromDeviceId: alice.deviceId,
      ciphertextType: ct1.type,
      ciphertext: ct1.body,
    },
  });
  check("POST /messages: delivered=true (онлайн)", send1.json().delivered === true, send1.json());
  const msg1 = (await incoming1).message as Record<string, unknown>;
  const dec1 = await bobby.decrypt(msg1.fromUsername as string, msg1.fromDeviceId as number, {
    type: msg1.ciphertextType as number,
    body: msg1.ciphertext as string,
  });
  check("Bob расшифровал WS-сообщение", dec1 === text1, { dec1 });

  // Ack по WS убирает сообщение из очереди.
  bobbyWs.send(JSON.stringify({ type: "ack", ids: [msg1.id] }));
  await sleep(150);
  const bobbyUser = await store.getUserByUsername("bobby");
  check("после ack очередь пуста", (await store.getMessages(bobbyUser!.id, bobby.deviceId)).length === 0);

  // Bob уходит офлайн.
  bobbyWs.close();
  await sleep(100);

  // Офлайн-доставка: сообщение копится в очереди.
  const text2 = "Это сообщение придёт при переподключении.";
  const ct2 = await alice.encrypt("bobby", bobby.deviceId, text2);
  const send2 = await app.inject({
    method: "POST",
    url: "/messages",
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: {
      toUsername: "bobby",
      toDeviceId: bobby.deviceId,
      fromDeviceId: alice.deviceId,
      ciphertextType: ct2.type,
      ciphertext: ct2.body,
    },
  });
  check("POST /messages: delivered=false (офлайн)", send2.json().delivered === false, send2.json());

  // Переподключение → очередь дренируется автоматически.
  const bobbyWs2 = new WebSocket(wsUrl(bobbyToken, bobby.deviceId));
  const drained = waitFor(bobbyWs2, "message");
  await waitFor(bobbyWs2, "ready");
  const msg2 = (await drained).message as Record<string, unknown>;
  const dec2 = await bobby.decrypt(msg2.fromUsername as string, msg2.fromDeviceId as number, {
    type: msg2.ciphertextType as number,
    body: msg2.ciphertext as string,
  });
  check("при переподключении пришло офлайн-сообщение", dec2 === text2, { dec2 });

  // «Печатает»: Alice -> Bob через WS-реле (эфемерно).
  const aliceWs = new WebSocket(wsUrl(aliceToken, alice.deviceId));
  await waitFor(aliceWs, "ready");
  const typingArrived = waitFor(bobbyWs2, "typing");
  aliceWs.send(JSON.stringify({ type: "typing", to: "bobby", state: true }));
  const typ = await typingArrived;
  check("Bob получил «печатает» от Alice", typ.from === "alice" && typ.state === true, typ);

  // Квитанция о прочтении: Bob прочитал — Alice получает {type:"read"}.
  {
    const readArrived = waitFor(aliceWs, "read");
    bobbyWs2.send(JSON.stringify({ type: "read", to: "alice", kind: "cloud", upTo: 4242 }));
    const rd = await readArrived;
    check("Alice получила квитанцию о прочтении", rd.from === "bobby" && rd.upTo === 4242, rd);
  }
  aliceWs.close();

  bobbyWs2.close();
  await app.close();
  console.log(failures === 0 ? "\nWS: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nWS ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("wscheck упал:", err);
  process.exit(1);
});
