import type {
  ProfilePatch,
  PublicProfile,
  ShowcaseItem,
  Store,
  User,
  Visibility,
} from "../store/types.js";
import { canSee } from "../store/types.js";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { ConnectionHub } from "../ws/hub.js";

export interface UserRoutesDeps {
  store: Store;
  requireAuth: preHandlerHookHandler;
  hub: ConnectionHub;
}

/** Публичная проекция профиля. Аватар скрывается, если приватность "nobody".
 * ("contacts" пока трактуется как "everyone" — список контактов будет позже.) */
function toPublicProfile(u: User): PublicProfile {
  return {
    username: u.username,
    displayName: u.displayName,
    bio: u.bio,
    avatarMediaId: u.avatarPrivacy === "nobody" ? null : (u.avatarMediaId ?? null),
    isAdmin: u.isAdmin,
    bannerMediaId: u.bannerMediaId ?? null,
    accentColor: u.accentColor,
    showcase: u.showcase ?? [],
  };
}

interface SearchQuery {
  q: string;
  limit?: number;
}
const searchSchema = {
  querystring: {
    type: "object",
    required: ["q"],
    additionalProperties: false,
    properties: {
      q: { type: "string", minLength: 1, maxLength: 32 },
      limit: { type: "integer", minimum: 1, maximum: 50 },
    },
  },
};

interface ProfileBody {
  displayName?: string;
  bio?: string;
  avatarMediaId?: string;
  avatarPrivacy?: Visibility;
  bannerMediaId?: string;
  accentColor?: string;
  showcase?: ShowcaseItem[];
  phone?: string;
}
const profileSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    properties: {
      displayName: { type: "string", minLength: 1, maxLength: 64 },
      bio: { type: "string", maxLength: 280 },
      avatarMediaId: { type: "string", minLength: 1, maxLength: 128 },
      avatarPrivacy: { type: "string", enum: ["everyone", "contacts", "nobody"] },
      phone: { type: "string", maxLength: 32 },
      // кастомизация профиля
      bannerMediaId: { type: "string", maxLength: 128 },
      accentColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
      showcase: {
        type: "array",
        maxItems: 3,
        items: {
          type: "object",
          required: ["title", "kind"],
          additionalProperties: false,
          properties: {
            title: { type: "string", minLength: 1, maxLength: 48 },
            kind: { type: "string", enum: ["group", "channel", "custom"] },
          },
        },
      },
    },
  },
};

/**
 * Профили и поиск людей.
 *   GET  /users/search?q=<префикс>  — найти пользователей по началу @юзернейма.
 *   GET  /users/:username           — публичный профиль пользователя.
 *   GET  /me/profile                — свой профиль (с приватными настройками).
 *   PUT  /me/profile                — обновить свой профиль.
 */
export async function registerUserRoutes(app: FastifyInstance, deps: UserRoutesDeps): Promise<void> {
  const { store, requireAuth, hub } = deps;

  app.get<{ Querystring: SearchQuery }>(
    "/users/search",
    { preHandler: requireAuth, schema: searchSchema },
    async (req, reply) => {
      const limit = req.query.limit ?? 20;
      const me = await store.getUserById(req.userId!);
      // Берём с запасом (+1), чтобы исключить себя и не потерять лимит.
      const found = await store.searchUsers(req.query.q, limit + 1);
      const users = found
        .filter((u) => u.id !== me?.id)
        .slice(0, limit)
        .map(toPublicProfile);
      return reply.send({ users });
    },
  );

  app.get<{ Params: { username: string } }>(
    "/users/:username",
    { preHandler: requireAuth },
    async (req, reply) => {
      const user = await store.getUserByUsername(req.params.username);
      if (!user) return reply.code(404).send({ error: "USER_NOT_FOUND" });
      const viewerId = req.userId!;
      const viewer = (await store.getUserById(viewerId))?.username ?? "";
      const settings = await store.getSettings(user.id);
      const pub = toPublicProfile(user);

      // Является ли зритель контактом ВЛАДЕЛЬЦА (владелец добавил зрителя).
      const ownerContact = await store.getContact(user.id, viewerId);
      const isContact = ownerContact !== undefined;

      // Аватар: базовая видимость из avatarPrivacy, исключения — из правила "avatar".
      const avatarRule = { ...settings.privacy.avatar, value: user.avatarPrivacy };
      pub.avatarMediaId = canSee(avatarRule, viewer, isContact) ? (user.avatarMediaId ?? null) : null;

      // Телефон. По умолчанию value="contacts" — виден только контактам, кому он
      // ОТКРЫТ (sharePhone). "everyone" — публично (осознанный выбор пользователя).
      // "nobody" — вообще никому, кроме явных allow. deny перекрывает всё.
      const ph = settings.privacy.phone;
      const phoneVisible =
        !!user.phone &&
        !ph.deny.includes(viewer) &&
        (ph.allow.includes(viewer) ||
          ph.value === "everyone" ||
          (ph.value === "contacts" && (ownerContact?.sharePhone ?? false)));
      pub.phone = phoneVisible ? (user.phone ?? null) : null;

      // Присутствие через правило «Время захода» (+ его исключения/контакты).
      let online: boolean | null = null;
      let lastSeen: number | null = null;
      if (canSee(settings.privacy.lastSeen, viewer, isContact)) {
        online = hub.isUserOnline(user.id);
        lastSeen = online ? null : (hub.lastSeen(user.id) ?? null);
      }

      // Контакт ЗРИТЕЛЯ на этого пользователя (приватное имя/фамилия зрителя).
      const myContact = await store.getContact(viewerId, user.id);
      const contact = myContact
        ? {
            firstName: myContact.firstName ?? null,
            lastName: myContact.lastName ?? null,
            sharePhone: myContact.sharePhone,
          }
        : null;

      return reply.send({ ...pub, online, lastSeen, contact });
    },
  );

  app.get("/me/profile", { preHandler: requireAuth }, async (req, reply) => {
    const me = await store.getUserById(req.userId!);
    if (!me) return reply.code(401).send({ error: "UNAUTHORIZED" });
    return reply.send({
      username: me.username,
      displayName: me.displayName,
      bio: me.bio,
      avatarMediaId: me.avatarMediaId ?? null,
      avatarPrivacy: me.avatarPrivacy,
      isAdmin: me.isAdmin,
      bannerMediaId: me.bannerMediaId ?? null,
      accentColor: me.accentColor,
      showcase: me.showcase ?? [],
      phone: me.phone ?? null,
    });
  });

  app.put<{ Body: ProfileBody }>(
    "/me/profile",
    { preHandler: requireAuth, schema: profileSchema },
    async (req, reply) => {
      const me = await store.getUserById(req.userId!);
      if (!me) return reply.code(401).send({ error: "UNAUTHORIZED" });
      const patch: ProfilePatch = {
        displayName: req.body.displayName,
        bio: req.body.bio,
        avatarMediaId: req.body.avatarMediaId,
        avatarPrivacy: req.body.avatarPrivacy,
        bannerMediaId: req.body.bannerMediaId,
        accentColor: req.body.accentColor,
        showcase: req.body.showcase,
        phone: req.body.phone,
      };
      await store.updateProfile(me.id, patch);
      const updated = await store.getUserById(me.id);
      return reply.send(toPublicProfile(updated ?? me));
    },
  );
}
