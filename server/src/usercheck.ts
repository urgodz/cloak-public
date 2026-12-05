import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { MemoryStore } from "./store/memory.js";
import { signUpAndLogin } from "./scenario.js";

/**
 * Проверка профилей и поиска людей: поиск по префиксу, публичный профиль,
 * чтение/обновление своего профиля, приватность аватара. Запуск: npm run usercheck
 */
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

async function run(): Promise<void> {
  const store = new MemoryStore();
  const app = await buildApp({ config: loadConfig(), store });
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  const aliceToken = await signUpAndLogin(app, store, "alice", "correcthorse");
  const aliciakeysToken = await signUpAndLogin(app, store, "aliciakeys", "batterystaple");
  const robbiewToken = await signUpAndLogin(app, store, "robbiew", "trustno1xyz");

  // Поиск без токена — 401.
  const noAuth = await app.inject({ method: "GET", url: "/users/search?q=ali" });
  check("GET /users/search без токена → 401", noAuth.statusCode === 401, noAuth.statusCode);

  // Поиск по префиксу "ali": находит alice и aliciakeys, исключает спрашивающего (alice).
  const search = await app.inject({
    method: "GET",
    url: "/users/search?q=ali",
    headers: bearer(aliceToken),
  });
  const names = (search.json().users as Array<{ username: string }>).map((u) => u.username);
  check("поиск находит aliciakeys", names.includes("aliciakeys"), names);
  check("поиск исключает самого себя (alice)", !names.includes("alice"), names);
  check("поиск не находит robbiew по 'ali'", !names.includes("robbiew"), names);

  // Публичный профиль существующего и несуществующего.
  const prof = await app.inject({
    method: "GET",
    url: "/users/robbiew",
    headers: bearer(aliceToken),
  });
  check("GET /users/:username → 200", prof.statusCode === 200, prof.json());
  check("в публичном профиле есть username", prof.json().username === "robbiew");
  const missing = await app.inject({
    method: "GET",
    url: "/users/ghostuser",
    headers: bearer(aliceToken),
  });
  check("несуществующий профиль → 404", missing.statusCode === 404, missing.statusCode);

  // Обновление своего профиля.
  const upd = await app.inject({
    method: "PUT",
    url: "/me/profile",
    headers: bearer(aliceToken),
    payload: { displayName: "Алиса", bio: "привет, я Алиса", avatarPrivacy: "nobody" },
  });
  check("PUT /me/profile → 200", upd.statusCode === 200, upd.json());

  const me = await app.inject({ method: "GET", url: "/me/profile", headers: bearer(aliceToken) });
  check("displayName сохранён", me.json().displayName === "Алиса", me.json());
  check("bio сохранён", me.json().bio === "привет, я Алиса");
  check("avatarPrivacy = nobody", me.json().avatarPrivacy === "nobody");

  // Кастомизация профиля: акцент, баннер, витрина групп.
  const custom = await app.inject({
    method: "PUT",
    url: "/me/profile",
    headers: bearer(aliceToken),
    payload: {
      accentColor: "#7C4DFF",
      bannerMediaId: "banner-123",
      showcase: [
        { title: "Друзья", kind: "group" },
        { title: "Новости", kind: "channel" },
      ],
    },
  });
  check("PUT кастомизации → 200", custom.statusCode === 200, custom.json());
  const me2 = await app.inject({ method: "GET", url: "/me/profile", headers: bearer(aliceToken) });
  check("accentColor сохранён", me2.json().accentColor === "#7C4DFF", me2.json());
  check("bannerMediaId сохранён", me2.json().bannerMediaId === "banner-123");
  check("витрина (2 элемента) сохранена",
      (me2.json().showcase as unknown[]).length === 2 && me2.json().showcase[0].title === "Друзья", me2.json());

  // Невалидный акцентный цвет → 400.
  const badColor = await app.inject({
    method: "PUT",
    url: "/me/profile",
    headers: bearer(aliceToken),
    payload: { accentColor: "purple" },
  });
  check("невалидный accentColor → 400", badColor.statusCode === 400, badColor.statusCode);

  // Публичный профиль отдаёт кастомизацию.
  const pub = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(aliceToken) });
  check("публичный профиль содержит accentColor", pub.json().accentColor === "#7C4DFF", pub.json());

  // Присутствие: alice не подключена по WS → online=false, lastSeen=null.
  check("профиль содержит online (false без WS)", pub.json().online === false, pub.json());

  // Приватность «Время захода = Никто» скрывает присутствие, НО исключение видит.
  await app.inject({
    method: "PUT",
    url: "/me/settings",
    headers: bearer(aliceToken),
    payload: { privacy: { lastSeen: { value: "nobody", allow: ["aliciakeys"] } } },
  });
  const hidden = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(robbiewToken) });
  check("lastSeen=nobody скрывает online от чужого (null)", hidden.json().online === null, hidden.json());
  const exView = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(aliciakeysToken) });
  check("allow-исключение видит online даже при nobody (false, офлайн)", exView.json().online === false, exView.json());

  // deny-исключение: даже при «Все» указанный человек не видит онлайн.
  await app.inject({
    method: "PUT",
    url: "/me/settings",
    headers: bearer(aliceToken),
    payload: { privacy: { lastSeen: { value: "everyone", deny: ["robbiew"] } } },
  });
  const denied = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(robbiewToken) });
  check("deny-исключение скрывает online при everyone (null)", denied.json().online === null, denied.json());
  const okSeen = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(aliciakeysToken) });
  check("не в deny — видит online (false)", okSeen.json().online === false, okSeen.json());

  // Аватар: исключения (allow/deny) к avatarPrivacy=nobody.
  await app.inject({
    method: "PUT",
    url: "/me/profile",
    headers: bearer(aliceToken),
    payload: { avatarMediaId: "av1", avatarPrivacy: "nobody" },
  });
  await app.inject({
    method: "PUT",
    url: "/me/settings",
    headers: bearer(aliceToken),
    payload: { privacy: { avatar: { value: "everyone", allow: ["aliciakeys"] } } },
  });
  const avSeen = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(aliciakeysToken) });
  check("allow-исключение видит аватар при nobody", avSeen.json().avatarMediaId === "av1", avSeen.json());
  const avHidden = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(robbiewToken) });
  check("чужой не видит аватар при nobody", avHidden.json().avatarMediaId === null, avHidden.json());

  await app.close();
  console.log(failures === 0 ? "\nUSERS: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ" : `\nUSERS ПРОВАЛЕНО: ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
}

run().catch((err) => {
  console.error("usercheck упал:", err);
  process.exit(1);
});
