import { buildApp } from "./app.js";
import { loadConfig, type Config, type RateLimitConfig } from "./config.js";
import { MemoryStore } from "./store/memory.js";
import { signUpAndLogin } from "./scenario.js";

/**
 * Хардненинг: rate-limiting (auth/global/send по IP), лимит JSON-тела и
 * security-заголовки. Лимиты задаются маленькими через конфиг — детерминированно,
 * без зависимости от времени (окно 60с, все запросы попадают в одно окно).
 * Запуск: npm run ratelimitcheck
 */
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

function cfgWith(rl: Partial<RateLimitConfig>, extra: Partial<Config> = {}): Config {
  const base = loadConfig();
  return { ...base, ...extra, rateLimit: { ...base.rateLimit, ...rl } };
}

async function run(): Promise<void> {
  // 1. Антибрутфорс на /auth/login.
  {
    const app = await buildApp({ config: cfgWith({ enabled: true, authMax: 3, sendMax: 1000, globalMax: 1000 }), store: new MemoryStore() });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await app.inject({ method: "POST", url: "/auth/login", payload: { username: "nobody", password: "whatever12" } });
      codes.push(r.statusCode);
    }
    check("authMax=3: первые 3 логина → 401, 4-й → 429", codes.slice(0, 3).every((c) => c === 401) && codes[3] === 429, codes);
    const r429 = await app.inject({ method: "POST", url: "/auth/login", payload: { username: "nobody", password: "whatever12" } });
    check("429 содержит заголовок Retry-After", r429.statusCode === 429 && r429.headers["retry-after"] !== undefined, r429.headers["retry-after"]);
    await app.close();
  }

  // 2. Общий лимит (globalMax) на любые запросы, напр. /health.
  {
    const app = await buildApp({ config: cfgWith({ enabled: true, authMax: 1000, sendMax: 1000, globalMax: 5 }), store: new MemoryStore() });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await app.inject({ method: "GET", url: "/health" })).statusCode);
    check("globalMax=5: первые 5 → 200, 6-й → 429", codes.slice(0, 5).every((c) => c === 200) && codes[5] === 429, codes);
    await app.close();
  }

  // 3. Антифлуд на отправку сообщений (sendMax).
  {
    const store = new MemoryStore();
    const app = await buildApp({ config: cfgWith({ enabled: true, authMax: 1000, sendMax: 3, globalMax: 1000 }), store });
    const alice = await signUpAndLogin(app, store, "alice", "correcthorse");
    await signUpAndLogin(app, store, "bobby", "batterystaple");
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await app.inject({ method: "POST", url: "/cloud/messages", headers: { authorization: `Bearer ${alice}` }, payload: { toUsername: "bobby", text: `m${i}` } });
      codes.push(r.statusCode);
    }
    check("sendMax=3: 3 сообщения → 201, 4-е → 429", codes.slice(0, 3).every((c) => c === 201) && codes[3] === 429, codes);
    await app.close();
  }

  // 3b. Per-user антифлуд: лимит по userId, а не только по IP. Два юзера с одного
  // «IP» (inject) имеют независимые бюджеты — упёршийся в лимит не блокирует другого.
  {
    const store = new MemoryStore();
    const app = await buildApp({ config: cfgWith({ enabled: true, authMax: 1000, sendMax: 1000, sendUserMax: 3, globalMax: 1000 }), store });
    const alice = await signUpAndLogin(app, store, "alice", "correcthorse");
    const bobby = await signUpAndLogin(app, store, "bobby", "batterystaple");
    const aliceCodes: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await app.inject({ method: "POST", url: "/cloud/messages", headers: { authorization: `Bearer ${alice}` }, payload: { toUsername: "bobby", text: `a${i}` } });
      aliceCodes.push(r.statusCode);
    }
    check("sendUserMax=3: alice 3×201 + 4-е → 429", aliceCodes.slice(0, 3).every((c) => c === 201) && aliceCodes[3] === 429, aliceCodes);
    const bobbyResp = await app.inject({ method: "POST", url: "/cloud/messages", headers: { authorization: `Bearer ${bobby}` }, payload: { toUsername: "alice", text: "hi" } });
    check("per-user изоляция: bobby не задет лимитом alice (201)", bobbyResp.statusCode === 201, bobbyResp.statusCode);
    await app.close();
  }

  // 4. Выключенный rate-limit не мешает.
  {
    const app = await buildApp({ config: cfgWith({ enabled: false, globalMax: 1 }), store: new MemoryStore() });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await app.inject({ method: "GET", url: "/health" })).statusCode);
    check("enabled=false: лимита нет (все 200)", codes.every((c) => c === 200), codes);
    await app.close();
  }

  // 5. Лимит тела запроса (413).
  {
    const app = await buildApp({ config: cfgWith({}, { bodyLimitBytes: 1024 }), store: new MemoryStore() });
    const big = "x".repeat(5000);
    const r = await app.inject({ method: "POST", url: "/auth/login", payload: { username: "someuser", password: big } });
    check("тело больше лимита → 413", r.statusCode === 413, r.statusCode);
    await app.close();
  }

  // 6. Security-заголовки на ответах.
  {
    const app = await buildApp({ config: loadConfig(), store: new MemoryStore() });
    const r = await app.inject({ method: "GET", url: "/health" });
    check("заголовок X-Content-Type-Options: nosniff", r.headers["x-content-type-options"] === "nosniff", r.headers["x-content-type-options"]);
    check("заголовок X-Frame-Options: DENY", r.headers["x-frame-options"] === "DENY", r.headers["x-frame-options"]);
    await app.close();
  }

  console.log(failures === 0 ? "\nRATELIMIT/HARDENING: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nRATELIMIT ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("ratelimitcheck упал:", err);
  process.exit(1);
});
