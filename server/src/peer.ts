import { WebSocket } from "ws";
import { authenticator } from "otplib";
import { RefClient, type BundleDevice } from "./signal/refclient.js";

/**
 * Dev-«собеседник»: второй пользователь поверх RefClient, общающийся с живым
 * gateway по HTTP/WS. Нужен, чтобы вживую проверить переписку с GUI-клиентом
 * (два GUI-инстанса на одной машине делят OS-keystore и мешают друг другу).
 *
 * Запуск: npm run peer -- <myName> [targetName] [inviteCode]
 *   npm run peer -- bobby alice CLOAK-DEV-2
 *
 * peer регистрируется, публикует ключи, при наличии targetName шлёт ему
 * приветствие и дальше печатает все входящие (расшифрованные) сообщения.
 */
const BASE = process.env.CLOAK_SERVER ?? "http://localhost:8080";
const PASSWORD = "peer-pass-123";

async function jpost(path: string, body: unknown, token?: string): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`POST ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function jget(path: string, token: string): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function main(): Promise<void> {
  const [myName, targetName, inviteCode = "CLOAK-DEV-2"] = process.argv.slice(2);
  if (!myName) {
    console.error("Использование: npm run peer -- <myName> [targetName] [inviteCode]");
    process.exit(1);
  }

  // 1. Регистрация + подтверждение TOTP.
  const reg = await jpost("/auth/register", {
    inviteCode,
    username: myName,
    password: PASSWORD,
  });
  const code = authenticator.generate(reg.totp.secret);
  const { accessToken } = await jpost("/auth/totp/confirm", {
    username: myName,
    password: PASSWORD,
    code,
  });
  console.log(`[${myName}] зарегистрирован, токен получен`);

  // 2. Публикация identity/prekey-бандла.
  const client = new RefClient(myName);
  const payload = await client.buildRegistration(5);
  const { deviceId } = await jpost("/keys", payload, accessToken);
  client.deviceId = deviceId;
  console.log(`[${myName}] ключи опубликованы, deviceId=${deviceId}`);

  // 3. Реалтайм-приём: подключаемся по WS, печатаем расшифрованное.
  const wsUrl = `${BASE.replace(/^http/, "ws")}/ws?token=${encodeURIComponent(accessToken)}&deviceId=${deviceId}`;
  const ws = new WebSocket(wsUrl);
  ws.on("message", (raw) => {
    void (async () => {
      const frame = JSON.parse(raw.toString());
      if (frame.type !== "message") return;
      const m = frame.message;
      const text = await client.decrypt(m.fromUsername, m.fromDeviceId, {
        type: m.ciphertextType,
        body: m.ciphertext,
      });
      console.log(`\n📩 [${myName}] <- ${m.fromUsername}: ${text}\n`);
      ws.send(JSON.stringify({ type: "ack", ids: [m.id] }));
    })();
  });
  ws.on("open", () => console.log(`[${myName}] WS подключён, жду сообщения…`));

  // 4. Если задан targetName — шлём приветствие.
  if (targetName) {
    const bundle = await jget(`/keys/${targetName}`, accessToken);
    for (const device of bundle.devices as BundleDevice[]) {
      await client.establishSession(targetName, device);
      const ct = await client.encrypt(targetName, device.deviceId, `Привет, ${targetName}! Это ${myName}, пишу из скрипта 🔐`);
      await jpost(
        "/messages",
        {
          toUsername: targetName,
          toDeviceId: device.deviceId,
          fromDeviceId: client.deviceId,
          ciphertextType: ct.type,
          ciphertext: ct.body,
        },
        accessToken,
      );
    }
    console.log(`[${myName}] -> ${targetName}: приветствие отправлено`);
  }

  console.log(`[${myName}] готов. Отвечай из GUI — увидишь здесь. Ctrl+C для выхода.`);
}

main().catch((err) => {
  console.error("peer ошибка:", err);
  process.exit(1);
});
