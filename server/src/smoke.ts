import { authenticator } from "otplib";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { MemoryStore } from "./store/memory.js";
import { createInvite } from "./auth/invites.js";

/**
 * Интеграционная проверка потока аутентификации без открытия портов
 * (через app.inject). Запуск: npm run smoke
 */
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  const mark = ok ? "✅" : "❌";
  console.log(`${mark} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

async function run(): Promise<void> {
  const config = loadConfig();
  const store = new MemoryStore();
  const app = await buildApp({ config, store });

  // health
  const health = await app.inject({ method: "GET", url: "/health" });
  check("health 200", health.statusCode === 200, health.json());

  // готовим инвайт
  const invite = await createInvite(store);

  // регистрация по неверному инвайту
  const badInvite = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: { inviteCode: "nope", username: "alice", password: "correcthorse" },
  });
  check("register с плохим инвайтом → 400", badInvite.statusCode === 400, badInvite.json());

  // успешная регистрация
  const reg = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: { inviteCode: invite.code, username: "alice", password: "correcthorse" },
  });
  check("register → 201", reg.statusCode === 201, reg.json());
  const totpSecret = reg.json().totp?.secret as string;
  check("выдан TOTP-секрет", typeof totpSecret === "string" && totpSecret.length > 0);

  // повторное использование инвайта запрещено
  const reuse = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: { inviteCode: invite.code, username: "bobby", password: "correcthorse" },
  });
  check("повторный инвайт → 400", reuse.statusCode === 400, reuse.json());

  // вход до подтверждения TOTP запрещён
  const earlyLogin = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { username: "alice", password: "correcthorse" },
  });
  check("login до подтверждения 2FA → 403", earlyLogin.statusCode === 403, earlyLogin.json());

  // подтверждение TOTP
  const confirm = await app.inject({
    method: "POST",
    url: "/auth/totp/confirm",
    payload: { username: "alice", password: "correcthorse", code: authenticator.generate(totpSecret) },
  });
  check("totp/confirm → 200 + токены", confirm.statusCode === 200 && !!confirm.json().accessToken, confirm.json());

  // вход с неверным паролем
  const wrongPass = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { username: "alice", password: "WRONG", totp: authenticator.generate(totpSecret) },
  });
  check("login с неверным паролем → 401", wrongPass.statusCode === 401, wrongPass.json());

  // вход без TOTP
  const noTotp = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { username: "alice", password: "correcthorse" },
  });
  check("login без TOTP → 401", noTotp.statusCode === 401, noTotp.json());

  // успешный вход
  const login = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { username: "alice", password: "correcthorse", totp: authenticator.generate(totpSecret) },
  });
  check("login → 200 + токены", login.statusCode === 200 && !!login.json().accessToken, login.json());
  const accessToken = login.json().accessToken as string;

  // защищённый эндпоинт без токена
  const noAuth = await app.inject({ method: "GET", url: "/me" });
  check("/me без токена → 401", noAuth.statusCode === 401);

  // защищённый эндпоинт с токеном
  const me = await app.inject({
    method: "GET",
    url: "/me",
    headers: { authorization: `Bearer ${accessToken}` },
  });
  check("/me с токеном → 200", me.statusCode === 200 && me.json().username === "alice", me.json());

  await app.close();
  console.log(failures === 0 ? "\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("smoke упал:", err);
  process.exit(1);
});
