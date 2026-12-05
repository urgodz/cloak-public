import type { FastifyInstance } from "fastify";
import type { Store, User } from "../store/types.js";
import { hashPassword, verifyPassword } from "./password.js";
import { generateTotpSecret, totpAuthUrl, verifyTotp } from "./totp.js";
import { issueTokens, verifyAccessToken } from "./tokens.js";
import { newUserId } from "./invites.js";

export interface AuthDeps {
  store: Store;
  jwtSecret: string;
}

interface RegisterBody {
  inviteCode: string;
  username: string;
  password: string;
  displayName?: string;
}
interface ConfirmBody {
  username: string;
  password: string;
  code: string;
}
interface LoginBody {
  username: string;
  password: string;
  totp?: string;
}

const registerSchema = {
  body: {
    type: "object",
    required: ["inviteCode", "username", "password"],
    additionalProperties: false,
    properties: {
      inviteCode: { type: "string", minLength: 1, maxLength: 128 },
      // @юзернейм: уникальный хэндл для поиска. Мин. 5 (для админов 3 — через CLI).
      username: { type: "string", minLength: 5, maxLength: 32, pattern: "^[a-zA-Z0-9_-]+$" },
      password: { type: "string", minLength: 8, maxLength: 256 },
      // имя (display name) — произвольное, может повторяться.
      displayName: { type: "string", minLength: 1, maxLength: 64 },
    },
  },
};
const confirmSchema = {
  body: {
    type: "object",
    required: ["username", "password", "code"],
    additionalProperties: false,
    properties: {
      username: { type: "string", minLength: 3, maxLength: 32 },
      password: { type: "string", minLength: 1, maxLength: 256 },
      code: { type: "string", minLength: 6, maxLength: 8 },
    },
  },
};
const loginSchema = {
  body: {
    type: "object",
    required: ["username", "password"],
    additionalProperties: false,
    properties: {
      username: { type: "string", minLength: 3, maxLength: 32 },
      password: { type: "string", minLength: 1, maxLength: 256 },
      totp: { type: "string", minLength: 6, maxLength: 8 },
    },
  },
};

export async function registerAuthRoutes(app: FastifyInstance, deps: AuthDeps): Promise<void> {
  const { store, jwtSecret } = deps;

  // Регистрация по инвайт-коду. Создаёт аккаунт и возвращает TOTP-секрет,
  // который пользователь должен подтвердить через /auth/totp/confirm.
  app.post<{ Body: RegisterBody }>("/auth/register", { schema: registerSchema }, async (req, reply) => {
    const { inviteCode, username, password } = req.body;

    const invite = await store.getInvite(inviteCode);
    const inviteValid =
      invite && !invite.usedBy && (invite.expiresAt === undefined || invite.expiresAt >= Date.now());
    if (!inviteValid) {
      return reply.code(400).send({ error: "INVALID_INVITE", message: "Инвайт-код недействителен." });
    }

    if (await store.getUserByUsername(username)) {
      return reply.code(409).send({ error: "USERNAME_TAKEN", message: "Имя уже занято." });
    }

    const user: User = {
      id: newUserId(),
      username,
      passwordHash: await hashPassword(password),
      totpSecret: generateTotpSecret(),
      totpEnabled: false,
      createdAt: Date.now(),
      isAdmin: false,
      displayName: req.body.displayName,
      avatarPrivacy: "everyone",
    };

    // Атомарно «забираем» инвайт; при гонке — отказ.
    if (!(await store.consumeInvite(inviteCode, user.id))) {
      return reply.code(400).send({ error: "INVALID_INVITE", message: "Инвайт-код недействителен." });
    }
    await store.createUser(user);

    return reply.code(201).send({
      userId: user.id,
      username: user.username,
      totp: {
        secret: user.totpSecret,
        otpauthUrl: totpAuthUrl(user.username, user.totpSecret),
      },
      next: "Добавьте секрет в приложение-аутентификатор и подтвердите через /auth/totp/confirm.",
    });
  });

  // Подтверждение TOTP — активирует 2FA и выдаёт токены.
  app.post<{ Body: ConfirmBody }>("/auth/totp/confirm", { schema: confirmSchema }, async (req, reply) => {
    const { username, password, code } = req.body;
    const user = await store.getUserByUsername(username);
    if (!user || !(await verifyPassword(user.passwordHash, password))) {
      return reply.code(401).send({ error: "INVALID_CREDENTIALS", message: "Неверные учётные данные." });
    }
    if (!verifyTotp(code, user.totpSecret)) {
      return reply.code(401).send({ error: "INVALID_TOTP", message: "Неверный код 2FA." });
    }
    if (!user.totpEnabled) await store.setTotpEnabled(user.id, true);
    return reply.send(await issueTokens(user.id, jwtSecret));
  });

  // Вход: пароль + (если включена) TOTP.
  app.post<{ Body: LoginBody }>("/auth/login", { schema: loginSchema }, async (req, reply) => {
    const { username, password, totp } = req.body;
    const user = await store.getUserByUsername(username);
    // Единый ответ при неверном логине/пароле — без раскрытия существования юзера.
    if (!user || !(await verifyPassword(user.passwordHash, password))) {
      return reply.code(401).send({ error: "INVALID_CREDENTIALS", message: "Неверные учётные данные." });
    }
    if (!user.totpEnabled) {
      return reply.code(403).send({ error: "TOTP_NOT_CONFIRMED", message: "Сначала подтвердите 2FA." });
    }
    if (!totp || !verifyTotp(totp, user.totpSecret)) {
      return reply.code(401).send({ error: "TOTP_REQUIRED", message: "Требуется код 2FA." });
    }
    return reply.send(await issueTokens(user.id, jwtSecret));
  });

  // Пример защищённого эндпоинта: проверка access-токена.
  app.get("/me", async (req, reply) => {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "Нет токена." });
    }
    try {
      const claims = await verifyAccessToken(header.slice(7), jwtSecret);
      const user = await store.getUserById(claims.sub);
      if (!user) return reply.code(401).send({ error: "UNAUTHORIZED", message: "Пользователь не найден." });
      return reply.send({ userId: user.id, username: user.username });
    } catch {
      return reply.code(401).send({ error: "UNAUTHORIZED", message: "Невалидный токен." });
    }
  });
}
