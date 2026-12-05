import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { authenticator } from "otplib";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createInvite } from "./auth/invites.js";
import { RefClient, type BundleDevice } from "./signal/refclient.js";
import { cloudConvKey, type Store } from "./store/types.js";

/**
 * Сквозной E2E-сценарий, параметризованный хранилищем. Один и тот же прогон
 * используется и для in-memory (e2e.ts), и для PostgreSQL (pgcheck.ts).
 * Возвращает число проваленных проверок.
 */
export async function signUpAndLogin(
  app: FastifyInstance,
  store: Store,
  username: string,
  password: string,
): Promise<string> {
  const invite = await createInvite(store);
  const reg = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: { inviteCode: invite.code, username, password },
  });
  const secret = reg.json().totp.secret as string;
  await app.inject({
    method: "POST",
    url: "/auth/totp/confirm",
    payload: { username, password, code: authenticator.generate(secret) },
  });
  const login = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { username, password, totp: authenticator.generate(secret) },
  });
  return login.json().accessToken as string;
}

export async function publishKeys(
  app: FastifyInstance,
  token: string,
  client: RefClient,
): Promise<void> {
  const payload = await client.buildRegistration();
  const res = await app.inject({
    method: "POST",
    url: "/keys",
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
  client.deviceId = res.json().deviceId as number;
}

export async function e2eScenario(store: Store): Promise<number> {
  let failures = 0;
  const check = (name: string, ok: boolean, detail?: unknown): void => {
    console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
    if (!ok) failures++;
  };

  const config = loadConfig();
  const app = await buildApp({ config, store });

  // 1. Два пользователя + публикация ключей.
  const aliceToken = await signUpAndLogin(app, store, "alice", "correcthorse");
  const bobbyToken = await signUpAndLogin(app, store, "bobby", "batterystaple");
  const alice = new RefClient("alice");
  const bobby = new RefClient("bobby");
  await publishKeys(app, aliceToken, alice);
  await publishKeys(app, bobbyToken, bobby);
  check("устройства зарегистрированы", alice.deviceId > 0 && bobby.deviceId > 0, {
    alice: alice.deviceId,
    bobby: bobby.deviceId,
  });

  // 2. Alice устанавливает сессию по бандлу Bob.
  const bundleRes = await app.inject({
    method: "GET",
    url: "/keys/bobby",
    headers: { authorization: `Bearer ${aliceToken}` },
  });
  const bobbyBundle = bundleRes.json().devices[0] as BundleDevice;
  check("получен бандл Bob с одноразовым prekey", !!bobbyBundle && bobbyBundle.oneTimePreKey !== null);
  await alice.establishSession("bobby", bobbyBundle);

  // 3. Alice -> сервер.
  const plaintext = "Привет, Боб! Это сквозное шифрование 🔐";
  const ct = await alice.encrypt("bobby", bobby.deviceId, plaintext);
  const sendRes = await app.inject({
    method: "POST",
    url: "/messages",
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: {
      toUsername: "bobby",
      toDeviceId: bobby.deviceId,
      fromDeviceId: alice.deviceId,
      ciphertextType: ct.type,
      ciphertext: ct.body,
    },
  });
  check("сообщение принято сервером (202)", sendRes.statusCode === 202, sendRes.json());

  // 4. Сервер хранит только шифртекст.
  const bobbyUser = await store.getUserByUsername("bobby");
  const queued = await store.getMessages(bobbyUser!.id, bobby.deviceId);
  const storedBlob = Buffer.from(queued[0]!.ciphertext, "base64");
  check("сервер хранит ровно 1 сообщение", queued.length === 1);
  check(
    "в хранилище НЕТ открытого текста",
    !storedBlob.toString("utf8").includes("Привет") && storedBlob.toString("utf8") !== plaintext,
  );

  // 5. Bob забирает и расшифровывает.
  const inbox = await app.inject({
    method: "GET",
    url: `/messages?deviceId=${bobby.deviceId}`,
    headers: { authorization: `Bearer ${bobbyToken}` },
  });
  const incoming = inbox.json().messages[0];
  const decrypted = await bobby.decrypt(incoming.fromUsername, incoming.fromDeviceId, {
    type: incoming.ciphertextType,
    body: incoming.ciphertext,
  });
  check("Bob расшифровал исходный текст", decrypted === plaintext, { decrypted });

  // 6. ack.
  const ack = await app.inject({
    method: "POST",
    url: "/messages/ack",
    headers: { authorization: `Bearer ${bobbyToken}` },
    payload: { deviceId: bobby.deviceId, ids: [incoming.id] },
  });
  check("ack удалил сообщение из очереди", ack.statusCode === 200);
  const afterAck = await store.getMessages(bobbyUser!.id, bobby.deviceId);
  check("очередь пуста после ack", afterAck.length === 0);

  // 7. Ответ Bob -> Alice.
  const reply = "И тебе привет, Алиса! Ответ тоже зашифрован.";
  const ct2 = await bobby.encrypt("alice", alice.deviceId, reply);
  await app.inject({
    method: "POST",
    url: "/messages",
    headers: { authorization: `Bearer ${bobbyToken}` },
    payload: {
      toUsername: "alice",
      toDeviceId: alice.deviceId,
      fromDeviceId: bobby.deviceId,
      ciphertextType: ct2.type,
      ciphertext: ct2.body,
    },
  });
  const aliceInbox = await app.inject({
    method: "GET",
    url: `/messages?deviceId=${alice.deviceId}`,
    headers: { authorization: `Bearer ${aliceToken}` },
  });
  const reply2 = aliceInbox.json().messages[0];
  const decryptedReply = await alice.decrypt(reply2.fromUsername, reply2.fromDeviceId, {
    type: reply2.ciphertextType,
    body: reply2.ciphertext,
  });
  check("Alice расшифровала ответ Bob", decryptedReply === reply, { decryptedReply });

  await app.close();
  return failures;
}

/**
 * Сценарий бесед (групп) и каналов, параметризованный хранилищем. Один и тот же
 * прогон для in-memory (groupcheck.ts) и PostgreSQL/pg-mem (pggroupcheck.ts):
 * создание, членство и доступ, права записи (в канале пишут только owner/admin),
 * история, повышение до admin, выход/удаление. Возвращает число провалов.
 */
export async function groupScenario(store: Store): Promise<number> {
  let failures = 0;
  const check = (name: string, ok: boolean, detail?: unknown): void => {
    console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
    if (!ok) failures++;
  };
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  const app = await buildApp({ config: loadConfig(), store });
  const alice = await signUpAndLogin(app, store, "alice", "correcthorse");
  const bobby = await signUpAndLogin(app, store, "bobby", "batterystaple");
  const carol = await signUpAndLogin(app, store, "carol", "trustno1xyz");

  // --- беседа (группа) ---
  const created = await app.inject({
    method: "POST",
    url: "/conversations",
    headers: bearer(alice),
    payload: { kind: "group", title: "Друзья", members: ["bobby", "ghost"] },
  });
  check("POST /conversations (группа) → 201", created.statusCode === 201, created.json());
  const convId = created.json().conversation.id as string;
  check("создатель — owner", created.json().conversation.myRole === "owner");
  check(
    "bobby добавлен, ghost — в missing",
    created.json().added.includes("bobby") && created.json().missing.includes("ghost"),
    created.json(),
  );

  // Не-участник (carol) не видит детали.
  const forbidden = await app.inject({ method: "GET", url: `/conversations/${convId}`, headers: bearer(carol) });
  check("чужой → 403 NOT_A_MEMBER", forbidden.statusCode === 403, forbidden.statusCode);

  // Участник видит беседу в своём списке.
  const bobbyList = await app.inject({ method: "GET", url: "/conversations", headers: bearer(bobby) });
  check(
    "bobby видит беседу в списке",
    (bobbyList.json().conversations as Array<{ id: string }>).some((c) => c.id === convId),
    bobbyList.json(),
  );

  // В группе писать может любой участник.
  const bobbyMsg = await app.inject({
    method: "POST",
    url: `/conversations/${convId}/messages`,
    headers: bearer(bobby),
    payload: { text: "привет всем" },
  });
  check("участник пишет в группу → 201", bobbyMsg.statusCode === 201, bobbyMsg.json());

  const history = await app.inject({ method: "GET", url: `/conversations/${convId}/messages`, headers: bearer(alice) });
  const msgs = history.json().messages as Array<{ body: string; fromUsername: string }>;
  check(
    "история содержит сообщение bobby",
    msgs.some((m) => m.body === "привет всем" && m.fromUsername === "bobby"),
    msgs,
  );

  // Обычный участник не может добавлять людей.
  const bobbyAdds = await app.inject({
    method: "POST",
    url: `/conversations/${convId}/members`,
    headers: bearer(bobby),
    payload: { username: "carol" },
  });
  check("участник не может добавлять → 403", bobbyAdds.statusCode === 403, bobbyAdds.statusCode);

  // --- канал ---
  const ch = await app.inject({
    method: "POST",
    url: "/conversations",
    headers: bearer(alice),
    payload: { kind: "channel", title: "Новости", members: ["bobby", "carol"] },
  });
  const chId = ch.json().conversation.id as string;
  check("POST /conversations (канал) → 201", ch.statusCode === 201, ch.json());

  const ownerPost = await app.inject({
    method: "POST",
    url: `/conversations/${chId}/messages`,
    headers: bearer(alice),
    payload: { text: "первый пост" },
  });
  check("owner пишет в канал → 201", ownerPost.statusCode === 201, ownerPost.json());

  const memberPost = await app.inject({
    method: "POST",
    url: `/conversations/${chId}/messages`,
    headers: bearer(bobby),
    payload: { text: "я тоже хочу" },
  });
  check(
    "участник канала не пишет → 403 READ_ONLY",
    memberPost.statusCode === 403 && memberPost.json().error === "READ_ONLY",
    memberPost.json(),
  );

  const memberRead = await app.inject({ method: "GET", url: `/conversations/${chId}/messages`, headers: bearer(bobby) });
  check(
    "участник канала читает историю → 200",
    memberRead.statusCode === 200 && (memberRead.json().messages as unknown[]).length === 1,
    memberRead.json(),
  );

  const promote = await app.inject({
    method: "POST",
    url: `/conversations/${chId}/members`,
    headers: bearer(alice),
    payload: { username: "carol", role: "admin" },
  });
  check("owner повышает участника до admin → 200", promote.statusCode === 200 && promote.json().role === "admin", promote.json());
  const adminPost = await app.inject({
    method: "POST",
    url: `/conversations/${chId}/messages`,
    headers: bearer(carol),
    payload: { text: "пост от админа" },
  });
  check("admin пишет в канал → 201", adminPost.statusCode === 201, adminPost.json());

  // --- удаление / выход ---
  const removeOwner = await app.inject({
    method: "DELETE",
    url: `/conversations/${chId}/members/alice`,
    headers: bearer(carol),
  });
  check("нельзя удалить owner → 403", removeOwner.statusCode === 403, removeOwner.statusCode);

  const selfLeave = await app.inject({
    method: "DELETE",
    url: `/conversations/${convId}/members/bobby`,
    headers: bearer(bobby),
  });
  check("самовыход участника → 204", selfLeave.statusCode === 204, selfLeave.statusCode);
  const afterLeave = await app.inject({ method: "GET", url: "/conversations", headers: bearer(bobby) });
  check(
    "после выхода беседы нет в списке",
    !(afterLeave.json().conversations as Array<{ id: string }>).some((c) => c.id === convId),
    afterLeave.json(),
  );

  await app.close();
  return failures;
}

/**
 * Сценарий поиска по сообщениям, параметризованный хранилищем (searchcheck.ts и
 * pgsearchcheck.ts). Проверяет: поиск находит совпадения в облачных 1:1 и в
 * беседах/каналах пользователя; не-участник чужих совпадений не видит; групповые
 * хиты обогащены названием беседы. Возвращает число провалов.
 */
export async function searchScenario(store: Store): Promise<number> {
  let failures = 0;
  const check = (name: string, ok: boolean, detail?: unknown): void => {
    console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
    if (!ok) failures++;
  };
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  const app = await buildApp({ config: loadConfig(), store });
  const alice = await signUpAndLogin(app, store, "alice", "correcthorse");
  const bobby = await signUpAndLogin(app, store, "bobby", "batterystaple");
  const carol = await signUpAndLogin(app, store, "carol", "trustno1xyz");

  // Облачная 1:1 переписка alice<->bobby.
  await app.inject({ method: "POST", url: "/cloud/messages", headers: bearer(alice), payload: { toUsername: "bobby", text: "будем заказывать пиццу?" } });
  await app.inject({ method: "POST", url: "/cloud/messages", headers: bearer(bobby), payload: { toUsername: "alice", text: "да, собрание потом" } });

  // Беседа alice+bobby с упоминанием «пицца».
  const grp = await app.inject({ method: "POST", url: "/conversations", headers: bearer(alice), payload: { kind: "group", title: "Обед", members: ["bobby"] } });
  const grpId = grp.json().conversation.id as string;
  await app.inject({ method: "POST", url: `/conversations/${grpId}/messages`, headers: bearer(bobby), payload: { text: "пицца уже едет" } });

  // Канал с упоминанием «релиз».
  const ch = await app.inject({ method: "POST", url: "/conversations", headers: bearer(alice), payload: { kind: "channel", title: "Новости", members: ["bobby"] } });
  const chId = ch.json().conversation.id as string;
  await app.inject({ method: "POST", url: `/conversations/${chId}/messages`, headers: bearer(alice), payload: { text: "сегодня релиз" } });

  // Поиск без токена → 401.
  const noAuth = await app.inject({ method: "GET", url: "/search/messages?q=пицца" });
  check("GET /search/messages без токена → 401", noAuth.statusCode === 401, noAuth.statusCode);

  // alice ищет «пицц» — находит и облачное, и групповое совпадение.
  const aRes = await app.inject({ method: "GET", url: "/search/messages?q=" + encodeURIComponent("пицц"), headers: bearer(alice) });
  const aCloud = aRes.json().cloud as Array<{ body: string }>;
  const aGroups = aRes.json().groups as Array<{ body: string; convTitle: string; kind: string }>;
  check("alice: облачное совпадение по 'пицц'", aCloud.some((m) => m.body.includes("пиццу")), aCloud);
  check("alice: групповое совпадение по 'пицц'", aGroups.some((m) => m.body.includes("пицца")), aGroups);
  check("групповой хит обогащён названием беседы", aGroups.some((m) => m.convTitle === "Обед" && m.kind === "group"), aGroups);

  // Поиск «релиз» — находит сообщение канала.
  const rRes = await app.inject({ method: "GET", url: "/search/messages?q=" + encodeURIComponent("релиз"), headers: bearer(bobby) });
  const rGroups = rRes.json().groups as Array<{ body: string; convTitle: string; kind: string }>;
  check("поиск по каналу находит 'релиз'", rGroups.some((m) => m.convTitle === "Новости" && m.kind === "channel"), rGroups);

  // carol не участвует ни в чём — её поиск «пицц» пуст.
  const cRes = await app.inject({ method: "GET", url: "/search/messages?q=" + encodeURIComponent("пицц"), headers: bearer(carol) });
  check("чужой не видит совпадений (cloud пуст)", (cRes.json().cloud as unknown[]).length === 0, cRes.json());
  check("чужой не видит совпадений (groups пуст)", (cRes.json().groups as unknown[]).length === 0, cRes.json());

  await app.close();
  return failures;
}

/**
 * Сценарий курсорной пагинации (paginationcheck.ts и pgpaginationcheck.ts).
 * Сообщения вставляются напрямую через стор с явными возрастающими createdAt
 * (детерминированно, без зависимости от совпадающих Date.now()), а сами
 * эндпоинты пагинации проверяются через app.inject. Возвращает число провалов.
 */
export async function paginationScenario(store: Store): Promise<number> {
  let failures = 0;
  const check = (name: string, ok: boolean, detail?: unknown): void => {
    console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
    if (!ok) failures++;
  };
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
  const bodies = (r: { json(): { messages: Array<{ body: string }> } }): string[] =>
    r.json().messages.map((m) => m.body);

  const app = await buildApp({ config: loadConfig(), store });
  const alice = await signUpAndLogin(app, store, "alice", "correcthorse");
  await signUpAndLogin(app, store, "bobby", "batterystaple");

  // 5 облачных сообщений alice<->bobby с возрастающим временем 1000..5000.
  const key = cloudConvKey("alice", "bobby");
  for (let i = 1; i <= 5; i++) {
    await store.addCloudMessage({
      id: randomUUID(),
      convKey: key,
      fromUsername: i % 2 === 1 ? "alice" : "bobby",
      toUsername: i % 2 === 1 ? "bobby" : "alice",
      body: `c${i}`,
      createdAt: i * 1000,
    });
  }

  // Беседа + 5 сообщений g1..g5 (alice owner, bobby участник).
  const grp = await app.inject({ method: "POST", url: "/conversations", headers: bearer(alice), payload: { kind: "group", title: "Стрим", members: ["bobby"] } });
  const grpId = grp.json().conversation.id as string;
  for (let i = 1; i <= 5; i++) {
    await store.addGroupMessage({ id: randomUUID(), convId: grpId, fromUsername: "alice", body: `g${i}`, createdAt: i * 1000 });
  }

  // --- облачная пагинация ---
  const cAll = await app.inject({ method: "GET", url: "/cloud/messages?peer=bobby", headers: bearer(alice) });
  check("cloud без курсора → все 5 хронологически", JSON.stringify(bodies(cAll)) === JSON.stringify(["c1", "c2", "c3", "c4", "c5"]), bodies(cAll));

  const cLast2 = await app.inject({ method: "GET", url: "/cloud/messages?peer=bobby&limit=2", headers: bearer(alice) });
  check("cloud limit=2 → последние два (c4,c5)", JSON.stringify(bodies(cLast2)) === JSON.stringify(["c4", "c5"]), bodies(cLast2));

  const cOlder = await app.inject({ method: "GET", url: "/cloud/messages?peer=bobby&limit=2&before=4000", headers: bearer(alice) });
  check("cloud before=4000 limit=2 → (c2,c3)", JSON.stringify(bodies(cOlder)) === JSON.stringify(["c2", "c3"]), bodies(cOlder));

  const cPeerMissing = await app.inject({ method: "GET", url: "/cloud/messages?peer=ghost", headers: bearer(alice) });
  check("cloud неизвестный собеседник → 404", cPeerMissing.statusCode === 404, cPeerMissing.statusCode);

  // --- групповая пагинация ---
  const gLast2 = await app.inject({ method: "GET", url: `/conversations/${grpId}/messages?limit=2`, headers: bearer(alice) });
  check("group limit=2 → последние два (g4,g5)", JSON.stringify(bodies(gLast2)) === JSON.stringify(["g4", "g5"]), bodies(gLast2));

  const gOlder = await app.inject({ method: "GET", url: `/conversations/${grpId}/messages?limit=2&before=4000`, headers: bearer(alice) });
  check("group before=4000 limit=2 → (g2,g3)", JSON.stringify(bodies(gOlder)) === JSON.stringify(["g2", "g3"]), bodies(gOlder));

  await app.close();
  return failures;
}

/**
 * Сценарий настроек уведомлений/приватности (settingscheck.ts и
 * pgsettingscheck.ts): дефолты, частичный мердж, независимость веток,
 * валидация, кросс-девайс (хранится на сервере). Возвращает число провалов.
 */
export async function settingsScenario(store: Store): Promise<number> {
  let failures = 0;
  const check = (name: string, ok: boolean, detail?: unknown): void => {
    console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
    if (!ok) failures++;
  };
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  const app = await buildApp({ config: loadConfig(), store });
  const alice = await signUpAndLogin(app, store, "alice", "correcthorse");

  // Без токена → 401.
  const noAuth = await app.inject({ method: "GET", url: "/me/settings" });
  check("GET /me/settings без токена → 401", noAuth.statusCode === 401, noAuth.statusCode);

  // Дефолты: всё включено, номер виден всем.
  const def = await app.inject({ method: "GET", url: "/me/settings", headers: bearer(alice) });
  const d = def.json();
  check("дефолт: notifications всё true", d.notifications.dm && d.notifications.groups && d.notifications.channels && d.notifications.sound && d.notifications.push, d);
  check("дефолт: privacy.phone = {contacts, [], []} (приватен)", d.privacy.phone.value === "contacts" && Array.isArray(d.privacy.phone.allow) && Array.isArray(d.privacy.phone.deny), d.privacy.phone);
  check("дефолт: поля приватности заполнены (lastSeen/calls = everyone)",
      d.privacy.lastSeen.value === "everyone" && d.privacy.calls.value === "everyone", d.privacy);

  // Частичный патч: выключить беседы и звук — остальное не трогаем.
  const upd = await app.inject({ method: "PUT", url: "/me/settings", headers: bearer(alice), payload: { notifications: { groups: false, sound: false } } });
  const u = upd.json();
  check("PUT мердж: groups=false, sound=false", u.notifications.groups === false && u.notifications.sound === false, u);
  check("PUT мердж: dm/channels/push остались true", u.notifications.dm && u.notifications.channels && u.notifications.push, u);
  check("PUT мердж: privacy не затронута", u.privacy.phone.value === "contacts", u);

  // Патч приватности: правила {value, allow} с исключением.
  const priv = await app.inject({ method: "PUT", url: "/me/settings", headers: bearer(alice), payload: { privacy: { phone: { value: "nobody", allow: ["bobby"] }, calls: { value: "contacts", allow: [] } } } });
  const p = priv.json();
  check("PUT privacy.phone={nobody,[bobby]}, calls=contacts", p.privacy.phone.value === "nobody" && p.privacy.phone.allow.includes("bobby") && p.privacy.calls.value === "contacts", p.privacy);
  check("остальная приватность не сброшена (lastSeen=everyone)", p.privacy.lastSeen.value === "everyone", p.privacy);
  check("уведомления сохранились после патча приватности", p.notifications.groups === false, p);

  // Настройки персистентны (читаем заново).
  const again = await app.inject({ method: "GET", url: "/me/settings", headers: bearer(alice) });
  check("настройки персистентны", again.json().notifications.groups === false && again.json().privacy.phone.value === "nobody", again.json());

  // Невалидное значение enum → 400.
  const bad = await app.inject({ method: "PUT", url: "/me/settings", headers: bearer(alice), payload: { privacy: { phone: { value: "sometimes" } } } });
  check("невалидный phone enum → 400", bad.statusCode === 400, bad.statusCode);

  await app.close();
  return failures;
}

/**
 * Сценарий контактов: приватное имя, sharePhone (защита телефона), «Только
 * контакты» (isContact), удаление. Возвращает число провалов.
 */
export async function contactScenario(store: Store): Promise<number> {
  let failures = 0;
  const check = (name: string, ok: boolean, detail?: unknown): void => {
    console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
    if (!ok) failures++;
  };
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  const app = await buildApp({ config: loadConfig(), store });
  const alice = await signUpAndLogin(app, store, "alice", "correcthorse");
  const bobby = await signUpAndLogin(app, store, "bobby", "batterystaple");
  const carol = await signUpAndLogin(app, store, "carol", "trustno1xyz");

  // Alice задаёт телефон и делает «Время захода» видимым только контактам.
  await app.inject({ method: "PUT", url: "/me/profile", headers: bearer(alice), payload: { phone: "+1 303 217" } });
  await app.inject({ method: "PUT", url: "/me/settings", headers: bearer(alice), payload: { privacy: { lastSeen: { value: "contacts" } } } });

  // До добавления: bobby не видит ни телефон, ни онлайн (он не контакт alice).
  const before = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(bobby) });
  check("до контакта: телефон скрыт", before.json().phone === null, before.json());
  check("до контакта: онлайн скрыт (contacts)", before.json().online === null, before.json());
  check("до контакта: contact зрителя = null", before.json().contact === null, before.json());

  // Alice добавляет bobby в контакты с приватным именем и открытым телефоном.
  const add = await app.inject({
    method: "POST",
    url: "/contacts",
    headers: bearer(alice),
    payload: { username: "bobby", firstName: "Боб", lastName: "Кидд", sharePhone: true },
  });
  check("POST /contacts → 201", add.statusCode === 201 && add.json().firstName === "Боб", add.json());

  const myContacts = await app.inject({ method: "GET", url: "/contacts", headers: bearer(alice) });
  check("GET /contacts содержит bobby с именем", (myContacts.json().contacts as Array<{ username: string; firstName: string }>).some((c) => c.username === "bobby" && c.firstName === "Боб"), myContacts.json());

  // Теперь bobby (контакт alice, телефон открыт) видит телефон и онлайн.
  const afterB = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(bobby) });
  check("контакт видит телефон (sharePhone)", afterB.json().phone === "+1 303 217", afterB.json());
  check("контакт видит онлайн (Только контакты)", afterB.json().online === false, afterB.json());

  // carol — не контакт: ни телефона, ни онлайна.
  const afterC = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(carol) });
  check("не-контакт не видит телефон", afterC.json().phone === null, afterC.json());
  check("не-контакт не видит онлайн", afterC.json().online === null, afterC.json());

  // Приватное имя зрителя: bobby добавляет alice → видит её под своим именем.
  await app.inject({ method: "POST", url: "/contacts", headers: bearer(bobby), payload: { username: "alice", firstName: "Алиса" } });
  const named = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(bobby) });
  check("contact зрителя содержит приватное имя", named.json().contact?.firstName === "Алиса", named.json());

  // Отзыв телефона: sharePhone=false → телефон скрывается даже у контакта.
  await app.inject({ method: "POST", url: "/contacts", headers: bearer(alice), payload: { username: "bobby", sharePhone: false } });
  const revoked = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(bobby) });
  check("sharePhone=false скрывает телефон у контакта", revoked.json().phone === null, revoked.json());
  check("но онлайн контакту всё ещё виден", revoked.json().online === false, revoked.json());

  // Самого себя в контакты нельзя.
  const self = await app.inject({ method: "POST", url: "/contacts", headers: bearer(alice), payload: { username: "alice" } });
  check("себя в контакты → 400", self.statusCode === 400, self.statusCode);

  // Удаление контакта → bobby снова не видит онлайн (lastSeen=contacts).
  const del = await app.inject({ method: "DELETE", url: "/contacts/bobby", headers: bearer(alice) });
  check("DELETE /contacts/bobby → 204", del.statusCode === 204, del.statusCode);
  const afterDel = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(bobby) });
  check("после удаления онлайн снова скрыт", afterDel.json().online === null, afterDel.json());

  // «Всем»: телефон становится публичным — даже не-контакт carol видит.
  await app.inject({ method: "PUT", url: "/me/settings", headers: bearer(alice), payload: { privacy: { phone: { value: "everyone" } } } });
  const pub = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(carol) });
  check("phone=everyone → не-контакт видит телефон", pub.json().phone === "+1 303 217", pub.json());

  // Удаление телефона: очищается отовсюду (нигде не остаётся).
  await app.inject({ method: "PUT", url: "/me/profile", headers: bearer(alice), payload: { phone: "" } });
  const mine = await app.inject({ method: "GET", url: "/me/profile", headers: bearer(alice) });
  check("очистка: /me/profile телефон null", mine.json().phone === null, mine.json());
  const pub2 = await app.inject({ method: "GET", url: "/users/alice", headers: bearer(carol) });
  check("очистка: телефон нигде не виден (даже при everyone)", pub2.json().phone === null, pub2.json());

  await app.close();
  return failures;
}

