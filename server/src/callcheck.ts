import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { MemoryStore } from "./store/memory.js";
import { signUpAndLogin, publishKeys } from "./scenario.js";
import { RefClient } from "./signal/refclient.js";

/**
 * Сигналинг звонков 1:1 через WebSocket-реле: invite/answer/ICE/hangup
 * пересылаются получателю с добавлением `from`; невалидные кадры отбрасываются.
 * Запуск: npm run callcheck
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

/** Истина, если кадр такого типа НЕ пришёл за окно (для проверки отбраковки). */
async function notReceived(ws: WebSocket, type: string, ms = 300): Promise<boolean> {
  try {
    await waitFor(ws, type, ms);
    return false;
  } catch {
    return true;
  }
}

async function run(): Promise<void> {
  const config = loadConfig();
  const store = new MemoryStore();
  const app = await buildApp({ config, store });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const port = (app.server.address() as AddressInfo).port;
  const wsUrl = (token: string, deviceId: number): string =>
    `ws://127.0.0.1:${port}/ws?token=${token}&deviceId=${deviceId}`;

  const aliceToken = await signUpAndLogin(app, store, "alice", "correcthorse");
  const bobbyToken = await signUpAndLogin(app, store, "bobby", "batterystaple");
  const alice = new RefClient("alice");
  const bobby = new RefClient("bobby");
  await publishKeys(app, aliceToken, alice);
  await publishKeys(app, bobbyToken, bobby);

  const aliceWs = new WebSocket(wsUrl(aliceToken, alice.deviceId));
  const bobbyWs = new WebSocket(wsUrl(bobbyToken, bobby.deviceId));
  await waitFor(aliceWs, "ready");
  await waitFor(bobbyWs, "ready");

  // 1. Alice звонит Bob (offer).
  const invited = waitFor(bobbyWs, "call:invite");
  aliceWs.send(JSON.stringify({ type: "call:invite", to: "bobby", callId: "c1", sdp: "OFFER_SDP", media: "video" }));
  const inv = await invited;
  check("Bob получил call:invite от Alice", inv.from === "alice" && inv.callId === "c1" && inv.sdp === "OFFER_SDP" && inv.media === "video", inv);

  // 2. Bob принимает (answer).
  const answered = waitFor(aliceWs, "call:answer");
  bobbyWs.send(JSON.stringify({ type: "call:answer", to: "alice", callId: "c1", sdp: "ANSWER_SDP" }));
  const ans = await answered;
  check("Alice получила call:answer от Bob", ans.from === "bobby" && ans.callId === "c1" && ans.sdp === "ANSWER_SDP", ans);

  // 3. ICE-кандидат Alice → Bob.
  const iced = waitFor(bobbyWs, "call:ice");
  aliceWs.send(JSON.stringify({ type: "call:ice", to: "bobby", callId: "c1", candidate: "CAND_1" }));
  const ice = await iced;
  check("Bob получил ICE-кандидата", ice.from === "alice" && ice.candidate === "CAND_1", ice);

  // 4. Hangup Bob → Alice.
  const hung = waitFor(aliceWs, "call:hangup");
  bobbyWs.send(JSON.stringify({ type: "call:hangup", to: "alice", callId: "c1", reason: "bye" }));
  const hang = await hung;
  check("Alice получила call:hangup", hang.from === "bobby" && hang.reason === "bye", hang);

  // 5. Невалидный кадр (без callId) отбрасывается — Bob ничего не получает.
  aliceWs.send(JSON.stringify({ type: "call:invite", to: "bobby", sdp: "X" }));
  check("кадр без callId отброшен (Bob не получил)", await notReceived(bobbyWs, "call:invite"), false);

  // 6. Звонок оффлайн-абоненту → звонящий получает call:unavailable.
  bobbyWs.close();
  await sleep(100);
  const unavail = waitFor(aliceWs, "call:unavailable");
  aliceWs.send(JSON.stringify({ type: "call:invite", to: "bobby", callId: "c2", sdp: "OFFER2", media: "audio" }));
  const un = await unavail;
  check("оффлайн-абонент → call:unavailable звонящему", un.callId === "c2" && un.to === "bobby", un);

  // 7. ICE-конфиг для клиента.
  const cfg = await app.inject({ method: "GET", url: "/calls/config", headers: { authorization: `Bearer ${aliceToken}` } });
  const iceList = cfg.json().iceServers as Array<{ urls: string }>;
  check("GET /calls/config → список ICE-серверов (STUN)", cfg.statusCode === 200 && Array.isArray(iceList) && iceList.some((s) => s.urls.startsWith("stun:")), cfg.json());
  const cfgNoAuth = await app.inject({ method: "GET", url: "/calls/config" });
  check("GET /calls/config без токена → 401", cfgNoAuth.statusCode === 401, cfgNoAuth.statusCode);

  await sleep(50);
  aliceWs.close();
  await app.close();
  console.log(failures === 0 ? "\nCALL: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nCALL ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("callcheck упал:", err);
  process.exit(1);
});