/**
 * Сценарий вложений (attachcheck.ts и pgattachcheck.ts): медиа в облачных 1:1 и
 * в беседах — сообщение без текста (только вложение), с подписью, и отказ при
 * пустом сообщении. Возвращает число провалов.
 */
export async function attachmentScenario(store: Store): Promise<number> {
  let failures = 0;
  const check = (name: string, ok: boolean, detail?: unknown): void => {
    console.log(`${ok ? "✅" : "❌"} ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
    if (!ok) failures++;
  };
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
  const photo = { id: "media-abc", name: "cat.jpg", mime: "image/jpeg", size: 12345 };

  const app = await buildApp({ config: loadConfig(), store });
  const alice = await signUpAndLogin(app, store, "alice", "correcthorse");
  await signUpAndLogin(app, store, "bobby", "batterystaple");

  // --- облако: вложение без текста ---
  const cloudMedia = await app.inject({ method: "POST", url: "/cloud/messages", headers: bearer(alice), payload: { toUsername: "bobby", media: photo } });
  check("cloud: вложение без текста → 201", cloudMedia.statusCode === 201, cloudMedia.json());

  // пустое сообщение → 400.
  const cloudEmpty = await app.inject({ method: "POST", url: "/cloud/messages", headers: bearer(alice), payload: { toUsername: "bobby" } });
  check("cloud: пустое (без текста и медиа) → 400", cloudEmpty.statusCode === 400, cloudEmpty.statusCode);

  // текст + подпись-вложение.
  await app.inject({ method: "POST", url: "/cloud/messages", headers: bearer(alice), payload: { toUsername: "bobby", text: "смотри", media: photo } });

  const page = await app.inject({ method: "GET", url: "/cloud/messages?peer=bobby", headers: bearer(alice) });
  const msgs = page.json().messages as Array<{ body: string; media?: typeof photo }>;
  check("cloud: первое сообщение — медиа без текста", msgs[0]?.media?.id === "media-abc" && msgs[0]?.body === "", msgs[0]);
  check("cloud: метаданные вложения сохранены", msgs[0]?.media?.name === "cat.jpg" && msgs[0]?.media?.mime === "image/jpeg" && msgs[0]?.media?.size === 12345, msgs[0]);
  check("cloud: текст+подпись сохранились вместе", msgs[1]?.body === "смотри" && msgs[1]?.media?.id === "media-abc", msgs[1]);

  // --- беседа: вложение ---
  const grp = await app.inject({ method: "POST", url: "/conversations", headers: bearer(alice), payload: { kind: "group", title: "Фотки", members: ["bobby"] } });
  const grpId = grp.json().conversation.id as string;
  const grpMedia = await app.inject({ method: "POST", url: `/conversations/${grpId}/messages`, headers: bearer(alice), payload: { media: photo } });
  check("group: вложение без текста → 201", grpMedia.statusCode === 201, grpMedia.json());
  const grpEmpty = await app.inject({ method: "POST", url: `/conversations/${grpId}/messages`, headers: bearer(alice), payload: {} });
  check("group: пустое → 400", grpEmpty.statusCode === 400, grpEmpty.statusCode);

  const gHist = await app.inject({ method: "GET", url: `/conversations/${grpId}/messages`, headers: bearer(alice) });
  const gMsgs = gHist.json().messages as Array<{ media?: typeof photo }>;
  check("group: история содержит вложение", gMsgs.some((m) => m.media?.id === "media-abc"), gMsgs);

  await app.close();
  return failures;
}
